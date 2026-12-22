/**
 * The practice's settings, as the settings screens read and change them.
 *
 * Everything here works without signal. The settings themselves are one row
 * the server owns, so a change goes through the queue the set-up wizard
 * already uses: the mirrored row takes it at once, and it is sent straight
 * away or by the next sync. Session types and payment methods are rows of
 * their own, so they go through the outbox like any other record.
 */

import type { ApiClient, ApiError } from '@/api/client';
import type { PaymentMethod, SettingsPatch, WorkingHours } from '@/api/account';
import type { Database } from '@/db/types';
import { newId } from '@/lib/id';
import { act } from './actions';
import { applySettingsLocally, flushSetup, pendingSetup, queueSetup } from './onboarding';

/* ───────────────────────────── the practice ───────────────────────────── */

export interface PracticeProfile {
  businessName: string;
  currency: string;
  /**
   * Whether this device can see money recorded, which fixes the currency. The
   * server has the last word (it answers `currency_locked`); this only keeps
   * the form from offering a change that would be refused.
   */
  currencyLocked: boolean;
  timezone: string;
  country: string | null;
  weekStart: number;
  workingHours: WorkingHours;
  bufferMinutes: number;
  allowOverdraft: boolean;
  noShowIsBillable: boolean;
  lowBalanceThreshold: number;
  /** Days without training before a client counts as inactive. */
  inactiveAfterDays: number;
  sessionTimeoutDays: number | null;
  vatRegistered: boolean;
  trn: string;
  vatRateBp: number;
  pricesIncludeVat: boolean;
  invoiceDueDays: number | null;
  invoiceNote: string;
  cancellationPolicy: string;
  /** The logo printed on invoices, as a stored file. */
  logoMediaId: string | null;
}

/** Credits left at or below which a client is due a renewal, unless changed. */
export const DEFAULT_LOW_BALANCE = 2;
/** Stands in for a practice that has not said, as on the server (internal/insights). */
export const DEFAULT_INACTIVE_DAYS = 21;

function parseHours(raw: string | null): WorkingHours {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WorkingHours : {};
  } catch {
    return {};
  }
}

/** The practice as this device knows it; null before its first sync. */
export async function practiceProfile(db: Database): Promise<PracticeProfile | null> {
  const row = await db.selectOne<Record<string, string | number | null>>('SELECT * FROM settings LIMIT 1');
  if (!row) return null;
  const text = (key: string) => (row[key] === null || row[key] === undefined ? '' : String(row[key]));
  const number = (key: string, fallback: number) => (typeof row[key] === 'number' ? row[key] as number : fallback);
  const nullable = (key: string) => (typeof row[key] === 'number' ? row[key] as number : null);
  const money = await db.selectOne(
    `SELECT 1 FROM invoices WHERE issued_at IS NOT NULL
     UNION ALL SELECT 1 FROM payments
     UNION ALL SELECT 1 FROM packages
     UNION ALL SELECT 1 FROM recurring_invoices WHERE deleted_at IS NULL LIMIT 1`,
  );
  return {
    businessName: text('business_name'),
    currency: text('currency'),
    currencyLocked: money !== null,
    timezone: text('timezone'),
    country: text('country') || null,
    weekStart: number('week_start', 1),
    workingHours: parseHours(text('working_hours') || null),
    bufferMinutes: number('buffer_minutes', 0),
    allowOverdraft: number('allow_overdraft', 0) === 1,
    noShowIsBillable: number('no_show_is_billable', 0) === 1,
    lowBalanceThreshold: number('low_balance_threshold', DEFAULT_LOW_BALANCE),
    inactiveAfterDays: number('inactive_after_days', 0) || DEFAULT_INACTIVE_DAYS,
    sessionTimeoutDays: nullable('session_timeout_days'),
    vatRegistered: number('vat_registered', 0) === 1,
    trn: text('trn'),
    vatRateBp: number('vat_rate_bp', 0),
    pricesIncludeVat: number('prices_include_vat', 1) === 1,
    invoiceDueDays: nullable('invoice_due_days'),
    invoiceNote: text('invoice_note'),
    cancellationPolicy: text('cancellation_policy'),
    logoMediaId: text('logo_media_id') || null,
  };
}

/**
 * Puts the practice's logo on its invoices, or takes it off. Online only: the
 * picture has to be in storage before there is anything to set.
 */
export async function setLogo(db: Database, api: ApiClient, mediaId: string | null): Promise<void> {
  await api.put('/v1/settings/logo', { media_id: mediaId });
  await db.execute('UPDATE settings SET logo_media_id = ?', [mediaId]);
}

