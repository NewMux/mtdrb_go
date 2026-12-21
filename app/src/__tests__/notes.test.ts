/**
 * Coach notes, the injury log, tags and session prep: what is queued for the
 * server, what the device shows at once, the logger's warnings and the demo
 * data — on real SQLite.
 */

import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import type { PullResult } from '@/api/types';
import { seedDemo } from '@/demo/seed';
import { createClient, parseTagIds, saveTag, setClientTags, startWorkout } from '@/features/actions';
import {
  SUGGESTED_AVOID, clientTags, contraindications, currentInjuries, deleteInjury, deleteNote, exerciseWarnings,
  hasPrep, injuryById, injuryError, isSuggestedAvoid, latestNote, listInjuries, listNotes, noteError, programWarnings, saveInjury,
  saveNote, sessionPrep, setInjuryStatus, setNotePinned, tagCounts, tagHue, tagNameTaken, templateWarnings,
  toggleClientTag,
  type Injury, type InjuryDraft,
} from '@/features/notes';
import type { ProgramTemplate } from '@/features/library';
import { rosterOverview } from '@/features/queries';
import { pull } from '@/sync/engine';
import * as outbox from '@/sync/outbox';

let db: MemoryDatabase;
beforeEach(() => { db = new MemoryDatabase(); });
afterEach(() => { db.close(); });

async function lastOp() {
  const ops = await outbox.pending(db);
  return ops[ops.length - 1]!;
}

async function addExercise(name: string, category: string): Promise<string> {
  const id = `ex-${name.toLowerCase().replace(/\s+/g, '-')}`;
  await db.execute(`INSERT INTO exercises (id, name, category, is_custom) VALUES (?, ?, ?, 0)`, [id, name, category]);
  return id;
}

function knee(clientId: string, extra: Partial<InjuryDraft> = {}): InjuryDraft {
  return {
    clientId, bodyArea: 'knee', side: 'left', title: 'Patellar tendon pain', description: 'Sore on stairs',
    severity: 2, avoidCategories: ['squat', 'lunge'], avoidExerciseIds: [], onsetOn: '2026-04-20', ...extra,
  };
}

describe('coach notes', () => {
  it('queues the whole note and shows it at once, newest first with pinned on top', async () => {
    const clientId = await createClient(db, 'Morgan');
    const first = await saveNote(db, { clientId, kind: 'check_in', body: '  Slept badly  ', notedAt: '2026-05-01T08:00:00.000Z' });
    const op = await lastOp();
    expect(op.type).toBe('note.save');
    expect(op.data).toEqual({
      id: first, client_id: clientId, kind: 'check_in', body: 'Slept badly', pinned: false,
      session_id: null, workout_id: null, noted_at: '2026-05-01T08:00:00.000Z',
    });

    const second = await saveNote(db, { clientId, kind: 'note', body: 'Wedding in June', notedAt: '2026-05-03T08:00:00.000Z' });
    expect((await listNotes(db, clientId)).map((n) => n.id)).toEqual([second, first]);
    expect((await latestNote(db, clientId))?.id).toBe(second);

    const older = (await listNotes(db, clientId)).find((n) => n.id === first)!;
    await setNotePinned(db, older, true);
    expect((await listNotes(db, clientId)).map((n) => n.id)).toEqual([first, second]);
    // Pinning is not writing: the latest note is still the newest one.
    expect((await latestNote(db, clientId))?.id).toBe(second);
  });

  it('keeps the moment it was written when edited, and links a session note to its workout', async () => {
    const clientId = await createClient(db, 'Dana');
    const workoutId = await startWorkout(db, clientId);
    const id = await saveNote(db, { clientId, kind: 'session', body: 'Good depth', workoutId, notedAt: '2026-05-01T18:00:00.000Z' });
    await saveNote(db, { id, clientId, kind: 'session', body: 'Good depth on every set', workoutId });
    const op = await lastOp();
    expect(op.data).toMatchObject({ id, body: 'Good depth on every set', workout_id: workoutId, noted_at: '2026-05-01T18:00:00.000Z' });
    const [note] = await listNotes(db, clientId);
    expect(note).toMatchObject({ body: 'Good depth on every set', workoutId, notedAt: '2026-05-01T18:00:00.000Z' });
  });

  it('is deleted for good and refuses empty or enormous text', async () => {
    const clientId = await createClient(db, 'Leo');
    const id = await saveNote(db, { clientId, kind: 'note', body: 'Eat more' });
    await deleteNote(db, id);
    expect((await lastOp())).toMatchObject({ type: 'note.delete', data: { note_id: id } });
    expect(await listNotes(db, clientId)).toEqual([]);
    // A save queued before the delete does not bring it back on this device.
    await saveNote(db, { id, clientId, kind: 'note', body: 'Back?' });
    expect(await listNotes(db, clientId)).toEqual([]);

    expect(noteError({ clientId, kind: 'note', body: '   ' })).toBe('empty');
    expect(noteError({ clientId, kind: 'note', body: 'x'.repeat(10_001) })).toBe('tooLong');
    expect(noteError({ clientId, kind: 'note', body: 'ok' })).toBeNull();
  });
});

