/**
 * Correcting and annotating a workout as it happens: swapping an exercise,
 * fixing or removing a set, and notes on both.
 *
 * A workout is a row of *slots*: the day's prescriptions in order, then
 * whatever was added on the floor. A slot keeps its prescription (sets, reps,
 * rest) whatever is performed in it. When the rack is taken and the leg press
 * is free, the slot is swapped for this workout only; the programme still
 * says what was prescribed, and sets already done stay on the exercise they
 * were done with.
 */

import type { Database } from '@/db/types';
import { libraryMatch } from '@/i18n/library';
import { newId } from '@/lib/id';
import * as outbox from '@/sync/outbox';
import { act, logSet, type SetInput } from './actions';
import { PATTERN_LABEL } from './library';
import { contraindications, currentInjuries, type Contraindication } from './notes';
import type { Prescription } from './programs';
import type { LoggedSet } from './queries';

/** Characters a note on a set or an exercise may hold; the server allows the same. */
export const MAX_LOG_NOTE = 2000;

/* ───────────────────────────── slots ───────────────────────────── */

/** What is recorded about a slot: a swap, a note, or both. */
export interface SlotRecord {
  slotId: string;
  exerciseId: string;
  exerciseName: string;
  swappedFromId: string | null;
  swappedFromName: string | null;
  notes: string;
}

export interface Slot {
  /** The prescription's id, or the exercise's when it was added on the floor. */
  id: string;
  /** What is performed now. */
  exerciseId: string;
  name: string;
  rx: Prescription | null;
  /** A1, A2 for supersets. */
  label: string | null;
  /** What was prescribed, while the slot is swapped. */
  swappedFrom: { id: string; name: string } | null;
  note: string;
  /** Every set in the slot, those done before a swap first. */
  sets: LoggedSet[];
}

export async function slotRecords(db: Database, workoutId: string): Promise<SlotRecord[]> {
  return db.select<SlotRecord>(
    `SELECT we.slot_id AS slotId, we.exercise_id AS exerciseId, coalesce(e.name, '') AS exerciseName,
            we.swapped_from_exercise_id AS swappedFromId, f.name AS swappedFromName, we.notes
       FROM workout_exercises we LEFT JOIN exercises e ON e.id = we.exercise_id
       LEFT JOIN exercises f ON f.id = we.swapped_from_exercise_id
      WHERE we.workout_session_id = ? ORDER BY we.created_at, we.id`,
    [workoutId],
  );
}

/**
 * Lays a workout out as slots.
 *
 * A set belongs to the prescription it answers; one that answers none belongs
 * to the slot its exercise is in, or to a slot of its own. An exercise
 * prescribed twice on one day is one slot, because sets are numbered per
 * exercise.
 */
export function buildSlots(
  prescriptions: Prescription[],
  sets: LoggedSet[],
  records: SlotRecord[],
  added: { id: string; name: string }[] = [],
): Slot[] {
  const slots: Slot[] = [];
  const prescribed = new Set<string>();
  const letters = new Map<string, number>();
  const recorded = new Map(records.map((r) => [r.slotId, r]));

  for (const rx of prescriptions) {
    if (prescribed.has(rx.exercise_id)) continue;
    prescribed.add(rx.exercise_id);
    let label: string | null = null;
    if (rx.superset_group) {
      const n = (letters.get(rx.superset_group) ?? 0) + 1;
      letters.set(rx.superset_group, n);
      label = `${rx.superset_group}${n}`;
    }
    const name = rx.exercise_name ?? '';
    const record = recorded.get(rx.id);
    const swapped = record?.swappedFromId && record.exerciseId !== rx.exercise_id ? record : null;
    slots.push({
      id: rx.id, rx, label, note: record?.notes ?? '', sets: [],
      exerciseId: swapped?.exerciseId ?? rx.exercise_id,
      name: swapped?.exerciseName ?? name,
      swappedFrom: swapped ? { id: rx.exercise_id, name } : null,
    });
  }

  const byPrescription = new Map(slots.map((s) => [s.id, s]));
  const holding = (exerciseId: string, name: string): Slot => {
    const found = slots.find((s) => s.exerciseId === exerciseId);
    if (found) return found;
    const slot: Slot = {
      id: exerciseId, exerciseId, name, rx: null, label: null, swappedFrom: null,
      note: recorded.get(exerciseId)?.notes ?? '', sets: [],
    };
    slots.push(slot);
    return slot;
  };

  for (const set of sets) {
    const slot = (set.programExerciseId ? byPrescription.get(set.programExerciseId) : undefined)
      ?? holding(set.exerciseId, set.exerciseName);
    slot.sets.push(set);
  }
  for (const r of records) {
    if (byPrescription.has(r.slotId) || !r.notes) continue;
    const slot = holding(r.exerciseId, r.exerciseName);
    // A note left by a prescription since taken out of the programme still
    // shows, unless the exercise has a note of its own.
    if (!recorded.has(slot.id)) slot.note = r.notes;
  }
  for (const e of added) holding(e.id, e.name);

  for (const slot of slots) {
    slot.sets.sort((a, b) => Number(a.exerciseId === slot.exerciseId) - Number(b.exerciseId === slot.exerciseId)
      || a.exerciseName.localeCompare(b.exerciseName) || a.setIndex - b.setIndex);
  }
  return slots;
}

