/**
 * What the trainer can do, and what happens locally when they do it.
 *
 * Each action writes the local mirror optimistically and queues an operation.
 * The UI reads the local write immediately, so tapping "completed" between
 * sets is instant whether or not there is signal.
 *
 * The optimistic write is deliberately conservative about anything the server
 * owns. Marking attendance shows the new status at once, because that is what
 * the trainer just chose — but the credit balance is *not* decremented locally,
 * because whether a credit is available, which pack it comes from and what
 * revenue it earns are the server's decisions. Guessing would mean showing a
 * balance that a refusal later contradicts.
 */

import type { Database } from '@/db/types';
import type { AttendanceStatus, OperationType, PaymentInstrument } from '@/api/types';
import type { Locale } from '@/i18n';
import { enqueue } from '@/sync/outbox';
import { PAID_MINOR, previousSets } from './queries';
import { newId } from '@/lib/id';
import { localDay } from '@/lib/day';

/** Queues an operation and applies its local effect in one transaction. */
export async function act(
  db: Database,
  type: OperationType,
  data: Record<string, unknown> | ((id: string) => Record<string, unknown>),
  localEffect?: (id: string) => Promise<void>,
): Promise<string> {
  const id = newId();
  const queuedAt = new Date();
  await db.transaction(async () => {
    if (localEffect) await localEffect(id);
    await enqueue(db, id, type, typeof data === 'function' ? data(id) : data, queuedAt);
  });
  return id;
}

/**
 * Marks one attendee's outcome.
 *
 * The status is applied locally at once. The credit balance is not: the server
 * decides whether a credit was available and which pack it came from, and a
 * local guess would be contradicted the moment the sync answers.
 */
export async function markAttendance(
  db: Database,
  attendeeId: string,
  status: AttendanceStatus,
  opts: { notes?: string; allowOverdraft?: boolean } = {},
): Promise<string> {
  return act(
    db,
    'attendance.mark',
    {
      attendee_id: attendeeId,
      status,
      notes: opts.notes ?? '',
      allow_overdraft: opts.allowOverdraft ?? false,
    },
    async () => {
      await db.execute(
        `UPDATE session_attendees SET status = ?, marked_at = ?, notes = CASE WHEN ? = '' THEN notes ELSE ? END
          WHERE id = ?`,
        [status, new Date().toISOString(), opts.notes ?? '', opts.notes ?? '', attendeeId],
      );
    },
  );
}

/** Opens a workout to log sets against. */
export async function startWorkout(
  db: Database,
  clientId: string,
  opts: {
    dayId?: string; sessionId?: string; weekNumber?: number; performedOn?: Date;
    assignmentId?: string;
  } = {},
): Promise<string> {
  const performedOn = localDay(opts.performedOn);

  return act(
    db,
    'workout.start',
    (id) => ({
      // The id travels with the operation. Without it the server mints its own
      // and every set queued behind this workout — in this same push batch —
      // references a workout the server has never heard of.
      id,
      client_id: clientId,
      assignment_id: opts.assignmentId ?? null,
      day_id: opts.dayId ?? null,
      session_id: opts.sessionId ?? null,
      week_number: opts.weekNumber ?? 1,
      performed_on: performedOn,
    }),
    async (id) => {
      // The workout exists locally under the id the device minted, so sets can
      // reference it before the server has ever heard of it.
      await db.execute(
        `INSERT INTO workout_sessions
           (id, client_id, assignment_id, day_id, session_id, week_number, performed_on, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'in_progress', '')`,
        [
          id,
          clientId,
          opts.assignmentId ?? null,
          opts.dayId ?? null,
          opts.sessionId ?? null,
          opts.weekNumber ?? 1,
          performedOn,
        ],
      );
    },
  );
}

export interface SetInput {
  reps?: number | null;
  loadGrams?: number | null;
  rpeTenths?: number | null;
  rir?: number | null;
  restSeconds?: number | null;
  tempo?: string;
  isWarmup?: boolean;
  completed?: boolean;
  notes?: string;
  /** The prescription this set fulfils, when the workout follows a programme. */
  programExerciseId?: string | null;
}

/**
 * Logs a set.
 *
 * Keyed locally on (workout, exercise, set index) exactly as on the server, so
 * correcting a mistyped weight overwrites the set rather than adding another —
 * and a replay converges on the same row.
 */
