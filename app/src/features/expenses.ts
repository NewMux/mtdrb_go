/**
 * What the practice spends.
 *
 * Written down where it is spent and sent when there is signal, like a
 * payment. The row shows on this device at once; what it does to the profit is
 * the ledger's to say, once the server has posted it.
 *
 * An expense is never edited. A mistake is voided and entered again, because
 * the books keep both the entry and its correction (ADR 0001).
 */

import type { ApiClient } from '@/api/client';
import type { Schema } from '@/api/conformance';
import type { PaymentInstrument } from '@/api/types';
import type { Database } from '@/db/types';
import { localDay } from '@/lib/day';
import { newId } from '@/lib/id';
import { act } from './actions';

export interface ExpenseCategory {
  slug: string;
  name: string;
  /** One every practice starts with: its name is the app's, and translated. */
  isSystem: boolean;
}

export interface ExpenseRow {
  id: string;
  spentOn: string;
  amountMinor: number;
  currency: string;
  category: string;
  categoryName: string;
  isSystem: boolean;
  instrument: string;
  vendor: string;
  notes: string;
  receiptMediaId: string | null;
  voidedAt: string | null;
  voidReason: string;
  /**
   * Where a recording from this device has got to: waiting to be sent, or
   * refused by the server. Null once it is in the books.
   */
  standing: 'waiting' | 'refused' | null;
}

/** The categories to choose from, the ones used most first. */
export async function expenseCategories(db: Database): Promise<ExpenseCategory[]> {
  const rows = await db.select<{ slug: string; name: string; isSystem: number }>(
    `SELECT c.slug, c.name, c.is_system AS isSystem
       FROM expense_categories c
      WHERE c.archived_at IS NULL
      ORDER BY (SELECT count(*) FROM expenses e WHERE e.category = c.slug AND e.voided_at IS NULL) DESC,
               c.slug = 'expense_other', c.is_system DESC, lower(c.name)`,
  );
  return rows.map((r) => ({ ...r, isSystem: Boolean(r.isSystem) }));
}

const EXPENSE_ROW = `
  SELECT e.id, e.spent_on AS spentOn, e.amount_minor AS amountMinor, coalesce(e.currency, '') AS currency,
         e.category, coalesce(c.name, '') AS categoryName, coalesce(c.is_system, 0) AS isSystem,
         coalesce(e.instrument, '') AS instrument, e.vendor, e.notes, e.receipt_media_id AS receiptMediaId,
         e.voided_at AS voidedAt, coalesce(e.void_reason, '') AS voidReason,
         (SELECT CASE WHEN o.status = 'pending' THEN 'waiting' ELSE 'refused' END FROM outbox o
           WHERE o.type = 'expense.record' AND instr(o.data, e.id) > 0) AS standing
    FROM expenses e LEFT JOIN expense_categories c ON c.slug = e.category`;

type Stored = Omit<ExpenseRow, 'isSystem'> & { isSystem: number };
const toRow = (r: Stored): ExpenseRow => ({ ...r, isSystem: Boolean(r.isSystem) });

/** An expense that counts: not voided, and not one the server turned away. */
export const COUNTED = `e.voided_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM outbox o WHERE o.type = 'expense.record' AND o.status != 'pending' AND instr(o.data, e.id) > 0)`;

/** Expenses from newest to oldest, the voided ones among them. */
export async function listExpenses(db: Database, limit = 200): Promise<ExpenseRow[]> {
  return (await db.select<Stored>(
    `${EXPENSE_ROW} ORDER BY e.spent_on DESC, e.created_at DESC, e.id DESC LIMIT ?`, [limit],
  )).map(toRow);
}

export async function expenseById(db: Database, id: string): Promise<ExpenseRow | null> {
  const row = await db.selectOne<Stored>(`${EXPENSE_ROW} WHERE e.id = ?`, [id]);
  return row ? toRow(row) : null;
}

export interface CategoryTotal {
  category: string;
  name: string;
  isSystem: boolean;
  minor: number;
}