/** Working sets performed in a slot, on whichever exercise. */
export function setsDone(slot: Slot): number {
  return slot.sets.filter((s) => s.completed === 1 && s.isWarmup !== 1).length;
}

/**
 * The next free number for an exercise. Counted over the whole workout, not
 * the slot: a set is keyed by its exercise and number.
 */
export function nextSetIndex(sets: LoggedSet[], exerciseId: string): number {
  return sets.reduce((n, s) => (s.exerciseId === exerciseId ? Math.max(n, s.setIndex) : n), 0) + 1;
}

/* ───────────────────────────── swapping ───────────────────────────── */

/** Writes the slot's row locally; the caller queues the matching operation. */
async function saveSlot(
  db: Database, workoutId: string, slotId: string,
  type: 'workout.swap_exercise' | 'workout.note_exercise',
  exerciseId: string, fields: { swapped_from_exercise_id: string | null } | { notes: string },
): Promise<void> {
  const existing = await db.selectOne<{ id: string }>(
    `SELECT id FROM workout_exercises WHERE workout_session_id = ? AND slot_id = ?`, [workoutId, slotId],
  );
  const rowId = existing?.id ?? newId();
  const now = new Date().toISOString();
  await act(db, type, { id: rowId, workout_id: workoutId, slot_id: slotId, exercise_id: exerciseId, ...fields }, async () => {
    if ('notes' in fields) {
      // Like the server's: a note never changes what is in the slot.
      await db.execute(
        `INSERT INTO workout_exercises (id, workout_session_id, slot_id, exercise_id, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET notes = excluded.notes, updated_at = excluded.updated_at`,
        [rowId, workoutId, slotId, exerciseId, fields.notes, now, now],
      );
      return;
    }
    const from = fields.swapped_from_exercise_id === exerciseId ? null : fields.swapped_from_exercise_id;
    await db.execute(
      `INSERT INTO workout_exercises
         (id, workout_session_id, slot_id, exercise_id, swapped_from_exercise_id, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', ?, ?)
       ON CONFLICT (id) DO UPDATE SET exercise_id = excluded.exercise_id,
         swapped_from_exercise_id = excluded.swapped_from_exercise_id, updated_at = excluded.updated_at`,
      [rowId, workoutId, slotId, exerciseId, from, now, now],
    );
  });
}

/**
 * Performs another exercise in a prescribed slot, for this workout. Naming
 * the prescribed exercise swaps it back.
 *
 * Rows prefilled for the old exercise but never ticked go: they are last
 * time's numbers for a lift that is not going to happen, and would otherwise
 * count towards the slot's sets.
 */
export async function swapExercise(db: Database, workoutId: string, slot: Slot, toExerciseId: string): Promise<void> {
  if (!slot.rx || slot.exerciseId === toExerciseId) return;
  await saveSlot(db, workoutId, slot.id, 'workout.swap_exercise', toExerciseId,
    { swapped_from_exercise_id: slot.rx.exercise_id });
  for (const set of slot.sets) {
    if (set.completed !== 1 && set.exerciseId !== toExerciseId) await deleteSet(db, workoutId, set.id);
  }
}

export interface Alternative {
  id: string;
  name: string;
  category: string;
  equipment: string;
  primaryMuscle: string;
  /** Trains the same movement pattern as the exercise it would replace. */
  sameMovement: boolean;
  /** Workouts this client has done it in. */
  timesDone: number;
  /** Current injuries that say to avoid it. */
  warnings: Contraindication[];
}

