/**
 * Reading the books.
 *
 * A report is computed from the ledger when it is asked for and never kept on
 * the device: a profit figure from last week, shown as today's, is worse than
 * none. So these are fetched, and a phone without signal says so.
 *
 * The demo has no ledger. Its figures are worked out here, from the sample
 * practice's own rows, by the same rules the server posts by — a session is
 * earned when it is trained, a pack is owed until then — so nothing on the
 * demo's screens is invented.
 */

import type { ApiClient } from '@/api/client';
import type { Schema } from '@/api/conformance';
import type { Database } from '@/db/types';
import { addLocalDays, localDay, parseDay } from '@/lib/day';
import { COUNTED, spentByCategory } from './expenses';
import { STANDING_PAYMENT } from './queries';

/* ─────────────────────────────── periods ─────────────────────────────── */

export type PeriodUnit = 'month' | 'quarter' | 'year';

export interface Period {
  from: string;
  to: string;
  /** Still running: `to` is today rather than the period's last day. */
  current: boolean;
}

/**
 * The month, quarter or year `offset` steps from the one today is in: 0 is
 * this one to date, -1 the last complete one.
 */
export function periodAt(unit: PeriodUnit, offset: number, now = new Date()): Period {
  const span = unit === 'month' ? 1 : unit === 'quarter' ? 3 : 12;
  const first = Math.floor(now.getMonth() / span) * span + offset * span;
  const start = new Date(now.getFullYear(), first, 1);
  const end = addLocalDays(new Date(now.getFullYear(), first + span, 1), -1);
  const current = offset === 0;
  return { from: localDay(start), to: localDay(current ? now : end), current };
}

/** Which quarter a period starts in, 1 to 4. */
export function quarterOf(period: Pick<Period, 'from'>): number {
  return Math.floor(parseDay(period.from).getMonth() / 3) + 1;
}

/* ─────────────────────────────── reports ─────────────────────────────── */

export interface Line { slug: string; name: string; minor: number }

export interface ProfitReport {
  earnedMinor: number;
  spentMinor: number;
  profitMinor: number;
  revenue: Line[];
  expenses: Line[];
}

export interface CashReport { totalMinor: number; byInstrument: { instrument: string; minor: number }[] }

export interface MonthFigures {
  /** The first of the month. */
  month: string;
  earnedMinor: number;
  spentMinor: number;
  collectedMinor: number;
}

export interface OwedReport {
  totalMinor: number;
  overdueMinor: number;
  notDueMinor: number;
  /** What is late, by how many days. The last has no end. */
  buckets: { fromDays: number; toDays: number | null; minor: number; count: number }[];
}

export interface TrialReport { balanced: boolean; debitsMinor: number; creditsMinor: number }

export interface Report {
  currency: string;
  profit: ProfitReport;
  cash: CashReport;
  months: MonthFigures[];
  owed: OwedReport;
  /** Sold and not yet trained, today. */
  unearnedMinor: number;
  /** Null in the demo, which keeps no double entry to check. */
  trial: TrialReport | null;
}

const toLines = (accounts: Schema<'AccountBalance'>[] | undefined): Line[] =>
  (accounts ?? [])
    .map((a) => ({ slug: a.slug ?? '', name: a.name ?? '', minor: a.balance_minor ?? 0 }))
    .filter((l) => l.minor !== 0)
    .sort((a, b) => b.minor - a.minor);

/** The whole screen's worth, from the server. */
export async function fetchReport(api: ApiClient, period: Period): Promise<Report> {
  const range = `from=${period.from}&to=${period.to}`;
  const [pl, cash, overview, owed, trial] = await Promise.all([
    api.get<Schema<'ProfitAndLoss'>>(`/v1/reports/profit-and-loss?${range}`),
    api.get<Schema<'CashReport'>>(`/v1/reports/cash?${range}`),
    api.get<Schema<'ReportsOverview'>>('/v1/reports/overview?months=6'),
    api.get<Schema<'ReceivablesDetail'>>('/v1/reports/receivables'),
    api.get<Schema<'TrialBalance'>>(`/v1/reports/trial-balance?as_of=${period.to}`),
  ]);
  const months = overview.months ?? [];
  return {
    currency: pl.currency ?? '',
    profit: {
      earnedMinor: pl.gross_revenue_minor ?? 0, spentMinor: pl.operating_expenses_minor ?? 0,
      profitMinor: pl.net_profit_minor ?? 0, revenue: toLines(pl.revenue), expenses: toLines(pl.expenses),
    },
    cash: {
      totalMinor: cash.total_minor ?? 0,
      byInstrument: (cash.by_instrument ?? []).map((c) => ({ instrument: c.instrument ?? '', minor: c.amount_minor ?? 0 })),
    },
    months: months.map((m) => ({
      month: m.month ?? '', earnedMinor: m.earned_minor ?? 0, spentMinor: m.expenses_minor ?? 0, collectedMinor: m.collected_minor ?? 0,
    })),
    owed: {
      totalMinor: owed.total_minor ?? 0, overdueMinor: owed.overdue_minor ?? 0, notDueMinor: owed.not_yet_due_minor ?? 0,
      buckets: (owed.buckets ?? []).map((b) => ({
        fromDays: b.from_days ?? 0, toDays: b.to_days || null, minor: b.amount_minor ?? 0, count: b.invoice_count ?? 0,
      })),
    },
    unearnedMinor: months.at(-1)?.unearned_minor ?? 0,
    trial: { balanced: trial.balanced ?? false, debitsMinor: trial.total_debits_minor ?? 0, creditsMinor: trial.total_credits_minor ?? 0 },
  };
}

