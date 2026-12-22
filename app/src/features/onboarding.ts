/**
 * First run: where a signed-out or brand-new trainer belongs, the practice
 * set-up wizard's queue, and the "Get set up" checklist on Today.
 *
 * Three things a new practice used to miss. It was created in UTC and in
 * whatever currency the trainer typed, its invoice links went out with no bank
 * details on them, and the trainer landed on an empty Today with nothing to
 * say what to do next. The wizard fixes the first two and the checklist the
 * third.
 *
 * Sign-up is the only step that needs the network (it creates the account).
 * Everything after it must work in a basement, so each answer is queued here
 * — in `meta`, with the key the server will see it under — and sent as soon as
 * there is signal: straight away when online, otherwise by the next sync. The
 * POSTs carry an Idempotency-Key, so a retry after a lost answer finds the
 * first result rather than adding a second IBAN.
 */

import { ApiError, NetworkError, type ApiClient } from '@/api/client';
import { getMeta, setMeta, type Database } from '@/db/types';
import { newId } from '@/lib/id';
import { latinDigits } from '@/ui/format';

/** The wizard's pages, in order. Only `practice` cannot be skipped. */
export const SETUP_STEPS = [
  'practice', 'tax', 'hours', 'location', 'offer', 'payment', 'units', 'client',
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** Practice-scoped device state. forgetPractice() clears every one of these. */
export const SETUP_META = {
  /** Set at sign-up: this device made the practice, so it must be set up. */
  needed: 'onboarding.needed',
  /** Set when the trainer finishes on this device, before the server hears. */
  done: 'onboarding.done',
  /** The page to resume on. */
  step: 'onboarding.step',
  /** The answers typed so far, so a closed app reopens with them filled in. */
  draft: 'onboarding.draft',
  /** Requests waiting for signal. */
  queue: 'onboarding.queue',
  /** The trainer closed the checklist card. */
  dismissed: 'setup.checklist_dismissed',
  /** An invoice link has been shared from this device at least once. */
  invoiceShared: 'setup.invoice_shared',
} as const;

/* ─────────────────────────────── the gate ─────────────────────────────── */

/** The countries the practice can be set to: the Gulf first, that is the market. */
export const COUNTRIES = ['AE', 'SA', 'BH', 'OM', 'QA', 'KW', 'EG', 'JO', 'GB', 'US'] as const;

/** Screens a signed-out person may be on. */
const PUBLIC_SCREENS = new Set(['welcome', 'sign-in', 'sign-up', 'forgot-password']);

/**
 * Where the link in a reset email lands. Open to anyone: a trainer may follow
 * it in a browser still signed in, and being sent to Today instead would lose
 * the link they came with.
 */
const RESET_SCREEN = 'reset-password';

export interface GateInput {
  /** Null when signed out. */
  account: { role: string } | null;
  /** From needsSetup(); false until known. */
  needsSetup: boolean;
  /** The first route segment: "(tabs)", "welcome", "onboarding"… */
  segment: string | undefined;
}

/**
 * Where the root gate should send someone, or null to leave them be.
 *
 * Signed out: the welcome pages, unless already on one of the public screens.
 * Signed in with a practice still to set up: the wizard, and nowhere else.
 * Signed in and set up: anywhere but the signed-out screens — including the
 * wizard, which Settings opens again on purpose.
 */
export function gateRoute({ account, needsSetup, segment }: GateInput): '/welcome' | '/onboarding' | '/' | null {
  if (segment === RESET_SCREEN) return null;
  const onPublic = segment !== undefined && PUBLIC_SCREENS.has(segment);
  if (!account) return onPublic ? null : '/welcome';
  if (needsSetup) return segment === 'onboarding' ? null : '/onboarding';
  if (onPublic) return '/';
  return null;
}

/**
 * Whether the signed-in trainer still has to set the practice up.
 *
 * Only the owner sets a practice up. A device that made the practice knows at
 * once (the sign-up flag), before any pull; any other device learns it from the
 * mirrored settings row once it arrives — and before then says no, so an
 * owner signing in on a new phone is not flashed a wizard they finished long
 * ago. Finishing here wins over a mirrored row that has not yet heard.
 */
export async function needsSetup(db: Database, account: { role: string } | null): Promise<boolean> {
  if (!account || account.role !== 'owner') return false;
  if (await getMeta(db, SETUP_META.done)) return false;
  if (await getMeta(db, SETUP_META.needed)) return true;
  const row = await db.selectOne<{ onboarded_at: string | null }>('SELECT onboarded_at FROM settings LIMIT 1');
  return row !== null && !row.onboarded_at;
}

/**
 * The gate's whole decision, read fresh from the database each time it is
 * asked. The root gate must not decide from a cached answer: finishing the
 * wizard writes "done" and then navigates to Today in the same tick, and a
 * gate still holding the earlier "needs set-up" would send the trainer
 * straight back to an emptied wizard.
 */
export async function routeFor(
  db: Database,
  account: { role: string } | null,
  segment: string | undefined,
): Promise<ReturnType<typeof gateRoute>> {
  return gateRoute({ account, needsSetup: await needsSetup(db, account), segment });
}

/** Called once the server has made the practice from this device. */
export async function markSetupNeeded(db: Database): Promise<void> {
  await setMeta(db, SETUP_META.needed, '1');
}

/** Where the wizard was left. */
export async function savedStep(db: Database): Promise<SetupStep> {
  const raw = await getMeta(db, SETUP_META.step);
  return (SETUP_STEPS as readonly string[]).includes(raw ?? '') ? raw as SetupStep : 'practice';
}

export async function saveStep(db: Database, step: SetupStep): Promise<void> {
  await setMeta(db, SETUP_META.step, step);
}

export async function loadDraft<T extends object>(db: Database): Promise<Partial<T>> {
  const raw = await getMeta(db, SETUP_META.draft);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Partial<T>;
  } catch {
    return {};
  }
}