describe('the injury log', () => {
  it('queues the injury sorted and without duplicates, and keeps status for its own operation', async () => {
    const clientId = await createClient(db, 'Morgan');
    const id = await saveInjury(db, knee(clientId, { avoidCategories: ['squat', 'lunge', 'squat'], avoidExerciseIds: ['b', 'a', 'b'] }));
    const op = await lastOp();
    expect(op.type).toBe('injury.save');
    expect(op.data).toMatchObject({
      id, client_id: clientId, body_area: 'knee', side: 'left', severity: 2, status: 'active',
      avoid_categories: ['lunge', 'squat'], avoid_exercise_ids: ['a', 'b'], onset_on: '2026-04-20', resolved_on: null,
    });
    expect(await injuryById(db, id)).toMatchObject({ avoidCategories: ['lunge', 'squat'], avoidExerciseIds: ['a', 'b'], status: 'active' });

    // Resolved, then edited: the edit leaves status alone.
    await setInjuryStatus(db, id, 'resolved', new Date(2026, 4, 2, 12));
    expect(await lastOp()).toMatchObject({ type: 'injury.status', data: { injury_id: id, status: 'resolved', resolved_on: '2026-05-02' } });
    await saveInjury(db, { ...knee(clientId), id, severity: 1 });
    expect(await injuryById(db, id)).toMatchObject({ status: 'resolved', resolvedOn: '2026-05-02', severity: 1 });

    // Resolving again keeps the first day; a flare-up clears it.
    await setInjuryStatus(db, id, 'resolved', new Date(2026, 4, 9, 12));
    expect((await injuryById(db, id))?.resolvedOn).toBe('2026-05-02');
    await setInjuryStatus(db, id, 'active');
    expect(await injuryById(db, id)).toMatchObject({ status: 'active', resolvedOn: null });
    expect((await currentInjuries(db, clientId)).map((i) => i.id)).toEqual([id]);
  });

  it('lists current injuries first, the most severe first, and removes one entered by mistake', async () => {
    const clientId = await createClient(db, 'Jamal');
    const mild = await saveInjury(db, knee(clientId, { severity: 1, title: 'Mild' }));
    const severe = await saveInjury(db, knee(clientId, { severity: 3, title: 'Severe', bodyArea: 'shoulder' }));
    const healed = await saveInjury(db, knee(clientId, { severity: 3, title: 'Healed', status: 'resolved' }));
    expect((await listInjuries(db, clientId)).map((i) => i.id)).toEqual([severe, mild, healed]);
    expect((await injuryById(db, healed))?.resolvedOn).not.toBeNull();

    const injury = (await injuryById(db, mild))!;
    await deleteInjury(db, injury);
    expect(await lastOp()).toMatchObject({ type: 'injury.save', data: { id: mild, deleted: true } });
    expect((await listInjuries(db, clientId)).map((i) => i.id)).toEqual([severe, healed]);
  });

  it('checks what the server checks', () => {
    const draft = knee('c1');
    expect(injuryError(draft, '2026-05-01')).toBeNull();
    expect(injuryError({ ...draft, title: ' ' }, '2026-05-01')).toBe('title');
    expect(injuryError({ ...draft, description: 'x'.repeat(1001) }, '2026-05-01')).toBe('descriptionTooLong');
    expect(injuryError({ ...draft, onsetOn: '2026-05-02' }, '2026-05-01')).toBe('onsetFuture');
  });

  it('suggests what to avoid for every area', () => {
    expect(SUGGESTED_AVOID.knee).toEqual(['squat', 'lunge']);
    expect(SUGGESTED_AVOID.lower_back).toContain('hinge');
    expect(SUGGESTED_AVOID.other).toEqual([]);
    // Stored lists come back sorted; that is not the trainer changing them.
    expect(isSuggestedAvoid('knee', ['lunge', 'squat'])).toBe(true);
    expect(isSuggestedAvoid('knee', ['squat'])).toBe(false);
  });

  it('arrives from the server as rows the device reads', async () => {
    const clientId = await createClient(db, 'Priya');
    const page: PullResult = {
      cursor: 'c', has_more: false, server_time: '',
      changes: [
        { collection: 'client_injuries', rows: [{
          id: 'inj-1', client_id: clientId, body_area: 'lower_back', side: 'none', title: 'Disc irritation',
          description: '', severity: 3, status: 'recovering', avoid_categories: ['hinge', 'olympic'],
          avoid_exercise_ids: [], onset_on: '2026-04-01', resolved_on: null,
          created_at: '2026-04-01T08:00:00+00:00', updated_at: '2026-04-01T08:00:00+00:00', deleted_at: null,
        }] },
        { collection: 'client_notes', rows: [{
          id: 'note-1', client_id: clientId, kind: 'check_in', body: 'Better today', pinned: true,
          session_id: null, workout_id: null, author_id: null, noted_at: '2026-05-01T08:00:00+00:00',
          created_at: '2026-05-01T08:00:00+00:00', updated_at: '2026-05-01T08:00:00+00:00', deleted_at: null,
        }] },
      ],
    };
    const { fetch } = stubFetch(() => ({ status: 200, body: page }));
    await pull(db, new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch }));
    expect(await currentInjuries(db, clientId)).toEqual([expect.objectContaining({
      id: 'inj-1', bodyArea: 'lower_back', severity: 3, status: 'recovering', avoidCategories: ['hinge', 'olympic'],
    })]);
    expect(await latestNote(db, clientId)).toMatchObject({ id: 'note-1', pinned: true, notedAt: '2026-05-01T08:00:00.000Z' });
  });
});

