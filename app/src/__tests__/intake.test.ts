/**
 * Taking on a client: the PAR-Q and its clearance, the waiver and the drawn
 * signature, a full client edit and archiving, tags, and what intake still
 * needs — on real SQLite, with the outbox the server will see.
 */

import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import type { PullResult } from '@/api/types';
import { seedDemo } from '@/demo/seed';
import {
  createClient, deleteTag, parseTagIds, recordBiometrics, saveTag, setClientArchived, setClientTags, updateClient,
} from '@/features/actions';
import {
  activeWaiver, birthInput, clearParq, parseBirthDate, hasSigned, intakeProgress, latestParq, parqComplete, parqNeedsClearance,
  PARQ_QUESTIONS, publishWaiver, signaturePath, signWaiver, submitParq, MAX_SIGNATURE_PATH,
  type ParqAnswers,
} from '@/features/intake';
import { clientFlags, nudges } from '@/features/insights';
import { emailInUse, listClients, rosterOverview } from '@/features/queries';
import { saveGoal } from '@/features/goals';
import { pull } from '@/sync/engine';
import * as outbox from '@/sync/outbox';

const allNo = (): ParqAnswers => Object.fromEntries(PARQ_QUESTIONS.map((q) => [q, false])) as ParqAnswers;

let db: MemoryDatabase;
beforeEach(() => { db = new MemoryDatabase(); });
afterEach(() => { db.close(); });

async function lastOp() {
  const ops = await outbox.pending(db);
  return ops[ops.length - 1]!;
}

describe('PAR-Q', () => {
  it('is complete only with all seven answered, and any yes asks for clearance', () => {
    expect(parqComplete({ heart_condition: false })).toBe(false);
    expect(parqComplete(allNo())).toBe(true);
    expect(parqNeedsClearance(allNo())).toBe(false);
    expect(parqNeedsClearance({ ...allNo(), bone_or_joint_problem: true })).toBe(true);
  });

  it('is recorded offline in the server\'s order, flagged at once, and cleared', async () => {
    const clientId = await createClient(db, 'Dana');
    expect((await clientFlags(db, clientId)).map((f) => f.key)).toContain('parq');

    const at = new Date('2026-05-01T08:30:00Z');
    const id = await submitParq(db, clientId, { ...allNo(), bone_or_joint_problem: true }, at);
    const op = await lastOp();
    expect(op.type).toBe('parq.submit');
    expect(op.data).toMatchObject({ id, client_id: clientId, completed_at: at.toISOString() });
    const sent = (op.data as { answers: { question: string; yes: boolean }[] }).answers;
    expect(sent.map((a) => a.question)).toEqual([...PARQ_QUESTIONS]);
    // Yes or no only: the clearance is the server's to decide, and no detail travels.
    expect(Object.keys(op.data)).not.toContain('requires_clearance');
    expect(sent.every((a) => Object.keys(a).sort().join() === 'question,yes')).toBe(true);

    const parq = await latestParq(db, clientId);
    expect(parq).toMatchObject({ id, requiresClearance: true, clearedAt: null });
    expect((await clientFlags(db, clientId)).map((f) => f.key)).toContain('clearance');

    await clearParq(db, parq!, new Date('2026-05-03T10:00:00Z'));
    expect((await lastOp()).data).toMatchObject({ response_id: id, client_id: clientId, cleared_at: '2026-05-03T10:00:00.000Z' });
    expect((await latestParq(db, clientId))?.clearedAt).toBe('2026-05-03T10:00:00.000Z');
    expect((await clientFlags(db, clientId)).map((f) => f.key)).not.toContain('clearance');
  });

  it('nudges for clearance from the latest questionnaire only', async () => {
    const clientId = await createClient(db, 'Dana');
    await submitParq(db, clientId, { ...allNo(), heart_condition: true }, new Date('2026-05-01T08:00:00Z'));
    const flagged = (await nudges(db)).filter((n) => n.clientId === clientId && n.kind === 'clearance');
    expect(flagged).toHaveLength(1);

    // Answered again later with nothing to clear: the profile stops flagging
    // them, and so must Today, or the old screen nags for good.
    await submitParq(db, clientId, allNo(), new Date('2026-06-01T08:00:00Z'));
    expect((await clientFlags(db, clientId)).map((f) => f.key)).not.toContain('clearance');
    expect((await nudges(db)).filter((n) => n.clientId === clientId && n.kind === 'clearance')).toEqual([]);
  });

  it('refuses a partial questionnaire before anything is written', async () => {
    const clientId = await createClient(db, 'Dana');
    await expect(submitParq(db, clientId, { heart_condition: false })).rejects.toThrow();
    expect(await latestParq(db, clientId)).toBeNull();
  });

  it('reads the answers the server pulls, without their detail', async () => {
    await db.execute(
      `INSERT INTO parq_responses (id, client_id, answers, requires_clearance, completed_at)
       VALUES ('p1', 'c1', ?, 1, '2026-05-01T08:00:00.000Z')`,
      [JSON.stringify([{ question: 'heart_condition', yes: true }, { question: 'chest_pain_rest', yes: false }])],
    );
    expect((await latestParq(db, 'c1'))?.answers).toEqual([
      { question: 'heart_condition', yes: true }, { question: 'chest_pain_rest', yes: false },
    ]);
  });
});