export async function saveDraft(db: Database, draft: object): Promise<void> {
  await setMeta(db, SETUP_META.draft, JSON.stringify(draft));
}

/**
 * Finishes set-up on this device: the gate lets the trainer through at once,
 * the mirrored row says so, and the server is told with the rest of the queue.
 */
export async function finishSetup(db: Database, now: Date = new Date()): Promise<void> {
  await db.transaction(async () => {
    await queueSetup(db, { method: 'POST', path: '/v1/settings/onboarded', body: {} });
    await setMeta(db, SETUP_META.done, now.toISOString());
    await db.execute('UPDATE settings SET onboarded_at = coalesce(onboarded_at, ?)', [now.toISOString()]);
    await db.execute('DELETE FROM meta WHERE key IN (?, ?, ?)', [SETUP_META.needed, SETUP_META.step, SETUP_META.draft]);
  });
}

/* ──────────────────────────────── the queue ───────────────────────────── */

export interface SetupRequest {
  /** Sent as the Idempotency-Key, so a retried POST is answered, not repeated. */
  key: string;
  method: 'PATCH' | 'POST';
  path: string;
  body: Record<string, unknown>;
}

async function readQueue(db: Database): Promise<SetupRequest[]> {
  const raw = await getMeta(db, SETUP_META.queue);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as SetupRequest[];
  } catch {
    return [];
  }
}

async function writeQueue(db: Database, queue: SetupRequest[]): Promise<void> {
  if (queue.length === 0) await db.execute('DELETE FROM meta WHERE key = ?', [SETUP_META.queue]);
  else await setMeta(db, SETUP_META.queue, JSON.stringify(queue));
}

/**
 * Changes the stored queue under a lock. Reading and writing it are separate
 * awaits, so an answer queued while a send crossed one off between them would
 * otherwise be overwritten and never sent.
 */
function changeQueue(db: Database, change: (queue: SetupRequest[]) => SetupRequest[]): Promise<SetupRequest[]> {
  const run = queueLock.then(async () => {
    const next = change(await readQueue(db));
    await writeQueue(db, next);
    return next;
  });
  queueLock = run.catch(() => undefined);
  return run;
}