/**
 * The account with the practice's currency, when the two have come apart;
 * null when there is nothing to change. Amounts are written in the account's
 * currency, which is copied at sign-in: the mirrored settings are newer when
 * another device chose the currency, or when the server refused a change this
 * device had already made while offline.
 */
export async function withPracticeCurrency<A extends { currency: string }>(db: Database, account: A): Promise<A | null> {
  const row = await db.selectOne<{ currency: string | null }>('SELECT currency FROM settings LIMIT 1');
  return row?.currency && row.currency !== account.currency ? { ...account, currency: row.currency } : null;
}

/** The threshold every "running low" on this device is measured against. */
export async function lowBalanceThreshold(db: Database): Promise<number> {
  const row = await db.selectOne<{ n: number | null }>('SELECT low_balance_threshold AS n FROM settings LIMIT 1');
  return row?.n ?? DEFAULT_LOW_BALANCE;
}

/** How long without training makes a client inactive, everywhere on this device. */
export async function inactiveAfterDays(db: Database): Promise<number> {
  const row = await db.selectOne<{ n: number | null }>('SELECT inactive_after_days AS n FROM settings LIMIT 1');
  return row?.n || DEFAULT_INACTIVE_DAYS;
}

export type SaveOutcome =
  /** The server has it. */
  | { status: 'saved' }
  /** No signal: it waits on this device and is sent with the next sync. */
  | { status: 'queued' }
  /** The server would not take it, and why; the mirror is back as it was. */
  | { status: 'refused'; error: ApiError };

/**
 * Changes some settings. `api` is null in the demo, where there is no server
 * and the device's own copy is all there is.
 */
export async function saveSettings(db: Database, api: ApiClient | null, patch: SettingsPatch): Promise<SaveOutcome> {
  if (!api) {
    await applySettingsLocally(db, patch);
    return { status: 'saved' };
  }
  const key = await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: patch });
  const result = await flushSetup(db, api);
  const refused = result.refused.find((r) => r.request.key === key);
  if (refused) return { status: 'refused', error: refused.error };
  // Whatever kept it back (no signal, a server having a bad minute, a session
  // that ended), it is saved only once it has left the queue.
  const waiting = (await pendingSetup(db)).some((r) => r.key === key);
  return { status: waiting ? 'queued' : 'saved' };
}

/* ─────────────────────────── payment methods ──────────────────────────── */

export type PaymentKind = PaymentMethod['kind'];
export const PAYMENT_KINDS: PaymentKind[] = ['bank_transfer', 'digital_wallet', 'cash', 'cheque', 'other'];

export interface PaymentMethodRow {
  id: string;
  kind: PaymentKind;
  label: string;
  details: PaymentMethod['details'];
  instructions: string;
  isDefault: boolean;
}

/** How clients can pay, the main one first: the order an invoice prints. */
export async function paymentMethods(db: Database): Promise<PaymentMethodRow[]> {
  const rows = await db.select<{
    id: string; kind: PaymentKind; label: string; details: string | null; instructions: string | null; is_default: number;
  }>(`SELECT id, kind, label, details, instructions, is_default FROM payment_methods
       WHERE archived_at IS NULL ORDER BY is_default DESC, sort_order, label`);
  return rows.map((r) => ({
    id: r.id, kind: r.kind, label: r.label, details: parseDetails(r.details),
    instructions: r.instructions ?? '', isDefault: r.is_default === 1,
  }));
}

function parseDetails(raw: string | null): PaymentMethod['details'] {
  if (!raw) return {};
  try {
    return (JSON.parse(raw) ?? {}) as PaymentMethod['details'];
  } catch {
    return {};
  }
}

export interface PaymentMethodInput {
  id?: string;
  kind: PaymentKind;
  label: string;
  details: PaymentMethod['details'];
  instructions: string;
  isDefault: boolean;
}

/**
 * Adds a way to be paid, or changes one. The invoices already sent keep the
 * details they were printed with; only new ones carry these.
 */
export async function savePaymentMethod(db: Database, input: PaymentMethodInput): Promise<string> {
  const id = input.id ?? newId();
  // Empty fields are left out, so a detail that was cleared is really gone.
  const details = Object.fromEntries(
    Object.entries(input.details).map(([k, v]) => [k, (v ?? '').trim()]).filter(([, v]) => v !== ''),
  ) as PaymentMethod['details'];
  if (details.iban) details.iban = details.iban.replace(/\s+/g, '').toUpperCase();
  const data = {
    id, kind: input.kind, label: input.label.trim(), details,
    instructions: input.instructions.trim(), is_default: input.isDefault,
  };
  await act(db, 'payment_method.save', data, async () => {
    const now = new Date().toISOString();
    // One main method at a time, as on the server.
    if (input.isDefault) await db.execute('UPDATE payment_methods SET is_default = 0 WHERE id != ?', [id]);
    await db.execute(
      `INSERT INTO payment_methods (id, kind, label, details, instructions, is_default, sort_order, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, label = excluded.label, details = excluded.details,
         instructions = excluded.instructions, is_default = excluded.is_default, updated_at = excluded.updated_at
       WHERE payment_methods.archived_at IS NULL`,
      [id, data.kind, data.label, JSON.stringify(details), data.instructions, input.isDefault ? 1 : 0, now],
    );
  });
  return id;
}