describe('contraindications', () => {
  const injury = (over: Partial<Injury>): Injury => ({
    id: 'i', clientId: 'c', bodyArea: 'knee', side: 'left', title: 'Knee', description: '', severity: 2,
    status: 'active', avoidCategories: ['squat'], avoidExerciseIds: [], onsetOn: null, resolvedOn: null, ...over,
  });

  it('flags by name and by pattern, the most severe first, and ignores resolved injuries', () => {
    const hits = contraindications([
      injury({ id: 'mild', severity: 1, avoidCategories: ['squat'] }),
      injury({ id: 'severe', severity: 3, avoidCategories: [], avoidExerciseIds: ['press'] }),
      injury({ id: 'healed', status: 'resolved', avoidCategories: ['hinge'] }),
      injury({ id: 'mending', status: 'recovering', severity: 2, avoidCategories: ['vertical_push'] }),
    ], [
      { id: 'squat', category: 'squat' },
      { id: 'press', category: 'vertical_push' },
      { id: 'deadlift', category: 'hinge' },
      { id: 'row', category: null },
    ]);
    expect([...hits.keys()].sort()).toEqual(['press', 'squat']);
    expect(hits.get('squat')!.map((h) => [h.injury.id, h.reason])).toEqual([['mild', 'pattern']]);
    expect(hits.get('press')!.map((h) => [h.injury.id, h.reason])).toEqual([['severe', 'exercise'], ['mending', 'pattern']]);
  });

  it('warns the logger and Assign Program from the device', async () => {
    const clientId = await createClient(db, 'Morgan');
    const squat = await addExercise('Back Squat', 'squat');
    const bench = await addExercise('Bench Press', 'horizontal_push');
    const lunge = await addExercise('Walking Lunge', 'lunge');
    expect((await exerciseWarnings(db, clientId, [squat, bench])).size).toBe(0);

    await saveInjury(db, knee(clientId));
    const warnings = await exerciseWarnings(db, clientId, [squat, bench, lunge, squat]);
    expect([...warnings.keys()].sort()).toEqual([lunge, squat].sort());

    const programId = 'prog-1';
    const structure = { blocks: [{ id: 'b', name: 'Block', weeks: 4, sort_order: 0, notes: '', days: [{
      id: 'd', name: 'Day A', sort_order: 0, notes: '', prescriptions: [
        { id: 'p1', exercise_id: squat, sort_order: 0, target_sets: 3 },
        { id: 'p2', exercise_id: bench, sort_order: 1, target_sets: 3 },
        { id: 'p3', exercise_id: lunge, sort_order: 2, target_sets: 3 },
      ],
    }] }] };
    await db.execute(`INSERT INTO programs (id, name, description, is_template, structure) VALUES (?, 'Legs', '', 0, ?)`,
      [programId, JSON.stringify(structure)]);
    expect(await programWarnings(db, clientId, programId)).toEqual(['Back Squat', 'Walking Lunge']);

    // A starter template is warned about before it is copied in.
    const template = {
      key: 'x', name: 'X', summary: '', level: 'Beginner', goal: 'Strength', daysPerWeek: 1, weeks: 1, hue: 'green', icon: 'sparkles',
      days: [{ name: 'A', exercises: [
        { name: 'back squat', sets: 3, reps: [5, 5] }, { name: 'Bench Press', sets: 3, reps: [5, 5] }, { name: 'Not In Library', sets: 1, reps: [1, 1] },
      ] }],
    } as ProgramTemplate;
    expect(await templateWarnings(db, clientId, template)).toEqual(['Back Squat']);
  });
});

