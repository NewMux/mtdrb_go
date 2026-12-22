/**
 * Correcting a workout as it happens: the swap that keeps its prescription,
 * sets edited and removed without losing what was on them, notes, and what a
 * pull may and may not undo — on real SQLite.
 */

import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import type { PullResult } from '@/api/types';
import { seedDemo } from '@/demo/seed';
import { completeWorkout, createClient, logSet, startWorkout } from '@/features/actions';
import {
  alternatives, buildSlots, deleteSet, lastExerciseNote, lastSwap, nextSetIndex, noteExercise, restoreSet, setsDone,
  slotRecords, swapExercise, updateSet, type Slot,
} from '@/features/logger';
import { saveInjury } from '@/features/notes';
import { nextSession, workoutPlan, type Prescription } from '@/features/programs';
import { workoutSets } from '@/features/queries';
import { openOrStartWorkout } from '@/features/workflow';
import { pull } from '@/sync/engine';
import * as outbox from '@/sync/outbox';

let db: MemoryDatabase;
let client: string;
let workout: string;

const rx = (id: string, exercise: string, extra: Partial<Prescription> = {}): Prescription => ({
  id, exercise_id: exercise, exercise_name: exercise, target_sets: 3, ...extra,
} as Prescription);
const plan = [rx('rx1', 'squat'), rx('rx2', 'row')];

beforeEach(async () => {
  db = new MemoryDatabase();
  for (const [id, category, muscle] of [
    ['squat', 'squat', 'Quadriceps'], ['leg press', 'squat', 'Quadriceps'], ['box squat', 'squat', 'Glutes'],
    ['goblet squat', 'squat', 'Quadriceps'], ['row', 'horizontal_pull', 'Back'], ['sled push', 'other', 'Quadriceps'],
  ]) {
    await db.execute(`INSERT INTO exercises (id, name, category, primary_muscle, equipment) VALUES (?, ?, ?, ?, '')`,
      [id, id, category, muscle]);
  }
  client = await createClient(db, 'Dana Rivers');
  workout = await startWorkout(db, client);
});
afterEach(() => { db.close(); });

const slots = async (id = workout) => buildSlots(plan, await workoutSets(db, id), await slotRecords(db, id));
const ops = async (type: string) => (await outbox.pending(db)).filter((e) => e.type === type);
const log = (exercise: string, index: number, extra = {}, id = workout) => logSet(db, id, exercise, index, { reps: 5, loadGrams: 100_000, ...extra });
const pulling = (rows: { collection: string; rows: Record<string, unknown>[] }[]) => {
  const { fetch } = stubFetch(() => ({
    status: 200, body: { cursor: 'c', has_more: false, server_time: '', changes: rows } as PullResult,
  }));
  return pull(db, new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch }));
};

describe('swapping', () => {
  it('keeps the slot and its prescription, and the sets already done where they were done', async () => {
    await log('squat', 1, { programExerciseId: 'rx1' });
    await log('squat', 2, { programExerciseId: 'rx1', completed: false });
    await swapExercise(db, workout, (await slots())[0]!, 'leg press');
    await log('leg press', 1, { programExerciseId: 'rx1' });

    const [first, second, ...rest] = await slots();
    expect(rest).toEqual([]);
    expect(second).toMatchObject({ id: 'rx2', name: 'row', swappedFrom: null });
    expect(first).toMatchObject({ id: 'rx1', exerciseId: 'leg press', rx: { target_sets: 3 }, swappedFrom: { id: 'squat', name: 'squat' } });
    // The squat that was never ticked is gone; the one that was still counts.
    expect(first!.sets.map((s) => [s.exerciseId, s.setIndex])).toEqual([['squat', 1], ['leg press', 1]]);
    expect(setsDone(first!)).toBe(2);
    expect((await ops('workout.swap_exercise'))[0]!.data).toMatchObject({
      workout_id: workout, slot_id: 'rx1', exercise_id: 'leg press', swapped_from_exercise_id: 'squat',
    });
    expect(await ops('workout.delete_set')).toHaveLength(1);
  });

  it('swaps back on the same row, keeping the note', async () => {
    await noteExercise(db, workout, (await slots())[0]!, 'Rack taken');
    await swapExercise(db, workout, (await slots())[0]!, 'leg press');
    await swapExercise(db, workout, (await slots())[0]!, 'squat');
    expect((await slots())[0]).toMatchObject({ exerciseId: 'squat', swappedFrom: null, note: 'Rack taken' });
    expect(await slotRecords(db, workout)).toHaveLength(1);
    const ids = [...await ops('workout.swap_exercise'), ...await ops('workout.note_exercise')].map((o) => o.data.id);
    expect(new Set(ids).size).toBe(1);
  });

  it('offers last time’s swap once, and forgets it when last time went to plan', async () => {
    await swapExercise(db, workout, (await slots())[0]!, 'leg press');
    await log('leg press', 1, { programExerciseId: 'rx1' });
    await db.execute(`UPDATE workout_sessions SET performed_on = '2026-05-01' WHERE id = ?`, [workout]);
    await completeWorkout(db, workout);

    const next = await startWorkout(db, client);
    expect((await slots(next))[0]!.swappedFrom).toBeNull();
    expect(await lastSwap(db, client, 'rx1', next)).toEqual({ id: 'leg press', name: 'leg press' });
    expect(await lastSwap(db, client, 'rx2', next)).toBeNull();

    await log('squat', 1, { programExerciseId: 'rx1' }, next);
    const later = await startWorkout(db, client);
    await db.execute(`UPDATE workout_sessions SET performed_on = '2099-01-01' WHERE id = ?`, [later]);
    expect(await lastSwap(db, client, 'rx1', later)).toBeNull();
  });

  it('suggests the same movement: safe first, then the same muscle, then what the client knows', async () => {
    await log('goblet squat', 1);
    expect((await alternatives(db, { clientId: client, exerciseId: 'squat' })).map((a) => [a.id, a.timesDone]))
      .toEqual([['goblet squat', 1], ['leg press', 0], ['box squat', 0]]);

    await saveInjury(db, {
      clientId: client, bodyArea: 'knee', side: 'left', title: 'Knee', description: '', severity: 2,
      avoidCategories: [], avoidExerciseIds: ['goblet squat'], onsetOn: null,
    });
    const list = await alternatives(db, { clientId: client, exerciseId: 'squat', exclude: ['box squat'] });
    expect(list.map((a) => [a.id, a.warnings.length])).toEqual([['leg press', 0], ['goblet squat', 1]]);

    // A search leaves the movement behind; "other" falls back on the muscle.
    expect((await alternatives(db, { clientId: client, exerciseId: 'squat', search: 'ROW' })).map((a) => [a.id, a.sameMovement]))
      .toEqual([['row', false]]);
    expect((await alternatives(db, { clientId: client, exerciseId: 'sled push' })).map((a) => a.id)).toContain('leg press');
  });
});