export async function logSet(
  db: Database,
  workoutId: string,
  exerciseId: string,
  setIndex: number,
  input: SetInput = {},
): Promise<string> {
  const completed = input.completed ?? true;

  // The row id is resolved before the operation is queued, not inside the
  // local effect, because the server has to be told the same id. Correcting a
  // typed weight reuses the existing row's id so the correction lands on the
  // set already there, on the device and on the server alike.
  const existing = await db.selectOne<{ id: string }>(
    `SELECT id FROM set_logs WHERE workout_session_id = ? AND exercise_id = ? AND set_index = ?`,
    [workoutId, exerciseId, setIndex],
  );

  return act(
    db,
    'workout.log_set',
    (id) => ({
      id: existing?.id ?? id,
      workout_id: workoutId,
      exercise_id: exerciseId,
      program_exercise_id: input.programExerciseId ?? null,
      set_index: setIndex,
      reps: input.reps ?? null,
      load_grams: input.loadGrams ?? null,
      rpe_tenths: input.rpeTenths ?? null,
      rir: input.rir ?? null,
      rest_seconds: input.restSeconds ?? null,
      tempo: input.tempo ?? '',
      is_warmup: input.isWarmup ?? false,
      completed,
      notes: input.notes ?? '',
    }),
    async (id) => {
      const rowId = existing?.id ?? id;

      await db.execute(
        `INSERT INTO set_logs
           (id, workout_session_id, exercise_id, set_index, reps, load_grams,
            rpe_tenths, rir, rest_seconds, tempo, is_warmup, completed, notes,
            program_exercise_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           reps = excluded.reps, load_grams = excluded.load_grams,
           rpe_tenths = excluded.rpe_tenths, rir = excluded.rir,
           rest_seconds = excluded.rest_seconds, tempo = excluded.tempo,
           is_warmup = excluded.is_warmup, completed = excluded.completed,
           notes = excluded.notes, program_exercise_id = excluded.program_exercise_id`,
        [
          rowId, workoutId, exerciseId, setIndex,
          input.reps ?? null, input.loadGrams ?? null,
          input.rpeTenths ?? null, input.rir ?? null, input.restSeconds ?? null,
          input.tempo ?? '', input.isWarmup ? 1 : 0, completed ? 1 : 0,
          input.notes ?? '', input.programExerciseId ?? null,
        ],
      );
    },
  );
}

/** Finishes a workout. */
export async function completeWorkout(
  db: Database,
  workoutId: string,
  notes = '',
): Promise<string> {
  return act(
    db,
    'workout.complete',
    { workout_id: workoutId, notes },
    async () => {
      await db.execute(
        `UPDATE workout_sessions SET status = 'completed',
            notes = CASE WHEN ? = '' THEN notes ELSE ? END
          WHERE id = ?`,
        [notes, notes, workoutId],
      );
    },
  );
}

/**
 * Records money received off-platform.
 *
 * The local invoice is *not* marked settled. Whether this payment settles it
 * depends on what else has been paid — possibly from another device — and on
 * the server's overpayment rule. Showing "paid" optimistically and then
 * discovering it was refused is precisely the kind of error that costs a
 * trainer money, so the payment is queued and the invoice waits for the answer.
 */
export async function recordPayment(
  db: Database,
  invoiceId: string,
  amountMinor: number,
  instrument: PaymentInstrument,
  opts: { currency?: string; receivedOn?: Date; reference?: string; notes?: string } = {},
): Promise<string> {
  return act(db, 'payment.record', {
    // The payment's own id, minted here, so the same payment sent twice —
    // after a lost acknowledgement, or a rebuilt outbox — is one payment.
    id: newId(),
    invoice_id: invoiceId,
    amount_minor: amountMinor,
    currency: opts.currency ?? '',
    instrument,
    received_on: localDay(opts.receivedOn),
    reference: opts.reference ?? '',
    notes: opts.notes ?? '',
  });
}

/**
 * Reverses a payment entered in error.
 *
 * Nothing is deleted: the server records a compensating payment and reverses
 * the journal entry, and the invoice is owed again. Locally the payment is
 * marked reversed at once, by the compensating row's id, so it leaves the
 * payment list and stops counting as paid; unlike recording a payment this
 * cannot be refused for lack of money, only because the payment was already
 * reversed elsewhere, which leaves the same picture.
 */
export async function reversePayment(
  db: Database,
  paymentId: string,
  reason = '',
): Promise<string> {
  const reversalId = newId();
  return act(
    db,
    'payment.reverse',
    { id: reversalId, payment_id: paymentId, reason },
    async () => {
      await db.execute(
        `UPDATE payments SET reversed_by = ? WHERE id = ? AND reversed_by IS NULL`,
        [reversalId, paymentId],
      );
      // The invoice is owed again at once, worked out as the server's
      // recomputeInvoiceStatus does, so it is back on the chase list before
      // the sync answers rather than still reading "paid".
      await db.execute(
        `UPDATE invoices AS i
            SET status = CASE WHEN ${PAID_MINOR} >= i.total_minor THEN 'settled'
                              WHEN ${PAID_MINOR} > 0 THEN 'partially_paid'
                              ELSE 'issued' END,
                settled_at = CASE WHEN ${PAID_MINOR} >= i.total_minor THEN i.settled_at ELSE NULL END
          WHERE i.id = (SELECT invoice_id FROM payments WHERE id = ?)
            AND i.status IN ('settled', 'partially_paid')`,
        [paymentId],
      );
    },
  );
}