/* ─────────────────────────── from the device ─────────────────────────── */

/** The same report from this device's own rows: only for the demo. */
export async function reportFromDevice(db: Database, period: Period, now = new Date()): Promise<Report> {
  const settings = await db.selectOne<{ currency: string | null }>('SELECT currency FROM settings LIMIT 1');
  const expenses = (await spentByCategory(db, period.from, period.to))
    .map((e) => ({ slug: e.category, name: e.name, minor: e.minor }));
  const spentMinor = expenses.reduce((n, e) => n + e.minor, 0);
  const earnedMinor = await earned(db, period.from, period.to);

  const byInstrument = await db.select<{ instrument: string; minor: number }>(
    `SELECT p.instrument, sum(p.amount_minor) AS minor FROM payments p
      WHERE ${STANDING_PAYMENT} AND p.received_on BETWEEN ? AND ? GROUP BY p.instrument ORDER BY minor DESC`,
    [period.from, period.to],
  );

  const months: MonthFigures[] = [];
  for (let back = 5; back >= 0; back--) {
    const m = periodAt('month', -back, now);
    const spent = await db.selectOne<{ n: number }>(
      `SELECT coalesce(sum(e.amount_minor), 0) AS n FROM expenses e WHERE ${COUNTED} AND e.spent_on BETWEEN ? AND ?`, [m.from, m.to],
    );
    const collected = await db.selectOne<{ n: number }>(
      `SELECT coalesce(sum(p.amount_minor), 0) AS n FROM payments p WHERE ${STANDING_PAYMENT} AND p.received_on BETWEEN ? AND ?`, [m.from, m.to],
    );
    months.push({ month: m.from, earnedMinor: await earned(db, m.from, m.to), spentMinor: spent?.n ?? 0, collectedMinor: collected?.n ?? 0 });
  }

  const unearned = await db.selectOne<{ n: number }>(
    `SELECT coalesce(sum(credits_remaining * unit_price_minor), 0) AS n FROM packages WHERE status IN ('active', 'exhausted')`,
  );
  return {
    currency: settings?.currency ?? '',
    profit: {
      earnedMinor, spentMinor, profitMinor: earnedMinor - spentMinor, expenses,
      revenue: earnedMinor > 0 ? [{ slug: 'training_revenue', name: '', minor: earnedMinor }] : [],
    },
    cash: { totalMinor: byInstrument.reduce((n, r) => n + r.minor, 0), byInstrument },
    months,
    owed: await ageing(db, now),
    unearnedMinor: unearned?.n ?? 0,
    trial: null,
  };
}

/** Sessions used between two days, each at the price its pack was sold for. */
async function earned(db: Database, from: string, to: string): Promise<number> {
  const row = await db.selectOne<{ n: number }>(
    `SELECT coalesce(sum(-t.delta * p.unit_price_minor), 0) AS n
       FROM credit_transactions t JOIN packages p ON p.id = t.package_id
      WHERE t.reason != 'purchase' AND substr(t.created_at, 1, 10) BETWEEN ? AND ?`,
    [from, to],
  );
  return row?.n ?? 0;
}

/** What is owed, by how late it is, in the buckets the server uses. */
async function ageing(db: Database, now: Date): Promise<OwedReport> {
  const rows = await db.select<{ due: string | null; minor: number }>(
    `SELECT i.due_date AS due, i.total_minor - coalesce((SELECT sum(p.amount_minor) FROM payments p
              WHERE p.invoice_id = i.id AND ${STANDING_PAYMENT}), 0) AS minor
       FROM invoices i WHERE i.deleted_at IS NULL AND i.status IN ('issued', 'partially_paid')`,
  );
  const buckets: OwedReport['buckets'] = [
    { fromDays: 1, toDays: 30, minor: 0, count: 0 },
    { fromDays: 31, toDays: 60, minor: 0, count: 0 },
    { fromDays: 61, toDays: null, minor: 0, count: 0 },
  ];
  const today = parseDay(localDay(now)).getTime();
  let notDueMinor = 0;
  for (const r of rows) {
    const late = r.due ? Math.round((today - parseDay(r.due).getTime()) / 86_400_000) : 0;
    const bucket = buckets.find((b) => late >= b.fromDays && (b.toDays === null || late <= b.toDays));
    if (!bucket) { notDueMinor += r.minor; continue; }
    bucket.minor += r.minor;
    bucket.count++;
  }
  const overdueMinor = buckets.reduce((n, b) => n + b.minor, 0);
  return { totalMinor: notDueMinor + overdueMinor, overdueMinor, notDueMinor, buckets };
}

/* ─────────────────────────────── exports ─────────────────────────────── */

export const EXPORTS = ['journal', 'invoices', 'payments', 'expenses', 'sessions'] as const;
export type ExportKind = (typeof EXPORTS)[number];

/** One file of a period's records, named as the server names it. */
export async function fetchExport(api: ApiClient, kind: ExportKind, period: Period): Promise<{ name: string; text: string }> {
  const text = await api.download(`/v1/exports/${kind}.csv?from=${period.from}&to=${period.to}`);
  return { name: `coachpulse-${kind}-${period.from}-to-${period.to}.csv`, text };
}