describe('sets', () => {
  it('ticks a set without wiping its note, tempo, RIR or prescription', async () => {
    await log('squat', 1, { notes: 'Knee in', tempo: '3-1-1', rir: 2, restSeconds: 90, programExerciseId: 'rx1', completed: false });
    const [set] = await workoutSets(db, workout);
    await updateSet(db, workout, set!.id, { completed: true });
    const sent = (await ops('workout.log_set')).at(-1)!.data;
    expect(sent).toMatchObject({
      id: set!.id, completed: true, notes: 'Knee in', tempo: '3-1-1', rir: 2, rest_seconds: 90, program_exercise_id: 'rx1', reps: 5,
    });
    expect((await workoutSets(db, workout))[0]).toMatchObject({ completed: 1, notes: 'Knee in', tempo: '3-1-1' });
  });

  it('removes a set, and undo brings it back as it was under a new id', async () => {
    await log('squat', 1);
    await log('squat', 2, { notes: 'Fast' });
    const [, second] = await workoutSets(db, workout);
    const removed = await deleteSet(db, workout, second!.id);
    expect(await workoutSets(db, workout)).toHaveLength(1);
    expect((await ops('workout.delete_set'))[0]!.data).toEqual({
      id: second!.id, workout_id: workout, exercise_id: 'squat', set_index: 2,
    });

    await restoreSet(db, removed!);
    const back = (await workoutSets(db, workout))[1]!;
    expect(back).toMatchObject({ setIndex: 2, notes: 'Fast', completed: 1 });
    expect(back.id).not.toBe(second!.id);

    // Its place taken meanwhile: it goes after, never over the other.
    const again = await deleteSet(db, workout, back.id);
    await log('squat', 2, { reps: 3 });
    await restoreSet(db, again!);
    expect((await workoutSets(db, workout)).map((s) => [s.setIndex, s.reps])).toEqual([[1, 5], [2, 3], [3, 5]]);
  });

  it('drops the refusal of a set that is deleted, so Try Again cannot bring it back', async () => {
    await log('squat', 1);
    const [entry] = await ops('workout.log_set');
    await db.execute(`UPDATE outbox SET status = 'rejected' WHERE id = ?`, [entry!.id]);
    await deleteSet(db, workout, (await workoutSets(db, workout))[0]!.id);
    expect(await outbox.needsAttention(db)).toEqual([]);
  });

  it('changes nothing for a set that has gone', async () => {
    const before = (await outbox.pending(db)).length;
    await updateSet(db, workout, 'gone', { reps: 9 });
    expect(await deleteSet(db, workout, 'gone')).toBeNull();
    expect(await outbox.pending(db)).toHaveLength(before);
  });
});