/**
 * What could stand in for an exercise.
 *
 * Without a search, the same movement pattern only: what a coach reaches for
 * when a machine is taken. Nothing an injury rules out comes before something
 * it does not, then the same main muscle, then what this client already knows.
 * A search looks through the whole library and keeps the same order.
 */
export async function alternatives(
  db: Database,
  opts: { clientId: string; exerciseId: string; exclude?: string[]; search?: string; limit?: number },
): Promise<Alternative[]> {
  const original = await db.selectOne<{ category: string | null; muscle: string | null }>(
    `SELECT category, primary_muscle AS muscle FROM exercises WHERE id = ?`, [opts.exerciseId],
  );
  const rows = await db.select<Omit<Alternative, 'sameMovement' | 'warnings'>>(
    `SELECT e.id, e.name, coalesce(e.category, '') AS category, coalesce(e.equipment, '') AS equipment,
            coalesce(e.primary_muscle, '') AS primaryMuscle,
            (SELECT count(DISTINCT w.id) FROM set_logs sl JOIN workout_sessions w ON w.id = sl.workout_session_id
              WHERE sl.exercise_id = e.id AND w.client_id = ? AND w.deleted_at IS NULL
                AND sl.completed = 1 AND sl.is_warmup = 0) AS timesDone
       FROM exercises e WHERE e.archived_at IS NULL AND e.id <> ?`,
    [opts.clientId, opts.exerciseId],
  );
  const term = (opts.search ?? '').trim();
  const exclude = new Set(opts.exclude ?? []);
  // "Other" is no pattern at all, so there the muscle stands in for it.
  const pattern = original?.category && original.category !== 'other' ? original.category : null;
  const muscle = original?.muscle?.toLowerCase() || null;
  const same = (r: { category: string; primaryMuscle: string }) => (pattern
    ? r.category === pattern : muscle !== null && r.primaryMuscle.toLowerCase() === muscle);

  const found = rows.filter((r) => !exclude.has(r.id) && (term
    ? [r.name, r.equipment, r.primaryMuscle, r.category, PATTERN_LABEL[r.category] ?? ''].some((v) => libraryMatch(v, term))
    : same(r)));
  const flagged = contraindications(await currentInjuries(db, opts.clientId), found.map((r) => ({ id: r.id, category: r.category || null })));

  return found
    .map((r) => ({ ...r, sameMovement: same(r), warnings: flagged.get(r.id) ?? [] }))
    .sort((a, b) => Number(b.sameMovement) - Number(a.sameMovement)
      || Number(a.warnings.length > 0) - Number(b.warnings.length > 0)
      || Number(b.primaryMuscle.toLowerCase() === muscle) - Number(a.primaryMuscle.toLowerCase() === muscle)
      || b.timesDone - a.timesDone
      || a.name.localeCompare(b.name))
    .slice(0, opts.limit ?? 30);
}

/**
 * What this client did instead, the last time they trained this prescription.
 *
 * Offered, never applied: the rack may be free today. Null when last time
 * went as prescribed.
 */
export async function lastSwap(
  db: Database, clientId: string, slotId: string, workoutId: string,
): Promise<{ id: string; name: string } | null> {
  return db.selectOne<{ id: string; name: string }>(
    `SELECT we.exercise_id AS id, e.name
       FROM workout_exercises we JOIN exercises e ON e.id = we.exercise_id
      WHERE we.slot_id = ? AND we.swapped_from_exercise_id IS NOT NULL AND e.archived_at IS NULL
        AND we.workout_session_id = (
          SELECT w.id FROM workout_sessions w JOIN set_logs sl ON sl.workout_session_id = w.id
           WHERE w.client_id = ? AND w.id <> ? AND w.deleted_at IS NULL
             AND sl.program_exercise_id = ? AND sl.completed = 1 AND sl.is_warmup = 0
           ORDER BY w.performed_on DESC, w.id DESC LIMIT 1)`,
    [slotId, clientId, workoutId, slotId],
  );
}

/* ───────────────────────────── notes ───────────────────────────── */

/** Saves the note on an exercise of this workout; an empty one clears it. */
export async function noteExercise(
  db: Database, workoutId: string, slot: Pick<Slot, 'id' | 'exerciseId'>, notes: string,
): Promise<void> {
  await saveSlot(db, workoutId, slot.id, 'workout.note_exercise', slot.exerciseId,
    { notes: notes.trim().slice(0, MAX_LOG_NOTE) });
}