describe('a date of birth', () => {
  const today = new Date(2026, 4, 1);
  it('reads year-first and day-first, in either script', () => {
    expect(parseBirthDate('1990-04-02', today)).toBe('1990-04-02');
    expect(parseBirthDate('2/4/1990', today)).toBe('1990-04-02');
    expect(parseBirthDate('02.04.1990', today)).toBe('1990-04-02');
    expect(parseBirthDate('٠٢/٠٤/١٩٩٠', today)).toBe('1990-04-02');
  });
  it('shows a stored day the way it is typed, and reads it back', () => {
    expect(birthInput('1990-04-02')).toBe('02/04/1990');
    expect(parseBirthDate(birthInput('1990-04-02'), today)).toBe('1990-04-02');
    expect(birthInput(null)).toBe('');
  });
  it('is nothing when empty and refused when not a real past day', () => {
    expect(parseBirthDate('  ', today)).toBeUndefined();
    expect(parseBirthDate('31/02/1990', today)).toBeNull();
    expect(parseBirthDate('2027-01-01', today)).toBeNull();
    expect(parseBirthDate('1850-01-01', today)).toBeNull();
    expect(parseBirthDate('April 2', today)).toBeNull();
  });
});

describe('the drawn signature', () => {
  it('becomes path data with nothing but commands and numbers', () => {
    const path = signaturePath([
      [{ x: 10, y: 20 }, { x: 10.2, y: 20.1 }, { x: 15.04, y: 22.96 }, { x: 30, y: 25 }],
      [{ x: 40, y: 40 }],
    ]);
    // The near-duplicate point is dropped, values are rounded, a tap is a dot.
    expect(path).toBe('M10 20 L15 23 L30 25 M40 40 L40.5 40');
    expect(path).toMatch(/^[MLQCZmlqcz0-9 .,-]+$/);
  });

  it('is nothing when nothing was drawn, or too much to keep', () => {
    expect(signaturePath([])).toBeNull();
    expect(signaturePath([[]])).toBeNull();
    const scribble = Array.from({ length: 5000 }, (_, i) => ({ x: (i * 7) % 300, y: (i * 13) % 120 }));
    expect(signaturePath([scribble])).toBeNull();
    expect(MAX_SIGNATURE_PATH).toBe(32_768);
  });

  it('never writes negative or non-finite coordinates', () => {
    expect(signaturePath([[{ x: -5, y: 3 }, { x: Number.NaN, y: 2 }, { x: 4, y: 9 }]])).toBe('M0 3 L4 9');
  });
});