/** Stops offering a way to be paid. Archived, so invoices keep their copy. */
export async function archivePaymentMethod(db: Database, id: string): Promise<void> {
  await act(db, 'payment_method.archive', { payment_method_id: id }, async () => {
    await db.execute(
      'UPDATE payment_methods SET archived_at = coalesce(archived_at, ?), is_default = 0 WHERE id = ?',
      [new Date().toISOString(), id],
    );
  });
}

/* ──────────────────────────── session types ───────────────────────────── */

export interface SessionTypeRow {
  id: string;
  name: string;
  durationMinutes: number;
  capacity: number;
  creditCost: number;
  colour: string | null;
  archived: boolean;
}

/** Every session type, the ones no longer offered last. */
export async function allSessionTypes(db: Database): Promise<SessionTypeRow[]> {
  const rows = await db.select<Omit<SessionTypeRow, 'archived'> & { archived_at: string | null }>(
    `SELECT id, name, coalesce(duration_minutes, 60) AS durationMinutes, coalesce(capacity, 1) AS capacity,
            coalesce(credit_cost, 1) AS creditCost, colour, archived_at
       FROM session_types ORDER BY archived_at IS NOT NULL, capacity, name`,
  );
  return rows.map(({ archived_at, ...r }) => ({ ...r, archived: archived_at !== null }));
}

/** The colours a session type can wear on the calendar: iOS's own set. */
export const SESSION_COLOURS = [
  { key: 'blue', value: '#007AFF' }, { key: 'purple', value: '#AF52DE' }, { key: 'green', value: '#34C759' },
  { key: 'orange', value: '#FF9500' }, { key: 'pink', value: '#FF2D55' }, { key: 'teal', value: '#30B0C7' },
  { key: 'indigo', value: '#5856D6' }, { key: 'red', value: '#FF3B30' },
] as const;

/** Whether another type in use already has this name (ignoring case). */
export function sessionTypeNameTaken(types: readonly SessionTypeRow[], name: string, exceptId?: string): boolean {
  const wanted = name.trim().toLowerCase();
  return types.some((t) => !t.archived && t.id !== exceptId && t.name.trim().toLowerCase() === wanted);
}

export interface SessionTypeInput {
  id?: string;
  name: string;
  durationMinutes: number;
  capacity: number;
  creditCost: number;
  colour: string | null;
}

/** Adds a session type, or changes one. Sessions already booked keep their times. */
export async function saveSessionType(db: Database, input: SessionTypeInput): Promise<string> {
  const id = input.id ?? newId();
  const name = input.name.trim();
  await act(db, 'session_type.save', {
    id, name, duration_minutes: input.durationMinutes, capacity: input.capacity,
    credit_cost: input.creditCost, colour: input.colour,
  }, async () => {
    await db.execute(
      `INSERT INTO session_types (id, name, duration_minutes, capacity, credit_cost, colour) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, duration_minutes = excluded.duration_minutes,
         capacity = excluded.capacity, credit_cost = excluded.credit_cost, colour = excluded.colour`,
      [id, name, input.durationMinutes, input.capacity, input.creditCost, input.colour],
    );
  });
  return id;
}

/**
 * Takes a session type off the booking screen, or puts it back. The last one
 * in use stays: without one there is nothing to book.
 */
export async function archiveSessionType(
  db: Database, id: string, archived: boolean,
): Promise<'done' | 'last' | 'name_taken'> {
  const types = await allSessionTypes(db);
  const type = types.find((t) => t.id === id);
  if (!type || type.archived === archived) return 'done';
  if (archived && types.filter((t) => !t.archived).length <= 1) return 'last';
  if (!archived && sessionTypeNameTaken(types, type.name, id)) return 'name_taken';
  await act(db, 'session_type.archive', { session_type_id: id, archived }, async () => {
    await db.execute('UPDATE session_types SET archived_at = ? WHERE id = ?', [archived ? new Date().toISOString() : null, id]);
  });
  return 'done';
}