/** The last note written on this exercise for this client, in another workout. */
export async function lastExerciseNote(
  db: Database, clientId: string, exerciseId: string, workoutId: string,
): Promise<{ notes: string; on: string } | null> {
  return db.selectOne<{ notes: string; on: string }>(
    `SELECT we.notes, w.performed_on AS "on"
       FROM workout_exercises we JOIN workout_sessions w ON w.id = we.workout_session_id
      WHERE w.client_id = ? AND we.exercise_id = ? AND w.id <> ? AND w.deleted_at IS NULL AND we.notes <> ''
      ORDER BY w.performed_on DESC, we.updated_at DESC LIMIT 1`,
    [clientId, exerciseId, workoutId],
  );
}

/* ───────────────────────────── sets ───────────────────────────── */

interface SetRow {
  exercise_id: string; set_index: number; program_exercise_id: string | null;
  reps: number | null; load_grams: number | null; rpe_tenths: number | null; rir: number | null;
  rest_seconds: number | null; tempo: string | null; is_warmup: number; completed: number; notes: string | null;
}

/** A removed set, held so the removal can be undone. */
export interface RemovedSet { workoutId: string; row: SetRow }

async function setRow(db: Database, workoutId: string, setId: string): Promise<SetRow | null> {
  return db.selectOne<SetRow>(
    `SELECT exercise_id, set_index, program_exercise_id, reps, load_grams, rpe_tenths, rir,
            rest_seconds, tempo, is_warmup, completed, notes
       FROM set_logs WHERE id = ? AND workout_session_id = ?`, [setId, workoutId],
  );
}

function inputOf(row: SetRow): SetInput {
  return {
    reps: row.reps, loadGrams: row.load_grams, rpeTenths: row.rpe_tenths, rir: row.rir,
    restSeconds: row.rest_seconds, tempo: row.tempo ?? '', isWarmup: row.is_warmup === 1,
    completed: row.completed === 1, notes: row.notes ?? '', programExerciseId: row.program_exercise_id,
  };
}

/**
 * Changes some of a logged set and keeps the rest.
 *
 * The operation replaces the whole set on the server, so a change sent on its
 * own (the tick, say) would wipe the set's note. Does nothing if the set has
 * gone, removed on another device while this one had it open.
 */
export async function updateSet(db: Database, workoutId: string, setId: string, change: SetInput): Promise<void> {
  const row = await setRow(db, workoutId, setId);
  if (!row) return;
  await logSet(db, workoutId, row.exercise_id, row.set_index, { ...inputOf(row), ...change });
}

/**
 * Removes a set.
 *
 * The numbers after it are not closed up: they are keys the server knows the
 * other sets by, and the screen counts sets by position. If the server had
 * refused the set, the refusal goes too, so "Try Again" cannot bring back a
 * set the trainer has removed.
 */
export async function deleteSet(db: Database, workoutId: string, setId: string): Promise<RemovedSet | null> {
  const row = await setRow(db, workoutId, setId);
  if (!row) return null;
  await act(
    db, 'workout.delete_set',
    { id: setId, workout_id: workoutId, exercise_id: row.exercise_id, set_index: row.set_index },
    async () => {
      await db.execute(`DELETE FROM set_logs WHERE id = ?`, [setId]);
      for (const refused of await outbox.needsAttention(db)) {
        if (refused.type === 'workout.log_set' && refused.data.id === setId) await outbox.discard(db, refused.id);
      }
    },
  );
  return { workoutId, row };
}

/** Puts a removed set back, as a new set in the same place. */
export async function restoreSet(db: Database, removed: RemovedSet): Promise<void> {
  const { workoutId, row } = removed;
  const taken = await db.selectOne(
    `SELECT 1 AS yes FROM set_logs WHERE workout_session_id = ? AND exercise_id = ? AND set_index = ?`,
    [workoutId, row.exercise_id, row.set_index],
  );
  let index = row.set_index;
  if (taken) {
    const last = await db.selectOne<{ n: number }>(
      `SELECT max(set_index) AS n FROM set_logs WHERE workout_session_id = ? AND exercise_id = ?`,
      [workoutId, row.exercise_id],
    );
    index = (last?.n ?? 0) + 1;
  }
  await logSet(db, workoutId, row.exercise_id, index, inputOf(row));
}