let queueLock: Promise<unknown> = Promise.resolve();

/** The columns of the mirrored settings row a settings patch can change at once. */
const LOCAL_SETTINGS = [
  'business_name', 'currency', 'timezone', 'country', 'working_hours',
  'vat_registered', 'trn', 'vat_rate_bp', 'prices_include_vat', 'week_start',
  'buffer_minutes', 'allow_overdraft', 'no_show_is_billable', 'low_balance_threshold',
  'session_timeout_days', 'invoice_due_days', 'invoice_note', 'cancellation_policy', 'inactive_after_days',
] as const;

/**
 * Queues one answer and returns the key it will be sent under.
 *
 * Every answer is its own request, sent in the order given. Folding settings
 * answers into one waiting patch looked tidy but was wrong twice over: a page
 * answered while that patch was already on its way was folded into a request
 * the server had been sent without it, and lost when it was crossed off; and
 * one refused field (a TRN, a currency already used) took every other answer
 * folded in with it. In order, the server reaches the same settings: it fills
 * the VAT rate and week from a country only when the country changes, so a
 * rate answered on a later page still wins.
 *
 * The mirrored settings row takes the change at once, as any local write
 * does, so the rest of the app reads it offline.
 */
export async function queueSetup(db: Database, request: Omit<SetupRequest, 'key'>): Promise<string> {
  // No transaction of its own: finishSetup queues inside one.
  const key = `setup-${newId()}`;
  await changeQueue(db, (queue) => [...queue, { ...request, key }]);
  if (isSettingsPatch(request)) await applySettingsLocally(db, request.body);
  return key;
}

function isSettingsPatch(request: Pick<SetupRequest, 'method' | 'path'>): boolean {
  return request.method === 'PATCH' && request.path === '/v1/settings';
}

/** Writes a settings patch into the mirrored row, as the server will apply it. */
export async function applySettingsLocally(db: Database, patch: Record<string, unknown>): Promise<void> {
  const body = { ...patch };
  // The one follow-up setting a device keeps, in a column of its own.
  const automations = body.automations as { inactive_after_days?: number } | undefined;
  if (automations?.inactive_after_days !== undefined) body.inactive_after_days = automations.inactive_after_days;
  if (typeof body.country === 'string') {
    // The server fills these in from a country only when the country changes
    // and the same change does not name them; the mirror does the same, so
    // the next page shows the right rate.
    const current = await db.selectOne<{ country: string | null }>('SELECT country FROM settings LIMIT 1');
    if ((current?.country ?? '').toUpperCase() !== body.country.toUpperCase()) {
      if (!('vat_rate_bp' in body)) body.vat_rate_bp = defaultVatRate(body.country);
      if (!('week_start' in body)) body.week_start = defaultWeekStart(body.country);
    }
  }
  for (const column of LOCAL_SETTINGS) {
    if (!(column in body)) continue;
    const value = body[column];
    const stored = typeof value === 'boolean' ? (value ? 1 : 0)
      : value !== null && typeof value === 'object' ? JSON.stringify(value) : value ?? null;
    await db.execute(`UPDATE settings SET ${column} = ?`, [stored]);
  }
}

/**
 * Puts the mirror back to what the server holds after it refused a settings
 * answer the mirror had already taken, then lays the answers still waiting
 * on top. A refused patch changes nothing on the server, so no pull would
 * ever bring the row back: without this the device would go on showing a TRN
 * or a currency the practice does not have.
 */
async function restoreMirror(db: Database, api: ApiClient): Promise<void> {
  let server: Record<string, unknown>;
  try {
    server = await api.request<Record<string, unknown>>('/v1/settings');
  } catch {
    return;
  }
  const kept = server.automations as { inactive_after_days?: number } | undefined;
  await applySettingsLocally(db, { ...pick(server, LOCAL_SETTINGS), inactive_after_days: kept?.inactive_after_days ?? 0 });
  for (const waiting of await readQueue(db)) {
    if (isSettingsPatch(waiting)) await applySettingsLocally(db, waiting.body);
  }
}