/** A new client's details: only the name is required. */
export interface NewClient {
  email?: string;
  phone?: string;
  notes?: string;
  /** YYYY-MM-DD. */
  dateOfBirth?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
}

/** Adds a client. */
export async function createClient(
  db: Database,
  fullName: string,
  opts: NewClient = {},
): Promise<string> {
  const clean = (v?: string) => (v && v.trim() !== '' ? v.trim() : null);
  const email = clean(opts.email)?.toLowerCase() ?? null;
  return act(
    db,
    'client.create',
    (id) => ({
      // Same id as the local row, so the client does not come back from the
      // next pull as a second person with the same name.
      id,
      full_name: fullName,
      email,
      phone: clean(opts.phone),
      date_of_birth: clean(opts.dateOfBirth),
      emergency_contact_name: clean(opts.emergencyContactName),
      emergency_contact_phone: clean(opts.emergencyContactPhone),
      notes: opts.notes ?? '',
    }),
    async (id) => {
      const now = new Date().toISOString();
      await db.execute(
        `INSERT INTO clients (id, full_name, email, phone, date_of_birth, emergency_contact_name,
           emergency_contact_phone, status, notes, tag_ids, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, '[]', ?, ?)`,
        [id, fullName, email, clean(opts.phone), clean(opts.dateOfBirth), clean(opts.emergencyContactName),
          clean(opts.emergencyContactPhone), opts.notes ?? '', now, now],
      );
    },
  );
}

export interface ReadingInput {
  measuredOn?: Date;
  weightGrams?: number;
  bodyFatBP?: number;
  circumferences?: Record<string, number>;
  notes?: string;
}