describe('tags', () => {
  it('shows a client\'s tags, counts them on the roster and filters by them', async () => {
    const dana = await createClient(db, 'Dana');
    const leo = await createClient(db, 'Leo');
    const vip = await saveTag(db, { name: 'VIP', colour: 'yellow' });
    const rehab = await saveTag(db, { name: 'Rehab', colour: 'nonsense' });
    await setClientTags(db, dana, [vip, rehab]);
    await setClientTags(db, leo, [vip]);

    expect((await clientTags(db, dana)).map((t) => t.name)).toEqual(['Rehab', 'VIP']);
    const counts = await tagCounts(db);
    expect([counts.get(vip), counts.get(rehab)]).toEqual([2, 1]);
    const roster = await rosterOverview(db);
    expect(roster.filter((c) => parseTagIds(c.tagIds).includes(rehab)).map((c) => c.fullName)).toEqual(['Dana']);

    expect(tagHue('yellow')).toBe('yellow');
    expect(tagHue('nonsense')).toBe('gray');
    expect(tagNameTaken(await (async () => [{ id: vip, name: 'VIP', colour: null }])(), ' vip ')).toBe(true);
    expect(tagNameTaken([{ id: vip, name: 'VIP', colour: null }], 'VIP', vip)).toBe(false);
  });
});