function pick(from: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in from) out[key] = from[key];
  return out;
}

/** Requests still waiting to be sent. */
export async function pendingSetup(db: Database): Promise<SetupRequest[]> {
  return readQueue(db);
}

export interface FlushResult {
  sent: number;
  /** True when the network was missing; everything left stays queued. */
  offline: boolean;
  /**
   * What the server refused, with its reason. A refused request is dropped:
   * sending it again would be refused again, and it must not hold up the
   * rest. The wizard shows the reason so the trainer can answer again.
   */
  refused: { request: SetupRequest; error: ApiError }[];
}

/**
 * Sends the queue in order.
 *
 * Stops at the first transport failure or server error worth retrying, and
 * keeps that request and everything after it for next time.
 */
export function flushSetup(db: Database, api: ApiClient): Promise<FlushResult> {
  // One at a time: the wizard flushes as each page is answered while the
  // background sync flushes too, and two senders would race the same request
  // (the second meeting the first's idempotency key still in flight).
  const run = flushing.then(() => sendQueue(db, api));
  flushing = run.catch(() => undefined);
  return run;
}

let flushing: Promise<unknown> = Promise.resolve();

async function sendQueue(db: Database, api: ApiClient): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, offline: false, refused: [] };
  let queue = await readQueue(db);
  while (queue.length > 0) {
    const request = queue[0]!;
    try {
      await api.request(request.path, { method: request.method, body: request.body, idempotencyKey: request.key });
      result.sent++;
    } catch (cause) {
      if (cause instanceof NetworkError) { result.offline = true; break; }
      // A key still being processed is worth waiting for, not a refusal.
      // Nor is a session that has ended: the answer is still good, and goes
      // out once the trainer has signed in again.
      if (cause instanceof ApiError && cause.isPermanent && cause.status !== 401
          && cause.code !== 'request_in_flight') {
        result.refused.push({ request, error: cause });
      } else {
        break;
      }
    }
    // Re-read: a step answered while this request was in flight queued more.
    queue = await changeQueue(db, (current) => current.filter((q) => q.key !== request.key));
  }
  if (result.refused.some((r) => isSettingsPatch(r.request))) await restoreMirror(db, api);
  return result;
}

/* ─────────────────────────────── checklist ────────────────────────────── */

export type ChecklistKey = 'client' | 'goal' | 'programme' | 'booking' | 'package' | 'invoice';

export interface ChecklistItem {
  key: ChecklistKey;
  done: boolean;
}

export interface Checklist {
  items: ChecklistItem[];
  done: number;
  total: number;
  /** The trainer closed the card. */
  dismissed: boolean;
}

const ORDER: ChecklistKey[] = ['client', 'goal', 'programme', 'booking', 'package', 'invoice'];

async function any(db: Database, sql: string): Promise<boolean> {
  return (await db.selectOne(sql)) !== null;
}

/**
 * The first week of a practice, as six things done or not, read from the
 * local mirror so it is right offline and moves the moment the trainer acts.
 *
 * A goal is a client_goals record. A client added before goals were records
 * carries theirs as a "Goal:" line in the coach notes, and that still counts:
 * the trainer did set one. A shared invoice is remembered by the
 * device that shared it: the share token never reaches a device (it is the
 * secret behind the link), so the mirror cannot tell.
 */