/** Writes a measurement and queues it. For use inside a transaction. */
export async function putReading(db: Database, id: string, clientId: string, input: ReadingInput): Promise<void> {
  const at = new Date();
  const row = {
    id,
    client_id: clientId,
    measured_on: localDay(input.measuredOn),
    weight_grams: input.weightGrams ?? null,
    body_fat_bp: input.bodyFatBP ?? null,
    circumferences: input.circumferences ?? {},
    notes: input.notes ?? '',
  };
  await db.execute(
    `INSERT INTO biometric_entries
       (id, client_id, measured_on, weight_grams, body_fat_bp, circumferences, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, clientId, row.measured_on, row.weight_grams, row.body_fat_bp, JSON.stringify(row.circumferences), row.notes],
  );
  await enqueue(db, id, 'biometrics.record', row, at);
}

/** Records a measurement. */
export async function recordBiometrics(db: Database, clientId: string, input: ReadingInput): Promise<string> {
  const id = newId();
  await db.transaction(() => putReading(db, id, clientId, input));
  return id;
}

/**
 * The PRD's single-tap cloning.
 *
 * Writes last session's working sets into this workout as *logged but not
 * completed*. The distinction is the whole point: prefilled numbers that
 * silently counted as performed would put lifts in a client's history that
 * never happened. The trainer confirms each set as they do it.
 *
 * Warm-ups are not cloned — `previousSets` already excludes them, so a deload
 * opener cannot arrive as this week's working weight.
 *
 * Sets already in this workout are left alone: with one set done, last time's
 * second and third come in after it. Writing from set 1 again would replace
 * what was just lifted with last week's numbers, unticked.
 */
export async function cloneLastSession(
  db: Database,
  workoutId: string,
  clientId: string,
  exerciseId: string,
  programExerciseId: string | null = null,
): Promise<number> {
  const here = await db.selectOne<{ working: number; last: number }>(
    `SELECT coalesce(sum(CASE WHEN is_warmup = 1 THEN 0 ELSE 1 END), 0) AS working,
            coalesce(max(set_index), 0) AS last
       FROM set_logs WHERE workout_session_id = ? AND exercise_id = ?`,
    [workoutId, exerciseId],
  );
  const previous = (await previousSets(db, clientId, exerciseId, workoutId)).slice(here?.working ?? 0);

  // Renumbered from one rather than copied. Last session's warm-up held index
  // 1, so carrying the indices across opened a fresh workout at "set 2".
  let index = here?.last ?? 0;
  for (const set of previous) {
    index += 1;
    await logSet(db, workoutId, exerciseId, index, {
      reps: set.reps,
      loadGrams: set.loadGrams,
      rpeTenths: set.rpeTenths,
      isWarmup: false,
      completed: false,
      programExerciseId,
    });
  }
  return previous.length;
}

/** A client's details, as the Edit Client sheet changes them. */
export interface ClientPatch {
  fullName?: string;
  email?: string | null;
  phone?: string | null;
  /** YYYY-MM-DD, or null to clear. */
  dateOfBirth?: string | null;
  status?: 'lead' | 'active' | 'paused' | 'archived';
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  /** Null follows the practice's own setting. */
  allowOverdraft?: boolean | null;
  defaultRateMinor?: number | null;
  /** What they read, for messages and the pages they open; null follows the practice's. */
  language?: Locale | null;
  notes?: string;
}

const PATCH_COLUMNS: [keyof ClientPatch, string][] = [
  ['fullName', 'full_name'],
  ['email', 'email'],
  ['phone', 'phone'],
  ['dateOfBirth', 'date_of_birth'],
  ['status', 'status'],
  ['emergencyContactName', 'emergency_contact_name'],
  ['emergencyContactPhone', 'emergency_contact_phone'],
  ['allowOverdraft', 'allow_overdraft'],
  ['defaultRateMinor', 'default_rate_minor'],
  ['language', 'language'],
  ['notes', 'notes'],
];

/**
 * Changes a client's details.
 *
 * Only the fields in the patch travel, and null clears one (a phone number
 * that should not be there), so two devices editing different fields both
 * keep their edit. Profile edits are last-write-wins on the server (ADR
 * 0004): losing a redundant note is acceptable, blocking the trainer is not.
 * Archiving and pausing are edits of the status.
 */
export async function updateClient(
  db: Database,
  clientId: string,
  patch: ClientPatch,
): Promise<string> {
  const changed = PATCH_COLUMNS.filter(([key]) => patch[key] !== undefined);
  const data: Record<string, unknown> = { client_id: clientId };
  for (const [key, column] of changed) {
    const value = patch[key];
    data[column] = typeof value === 'string' && key !== 'notes' ? (value.trim() === '' && key !== 'fullName' ? null : value.trim()) : value;
  }
  if (typeof data.email === 'string') data.email = data.email.toLowerCase();
  return act(db, 'client.update', data, async () => {
    if (changed.length === 0) return;
    const sets = changed.map(([, column]) => `${column} = ?`).join(', ');
    const values = changed.map(([, column]) => {
      const v = data[column];
      return typeof v === 'boolean' ? (v ? 1 : 0) : (v ?? null);
    });
    await db.execute(`UPDATE clients SET ${sets}, updated_at = ? WHERE id = ?`,
      [...values, new Date().toISOString(), clientId] as never[]);
  });
}

/**
 * Archives a client, or brings them back. Archived clients leave the roster,
 * the nudges and the booking pickers but keep everything they did: their
 * sessions and invoices are in the books.
 */
export async function setClientArchived(db: Database, clientId: string, archived: boolean): Promise<string> {
  return updateClient(db, clientId, { status: archived ? 'archived' : 'active' });
}

/* ───────────────────────────── tags ───────────────────────────── */

/** Creates a tag, or renames and recolours one. */
export async function saveTag(db: Database, input: { id?: string; name: string; colour?: string | null }): Promise<string> {
  const id = input.id ?? newId();
  const name = input.name.trim();
  await act(db, 'tag.save', { id, name, colour: input.colour ?? null }, async () => {
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO tags (id, name, colour, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, colour = excluded.colour, updated_at = excluded.updated_at
       WHERE tags.deleted_at IS NULL`,
      [id, name, input.colour ?? null, now, now],
    );
  });
  return id;
}

/** Removes a tag from the practice and from every client carrying it. */
export async function deleteTag(db: Database, tagId: string): Promise<string> {
  return act(db, 'tag.delete', { tag_id: tagId }, async () => {
    const now = new Date().toISOString();
    await db.execute(`UPDATE tags SET deleted_at = coalesce(deleted_at, ?), updated_at = ? WHERE id = ?`, [now, now, tagId]);
    const carrying = await db.select<{ id: string; tag_ids: string | null }>(
      `SELECT id, tag_ids FROM clients WHERE tag_ids LIKE '%' || ? || '%'`, [tagId],
    );
    for (const c of carrying) {
      const next = parseTagIds(c.tag_ids).filter((t) => t !== tagId);
      await db.execute(`UPDATE clients SET tag_ids = ? WHERE id = ?`, [JSON.stringify(next), c.id]);
    }
  });
}

/** Replaces a client's tags with exactly this set. */
export async function setClientTags(db: Database, clientId: string, tagIds: string[]): Promise<string> {
  const unique = [...new Set(tagIds)].sort();
  return act(db, 'client.set_tags', { client_id: clientId, tag_ids: unique }, async () => {
    await db.execute(`UPDATE clients SET tag_ids = ?, updated_at = ? WHERE id = ?`,
      [JSON.stringify(unique), new Date().toISOString(), clientId]);
  });
}

/** A client row's tag ids, tolerating a row pulled before tags synced. */
export function parseTagIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}