describe('changing tags', () => {
  it('keeps both of two quick taps, takes one off, and renames in place', async () => {
    const dana = await createClient(db, 'Dana');
    const vip = await saveTag(db, { name: 'VIP', colour: 'yellow' });
    const rehab = await saveTag(db, { name: 'Rehab', colour: 'red' });
    await toggleClientTag(db, dana, vip);
    await toggleClientTag(db, dana, rehab);
    expect((await lastOp())).toMatchObject({ type: 'client.set_tags', data: { client_id: dana, tag_ids: [vip, rehab].sort() } });
    await toggleClientTag(db, dana, vip);
    await saveTag(db, { id: rehab, name: 'Physio', colour: 'teal' });
    expect(await clientTags(db, dana)).toEqual([{ id: rehab, name: 'Physio', colour: 'teal' }]);
  });
});

describe('session prep', () => {
  it('gathers current injuries, the latest note, the active goal and the last workout', async () => {
    const clientId = await createClient(db, 'Morgan');
    expect(hasPrep(await sessionPrep(db, clientId))).toBe(false);

    await saveInjury(db, knee(clientId));
    await saveInjury(db, knee(clientId, { title: 'Old ankle', bodyArea: 'ankle_foot', status: 'resolved' }));
    await saveNote(db, { clientId, kind: 'check_in', body: 'Knee better', notedAt: '2026-05-02T08:00:00.000Z' });
    await db.execute(
      `INSERT INTO client_goals (id, client_id, kind, metric, direction, title, starts_on, status)
       VALUES ('g1', ?, 'lose_weight', 'body_weight', 'decrease', 'Lose 8 kg', '2026-04-01', 'active')`, [clientId]);
    await db.execute(
      `INSERT INTO workout_sessions (id, client_id, performed_on, status, created_at) VALUES ('w1', ?, '2026-04-30', 'completed', '2026-04-30T10:00:00Z')`,
      [clientId]);
    await db.execute(
      `INSERT INTO set_logs (id, workout_session_id, exercise_id, set_index, reps, completed, is_warmup)
       VALUES ('s1', 'w1', 'e', 1, 5, 1, 0), ('s2', 'w1', 'e', 2, 5, 1, 0), ('s3', 'w1', 'e', 3, 5, 1, 1)`);

    const prep = await sessionPrep(db, clientId);
    expect(prep.injuries.map((i) => i.title)).toEqual(['Patellar tendon pain']);
    expect(prep.latestNote?.body).toBe('Knee better');
    expect(prep.goal?.title).toBe('Lose 8 kg');
    expect(prep.lastWorkout).toEqual({ id: 'w1', performedOn: '2026-04-30', sets: 2 });
    expect(hasPrep(prep)).toBe(true);
  });
});

describe('demo data', () => {
  it('seeds tags, injuries and notes once, with a warning the logger can show', async () => {
    await seedDemo(db);
    await seedDemo(db);
    const morgan = (await db.selectOne<{ id: string }>(`SELECT id FROM clients WHERE full_name = 'Morgan Hale'`))!.id;
    const injuries = await currentInjuries(db, morgan);
    expect(injuries.map((i) => i.title)).toEqual(['Patellar tendon pain']);
    expect((await listNotes(db, morgan)).length).toBe(3);
    expect((await clientTags(db, morgan)).map((t) => t.name)).toEqual(['Rehab']);
    const squat = (await db.selectOne<{ id: string }>(`SELECT id FROM exercises WHERE name = 'Back Squat'`))!.id;
    expect((await exerciseWarnings(db, morgan, [squat])).size).toBe(1);
    const count = await db.selectOne<{ n: number }>('SELECT count(*) AS n FROM client_injuries');
    expect(count?.n).toBe(3);
  });
});