describe('the waiver', () => {
  it('is published as versions, and a client signs the active one offline', async () => {
    const clientId = await createClient(db, 'Dana Rivers');
    expect(await activeWaiver(db)).toBeNull();

    const v1 = await publishWaiver(db, 'Training Agreement', 'I take part at my own risk.');
    expect((await lastOp())).toMatchObject({ type: 'waiver.publish', data: { id: v1, title: 'Training Agreement' } });
    const v2 = await publishWaiver(db, 'training agreement', 'Better words.');
    const active = await activeWaiver(db);
    expect(active).toMatchObject({ id: v2, version: 2, body: 'Better words.' });

    await signWaiver(db, {
      clientId, waiverId: v2, signedName: '  Dana Rivers ',
      strokes: [[{ x: 1, y: 1 }, { x: 20, y: 5 }]], at: new Date('2026-05-01T09:00:00Z'),
    });
    const op = await lastOp();
    expect(op.type).toBe('waiver.sign');
    expect(op.data).toMatchObject({
      waiver_id: v2, client_id: clientId, signed_name: 'Dana Rivers',
      signature_svg: 'M1 1 L20 5', signed_at: '2026-05-01T09:00:00.000Z',
    });
    expect(await hasSigned(db, clientId, v2)).toBe(true);
    expect(await hasSigned(db, clientId, v1)).toBe(false);
    expect((await clientFlags(db, clientId)).map((f) => f.key)).not.toContain('waiver');
    const row = await db.selectOne<{ drawn: number }>('SELECT drawn FROM waiver_signatures WHERE client_id = ?', [clientId]);
    expect(row?.drawn).toBe(1);
  });

  it('needs a name to be signed', async () => {
    const w = await publishWaiver(db, 'Waiver', 'Text.');
    await expect(signWaiver(db, { clientId: 'c1', waiverId: w, signedName: ' ' })).rejects.toThrow();
  });

  it('keeps one signature per client and waiver when another device signed first', async () => {
    const clientId = await createClient(db, 'Dana');
    const waiverId = await publishWaiver(db, 'Waiver', 'Text.');
    await signWaiver(db, { clientId, waiverId, signedName: 'Dana' });

    const page: PullResult = {
      cursor: 'c', has_more: false, server_time: '',
      changes: [{ collection: 'waiver_signatures', rows: [{
        id: 'from-the-other-device', waiver_id: waiverId, client_id: clientId, signed_name: 'Dana',
        signed_at: '2026-05-01T08:00:00Z', signature_media_id: null, drawn: false,
      }] }],
    };
    const { fetch } = stubFetch(() => ({ status: 200, body: page }));
    await pull(db, new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch }));
    const rows = await db.select<{ id: string }>('SELECT id FROM waiver_signatures WHERE client_id = ?', [clientId]);
    expect(rows.map((r) => r.id)).toEqual(['from-the-other-device']);
  });
});

describe('editing a client', () => {
  it('sends only what changed, and null clears a field', async () => {
    const id = await createClient(db, 'Dana', {
      phone: '+971 50 000 0000', email: 'Dana@Example.com', dateOfBirth: '1990-04-02',
      emergencyContactName: 'Sam', emergencyContactPhone: '+971 50 111 1111',
    });
    const created = await lastOp();
    expect(created.data).toMatchObject({
      email: 'dana@example.com', date_of_birth: '1990-04-02', emergency_contact_name: 'Sam',
    });

    await updateClient(db, id, { phone: '+971 50 123 4567', dateOfBirth: null, defaultRateMinor: 30000, allowOverdraft: true });
    expect((await lastOp()).data).toEqual({
      client_id: id, phone: '+971 50 123 4567', date_of_birth: null, default_rate_minor: 30000, allow_overdraft: true,
    });
    const row = await db.selectOne<Record<string, unknown>>('SELECT * FROM clients WHERE id = ?', [id]);
    expect(row).toMatchObject({
      phone: '+971 50 123 4567', date_of_birth: null, default_rate_minor: 30000, allow_overdraft: 1,
      email: 'dana@example.com', emergency_contact_name: 'Sam',
    });

    // An emptied field is a cleared one, not an empty string on the server.
    await updateClient(db, id, { emergencyContactPhone: '  ' });
    expect((await lastOp()).data).toEqual({ client_id: id, emergency_contact_phone: null });
  });

  it('archives a client out of the roster, the pickers and the nudges, and back', async () => {
    const id = await createClient(db, 'Leaving Lee');
    await createClient(db, 'Staying Sam');
    await setClientArchived(db, id, true);
    expect((await lastOp()).data).toEqual({ client_id: id, status: 'archived' });

    expect((await listClients(db)).map((c) => c.fullName)).toEqual(['Staying Sam']);
    expect((await rosterOverview(db)).map((c) => c.fullName)).toEqual(['Staying Sam']);
    const everyone = await rosterOverview(db, '', { includeArchived: true });
    expect(everyone.find((c) => c.id === id)?.status).toBe('archived');

    // A goal reached is a nudge while they train here, and not once they have left.
    await setClientArchived(db, id, false);
    await saveGoal(db, { clientId: id, kind: 'lose_weight', metric: 'body_weight', title: 'Lose 5 kg', baselineValue: 85_000, targetValue: 80_000 });
    await recordBiometrics(db, id, { weightGrams: 79_500 });
    expect((await nudges(db)).some((n) => n.clientId === id && n.kind === 'goal_reached')).toBe(true);
    await setClientArchived(db, id, true);
    expect((await nudges(db)).filter((n) => n.clientId === id)).toEqual([]);

    await setClientArchived(db, id, false);
    expect((await listClients(db)).map((c) => c.fullName)).toEqual(['Leaving Lee', 'Staying Sam']);
  });
});