export async function setupChecklist(db: Database): Promise<Checklist> {
  const done: Record<ChecklistKey, boolean> = {
    client: await any(db, `SELECT 1 FROM clients WHERE deleted_at IS NULL LIMIT 1`),
    goal: await any(db, `SELECT 1 FROM client_goals g JOIN clients c ON c.id = g.client_id
                          WHERE g.deleted_at IS NULL AND c.deleted_at IS NULL
                         UNION ALL
                         SELECT 1 FROM clients WHERE deleted_at IS NULL AND notes LIKE '%Goal:%' LIMIT 1`),
    programme: await any(db, `SELECT 1 FROM program_assignments WHERE coalesce(status, 'active') != 'cancelled' LIMIT 1`),
    booking: await any(db, `SELECT 1 FROM sessions WHERE coalesce(status, 'scheduled') != 'cancelled' LIMIT 1`),
    package: await any(db, `SELECT 1 FROM packages LIMIT 1`),
    invoice: (await getMeta(db, SETUP_META.invoiceShared)) !== null,
  };
  const items = ORDER.map((key) => ({ key, done: done[key] }));
  return {
    items,
    done: items.filter((i) => i.done).length,
    total: items.length,
    dismissed: (await getMeta(db, SETUP_META.dismissed)) !== null,
  };
}

export async function dismissChecklist(db: Database): Promise<void> {
  await setMeta(db, SETUP_META.dismissed, new Date().toISOString());
}

export async function markInvoiceShared(db: Database): Promise<void> {
  if (!(await getMeta(db, SETUP_META.invoiceShared))) {
    await setMeta(db, SETUP_META.invoiceShared, new Date().toISOString());
  }
}

/* ──────────────────────────── password strength ───────────────────────── */

/**
 * How good a new password looks, for the hint under the field.
 *
 * The server's rule is the only hard one (at least 12 characters,
 * internal/auth MinPasswordLength); this only nudges towards length and
 * variety, because a long passphrase beats a short password full of symbols.
 */
export function passwordStrength(password: string): 'short' | 'weak' | 'fair' | 'strong' {
  if (password.length < MIN_PASSWORD) return 'short';
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (password.length >= 20 || (password.length >= 14 && kinds >= 3)) return 'strong';
  if (kinds >= 2) return 'fair';
  return 'weak';
}

export const MIN_PASSWORD = 12;

/* ─────────────────────── what a country implies ───────────────────────── */
//
// The server's rules (internal/settings), repeated for what the wizard shows
// before the server has answered. The server's answer is the one that stands.

/** A country's standard VAT rate in basis points: 500 is 5%. */
export function defaultVatRate(country: string): number {
  switch (country.toUpperCase()) {
    case 'SA': return 1500;
    case 'BH': return 1000;
    case 'AE': case 'OM': return 500;
    case 'EG': return 1400;
    case 'JO': return 1600;
    case 'GB': return 2000;
    default: return 0;
  }
}

/** The first day of the working week: Sunday in the Gulf states but the UAE. */
export function defaultWeekStart(country: string | null | undefined): number {
  return ['SA', 'BH', 'KW', 'OM', 'QA'].includes((country ?? '').toUpperCase()) ? 0 : 1;
}

/** The countries that levy no VAT, so the tax page can say so instead of asking. */
export function leviesVat(country: string | null | undefined): boolean {
  return !['QA', 'KW'].includes((country ?? '').toUpperCase());
}

/**
 * A tax registration number's shape: fifteen digits, beginning 100 in the
 * UAE, beginning and ending in 3 in Saudi Arabia. Spaces and dashes are
 * ignored, as the server ignores them.
 */
export function validTrn(country: string | null | undefined, trn: string): boolean {
  const digits = trn.replace(/[\s-]/g, '');
  if (!/^\d{15}$/.test(digits)) return false;
  if (country === 'AE') return digits.startsWith('100');
  if (country === 'SA') return digits.startsWith('3') && digits.endsWith('3');
  return true;
}

/**
 * Whether an IBAN is well formed: country letters, check digits, and the
 * ISO 13616 mod-97 check that catches nearly every mistyped digit. An invoice
 * printing a wrong IBAN sends a client's money nowhere, so this is checked
 * before it is queued.
 */
export function validIban(text: string): boolean {
  const iban = text.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of moved) {
    const value = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** An IBAN in groups of four, the way a bank prints it. */
export function formatIban(text: string): string {
  return latinDigits(text).replace(/\s+/g, '').toUpperCase().replace(/(.{4})/g, '$1 ').trim();
}