describe('laying out the slots', () => {
  const set = (id: string, exerciseId: string, setIndex: number, programExerciseId: string | null = null) => ({
    id, exerciseId, exerciseName: exerciseId, setIndex, reps: 5, loadGrams: 1, rpeTenths: null, isWarmup: 0, completed: 1,
    notes: '', tempo: '', programExerciseId,
  });
  const names = (list: Slot[]) => list.map((s) => [s.id, s.sets.map((x) => x.id)]);

  it('labels supersets and puts loose sets with their exercise', () => {
    const list = buildSlots(
      [rx('a', 'squat', { superset_group: 'A' }), rx('b', 'row', { superset_group: 'A' })],
      [set('1', 'squat', 1), set('2', 'curl', 1), set('3', 'row', 1, 'deleted-rx')], [], [{ id: 'curl', name: 'curl' }, { id: 'dip', name: 'dip' }],
    );
    expect(list.map((s) => s.label)).toEqual(['A1', 'A2', null, null]);
    expect(names(list)).toEqual([['a', ['1']], ['b', ['3']], ['curl', ['2']], ['dip', []]]);
  });

  it('numbers a new set across the workout, not the slot', () => {
    expect(nextSetIndex([set('1', 'squat', 1, 'a'), set('2', 'squat', 4), set('3', 'row', 9)], 'squat')).toBe(5);
    expect(nextSetIndex([], 'squat')).toBe(1);
  });

  it('still shows a note whose prescription has left the programme', () => {
    const list = buildSlots([], [set('1', 'row', 1, 'gone')], [
      { slotId: 'gone', exerciseId: 'row', exerciseName: 'row', swappedFromId: null, swappedFromName: null, notes: 'Grip slipped' },
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'row', note: 'Grip slipped' });
  });
});

it('shows the last note on an exercise in the next workout, and clears one with empty text', async () => {
  const slot = (await slots())[0]!;
  await noteExercise(db, workout, slot, '  Narrower stance  ');
  const next = await startWorkout(db, client);
  expect((await lastExerciseNote(db, client, 'squat', next))?.notes).toBe('Narrower stance');
  expect(await lastExerciseNote(db, client, 'squat', workout)).toBeNull();
  await noteExercise(db, workout, slot, '   ');
  expect(await lastExerciseNote(db, client, 'squat', next)).toBeNull();
});

describe('pulling', () => {
  const row = (id: string, extra = {}) => ({
    id, workout_session_id: workout, exercise_id: 'squat', set_index: 1, reps: 5, load_grams: 100_000, is_warmup: false, completed: true, notes: '', ...extra,
  });

  it('drops a set removed on another device, but not the one done again in its place', async () => {
    await pulling([{ collection: 'set_logs', rows: [row('old')] }]);
    expect(await workoutSets(db, workout)).toHaveLength(1);
    await pulling([{ collection: 'set_logs', rows: [row('new', { reps: 6 }), row('old', { deleted_at: '2026-05-01T10:00:00Z' })] }]);
    expect((await workoutSets(db, workout)).map((s) => s.id)).toEqual(['new']);
  });

  it('does not bring back a set deleted here whose deletion has not been sent', async () => {
    await pulling([{ collection: 'set_logs', rows: [row('mine')] }]);
    await deleteSet(db, workout, 'mine');
    await pulling([{ collection: 'set_logs', rows: [row('mine')] }]);
    expect(await workoutSets(db, workout)).toEqual([]);
  });

  it('keeps one record per slot when two devices swapped it', async () => {
    await swapExercise(db, workout, (await slots())[0]!, 'leg press');
    await pulling([{ collection: 'workout_exercises', rows: [{
      id: 'theirs', workout_session_id: workout, slot_id: 'rx1', exercise_id: 'box squat', swapped_from_exercise_id: 'squat', notes: '',
    }] }]);
    const records = await slotRecords(db, workout);
    expect(records.map((r) => r.exerciseId)).toEqual(['box squat']);
  });
});

it('seeds the demo with a swap to repeat and notes to read, once', async () => {
  const demo = new MemoryDatabase();
  try {
    await seedDemo(demo);
    const dana = (await demo.selectOne<{ id: string }>(`SELECT id FROM clients WHERE full_name = 'Dana Rivers'`))!.id;
    const next = (await nextSession(demo, dana))!;
    const { id } = await openOrStartWorkout(demo, dana);
    expect((await workoutPlan(demo, id))!.day.id).toBe(next.day.id);
    const offers = await Promise.all(next.day.prescriptions.map((p) => lastSwap(demo, dana, p.id, id)));
    const offered = offers.filter((o) => o !== null);
    expect(offered).toHaveLength(1);
    // Done instead of the prescribed lift, not as well as it.
    expect(await demo.select(
      `SELECT 1 FROM workout_exercises we JOIN set_logs sl ON sl.workout_session_id = we.workout_session_id
          AND sl.exercise_id = we.swapped_from_exercise_id`)).toEqual([]);
    expect((await lastExerciseNote(demo, dana, offered[0]!.id, id))?.notes).toBeTruthy();
    expect((await demo.selectOne<{ n: number }>(`SELECT count(*) AS n FROM set_logs WHERE notes <> ''`))!.n).toBe(2);

    await seedDemo(demo);
    expect((await demo.selectOne<{ n: number }>('SELECT count(*) AS n FROM workout_exercises'))!.n).toBe(1);
  } finally {
    demo.close();
  }
});