/** What was spent between two days, inclusive, by category, the largest first. */
export async function spentByCategory(db: Database, from: string, to: string): Promise<CategoryTotal[]> {
  const rows = await db.select<Omit<CategoryTotal, 'isSystem'> & { isSystem: number }>(
    `SELECT e.category, coalesce(c.name, '') AS name, coalesce(c.is_system, 0) AS isSystem, sum(e.amount_minor) AS minor
       FROM expenses e LEFT JOIN expense_categories c ON c.slug = e.category
      WHERE ${COUNTED} AND e.spent_on BETWEEN ? AND ?
      GROUP BY e.category ORDER BY minor DESC, name`,
    [from, to],
  );
  return rows.map((r) => ({ ...r, isSystem: Boolean(r.isSystem) }));
}

export interface NewExpense {
  amountMinor: number;
  currency: string;
  category: string;
  instrument: PaymentInstrument;
  spentOn: string;
  vendor?: string;
  notes?: string;
  /** An uploaded, confirmed receipt. Uploading needs signal, so it may come later. */
  receiptMediaId?: string | null;
}

/** Records an expense and returns its id. */
export async function recordExpense(db: Database, e: NewExpense): Promise<string> {
  // Minted here and sent with it, so the same expense sent twice is one expense.
  const id = newId();
  const vendor = e.vendor?.trim() ?? '';
  const notes = e.notes?.trim() ?? '';
  await act(db, 'expense.record', {
    id, spent_on: e.spentOn, amount_minor: e.amountMinor, currency: e.currency, category: e.category,
    instrument: e.instrument, vendor, notes, receipt_media_id: e.receiptMediaId ?? null,
  }, async () => {
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO expenses (id, spent_on, amount_minor, currency, category, instrument, vendor, notes,
         receipt_media_id, voided_at, void_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', ?, ?)`,
      [id, e.spentOn, e.amountMinor, e.currency, e.category, e.instrument, vendor, notes, e.receiptMediaId ?? null, now, now],
    );
  });
  return id;
}

/** Voids an expense entered by mistake. Voiding one already void changes nothing. */
export async function voidExpense(db: Database, id: string, reason = ''): Promise<void> {
  await act(db, 'expense.void', { expense_id: id, reason: reason.trim() }, async () => {
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE expenses SET voided_at = ?, void_reason = ?, updated_at = ? WHERE id = ? AND voided_at IS NULL`,
      [now, reason.trim(), now, id],
    );
  });
}

/**
 * Undoes what a refused operation did here, once the trainer gives up on it.
 * No pull would: the server never had the expense, or never voided it.
 */
export async function dropRefused(db: Database, entry: { type: string; data: Record<string, unknown> }): Promise<void> {
  if (entry.type === 'expense.record') {
    await db.execute('DELETE FROM expenses WHERE id = ?', [String(entry.data.id)]);
  } else if (entry.type === 'expense.void') {
    await db.execute(`UPDATE expenses SET voided_at = NULL, void_reason = '' WHERE id = ?`, [String(entry.data.expense_id)]);
  }
}

/** Files a receipt with an expense the server already has, or takes it off. */
export async function attachReceipt(db: Database, api: ApiClient, id: string, mediaId: string | null): Promise<void> {
  await api.put(`/v1/expenses/${id}/receipt`, { media_id: mediaId });
  await db.execute('UPDATE expenses SET receipt_media_id = ? WHERE id = ?', [mediaId, id]);
}

/**
 * Adds a category of the trainer's own and returns its slug. The server opens
 * an account for it, so this waits for signal; the demo keeps it on the device.
 */
export async function addCategory(db: Database, api: ApiClient | null, name: string): Promise<string> {
  const id = newId();
  const clean = name.trim();
  const made = api
    ? await api.post<Schema<'ExpenseCategory'>>('/v1/expense-categories', { id, name: clean })
    : { id, slug: `expense_${id.replace(/-/g, '')}`, name: clean };
  await db.execute(
    `INSERT OR REPLACE INTO expense_categories (id, slug, name, is_system, archived_at) VALUES (?, ?, ?, 0, NULL)`,
    [made.id ?? id, made.slug, made.name],
  );
  return made.slug!;
}

/** The latest day an expense can carry: the server refuses one in the future. */
export function latestExpenseDay(now = new Date()): string {
  return localDay(now);
}