describe('an email already on the roster', () => {
  it('is caught on the device, case and spaces aside, archived clients included', async () => {
    const dana = await createClient(db, 'Dana', { email: 'Dana@Example.com' });
    expect(await emailInUse(db, ' dana@example.COM ')).toBe(true);
    // Their own email is not someone else's.
    expect(await emailInUse(db, 'dana@example.com', dana)).toBe(false);
    expect(await emailInUse(db, '')).toBe(false);
    expect(await emailInUse(db, 'sam@example.com')).toBe(false);
    // The server keeps archived clients' emails, so a second one would be refused.
    await setClientArchived(db, dana, true);
    expect(await emailInUse(db, 'dana@example.com')).toBe(true);
  });
});

describe('tags', () => {
  it('are saved, assigned and removed offline, and removal leaves the clients', async () => {
    const id = await createClient(db, 'Dana');
    const vip = await saveTag(db, { name: ' VIP ', colour: '#FF9500' });
    const rehab = await saveTag(db, { name: 'Rehab' });
    await setClientTags(db, id, [rehab, vip, vip]);
    expect((await lastOp()).data).toEqual({ client_id: id, tag_ids: [rehab, vip].sort() });

    await deleteTag(db, vip);
    expect((await lastOp())).toMatchObject({ type: 'tag.delete', data: { tag_id: vip } });
    const row = await db.selectOne<{ tag_ids: string }>('SELECT tag_ids FROM clients WHERE id = ?', [id]);
    expect(parseTagIds(row?.tag_ids)).toEqual([rehab]);
    const gone = await db.selectOne<{ deleted_at: string | null }>('SELECT deleted_at FROM tags WHERE id = ?', [vip]);
    expect(gone?.deleted_at).not.toBeNull();
  });

  it('reads tag ids from a pulled row, an old row or nonsense', () => {
    expect(parseTagIds('["a","b"]')).toEqual(['a', 'b']);
    expect(parseTagIds(null)).toEqual([]);
    expect(parseTagIds('{nope')).toEqual([]);
  });
});

describe('intake progress', () => {
  it('names the next step until everything is on file', async () => {
    const id = await createClient(db, 'Dana');
    let p = await intakeProgress(db, id);
    expect(p.next).toBe('contact');
    expect(p.completed).toBe(0);

    await updateClient(db, id, { phone: '+971 50 123 4567' });
    await saveGoal(db, { clientId: id, kind: 'general_health', metric: 'sessions_per_week', title: 'Train twice a week', targetValue: 2 });
    p = await intakeProgress(db, id);
    expect(p.next).toBe('health');

    await submitParq(db, id, { ...allNo(), heart_condition: true });
    p = await intakeProgress(db, id);
    expect(p.done.health).toBe(true);
    expect(p.needsClearance).toBe(true);
    expect(p.next).toBe('waiver');

    const w = await publishWaiver(db, 'Waiver', 'Text.');
    await signWaiver(db, { clientId: id, waiverId: w, signedName: 'Dana' });
    await recordBiometrics(db, id, { weightGrams: 80_000 });
    p = await intakeProgress(db, id);
    expect(p.next).toBe('first');

    await db.execute(`INSERT INTO program_assignments (id, program_id, client_id, status) VALUES ('a1', 'p1', ?, 'active')`, [id]);
    p = await intakeProgress(db, id);
    expect(p.next).toBeNull();
    expect(p.completed).toBe(p.total);
  });
});

describe('the demo practice', () => {
  it('has a waiver the signatures point at, real PAR-Q answers, and an archived client', async () => {
    await seedDemo(db);
    const waiver = await activeWaiver(db);
    expect(waiver?.body.length).toBeGreaterThan(100);
    const orphans = await db.selectOne<{ n: number }>(
      `SELECT count(*) AS n FROM waiver_signatures s WHERE s.waiver_id IS NULL
          OR NOT EXISTS (SELECT 1 FROM waivers w WHERE w.id = s.waiver_id)`,
    );
    expect(orphans?.n).toBe(0);
    const parqs = await db.select<{ answers: string }>('SELECT answers FROM parq_responses');
    expect(parqs.length).toBeGreaterThan(0);
    for (const p of parqs) expect(JSON.parse(p.answers)).toHaveLength(PARQ_QUESTIONS.length);
    const archived = await rosterOverview(db, '', { includeArchived: true });
    expect(archived.some((c) => c.status === 'archived')).toBe(true);
    // Seeding again changes nothing.
    await seedDemo(db);
    expect((await db.select('SELECT id FROM waivers')).length).toBe(1);
  });
});
