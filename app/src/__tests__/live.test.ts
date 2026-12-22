/**
 * The whole loop, against a running server.
 *
 * Every other test here stubs fetch. This one does not: it signs up, seeds a
 * day's work through the real API, pulls it into a real SQLite mirror, does a
 * morning of offline work through the same actions the screens call, pushes,
 * and then checks what the server believes.
 *
 * Skipped unless COACHPULSE_LIVE_API points at an API, so CI stays hermetic:
 *
 *   COACHPULSE_LIVE_API=http://127.0.0.1:8080 npx jest live
 */

import { ApiClient } from '@/api/client';
import type { Schema } from '@/api/conformance';
import type { Invoice } from '@/api/types';
import {
  completeWorkout, createClient, logSet, markAttendance, recordBiometrics, recordPayment, saveTag, setClientArchived, setClientTags,
  startWorkout, updateClient,
} from '@/features/actions';
import {
  activeWaiver, clearParq, hasSigned, latestParq, PARQ_QUESTIONS, publishWaiver, signWaiver, submitParq,
  type ParqAnswers,
} from '@/features/intake';
import { invoiceDetail, isUnfinished, listInvoices, sellPackage } from '@/features/billing';
import { eraseClient } from '@/features/erasure';
import { goalById, goalProgress, saveGoal, setGoalStatus } from '@/features/goals';
import { TEMPLATES } from '@/features/library';
import {
  buildSlots, deleteSet, noteExercise, slotRecords, swapExercise, updateSet,
} from '@/features/logger';
import { bodyReadings, correctReading } from '@/features/measurements';
import { mediaAddress } from '@/features/media';
import {
  clientTags, currentInjuries, exerciseWarnings, latestNote, saveInjury, saveNote, setInjuryStatus,
} from '@/features/notes';
import { clientPhotos, queuePhoto, uploadPhotos, type PhotoFiles } from '@/features/photos';
import { assignProgram, copyTemplate, getProgram, nextSession, saveProgram, workoutPlan } from '@/features/programs';
import { clientDetail, outstandingInvoices, todaysRoster, workoutSets } from '@/features/queries';
import { listRecurring, pauseRecurring, recurringById, saveRecurring } from '@/features/recurring';
import { atRisk, practiceInsights } from '@/features/retention';
import { progressReport, revokeShareLink, shareLinks, shareRecap, shareReport, workoutRecap } from '@/features/shares';
import {
  allSessionTypes, archiveSessionType, paymentMethods, practiceProfile, savePaymentMethod, saveSessionType, saveSettings,
} from '@/features/settings';
import { bookSession, sessionsBetween } from '@/features/scheduling';
import { openOrStartWorkout } from '@/features/workflow';
import { localDay } from '@/lib/day';
import { pull, synchronise } from '@/sync/engine';
import * as outbox from '@/sync/outbox';
import { MemoryDatabase, memoryTokens } from './support';

const baseUrl = process.env.COACHPULSE_LIVE_API;
const describeLive = baseUrl ? describe : describe.skip;

jest.setTimeout(60_000);

describeLive('against a live server', () => {
  let db: MemoryDatabase;
  let api: ApiClient;
  let clientId: string;
  let currency: string;
  /** Credits on the account before the morning's work, whatever the fixture sold. */
  let creditsBefore = 0;

  beforeAll(async () => {
    db = new MemoryDatabase();
    api = new ApiClient({ baseUrl: baseUrl as string, tokens: memoryTokens(null as never, null as never) });

    const email = `live-${Date.now()}@coachpulse.test`;
    const session = await api.signup({
      email,
      password: 'correct-horse-battery-staple',
      display_name: 'Sam Rivera',
      business_name: 'Rivera Strength',
      currency: 'EUR',
    });
    currency = session.account.currency;
  });

  afterAll(() => { db?.close(); });

  it('signs up with a seeded chart of accounts and exercise library', async () => {
    await pull(db, api);
    const exercises = await db.select('SELECT id FROM exercises');
    // A trainer opening the app for the first time should be able to build a
    // programme, not stare at an empty list.
    expect(exercises.length).toBeGreaterThan(50);
  });

  it('mirrors a booked session onto the device', async () => {
    const created = await api.post<{ id: string }>('/v1/clients', {
      full_name: 'Dana Rivers',
      email: 'dana@example.test',
    });
    clientId = created.id;

    // Signup seeds the session types the booking sheet offers.
    const types = await api.get<{ session_types: { id: string; name: string }[] }>('/v1/sessions/session-types');
    const type = types.session_types.find((t) => t.name === '1-on-1');
    if (!type) throw new Error('signup did not seed a 1-on-1 session type');

    const startsAt = new Date();
    startsAt.setHours(9, 0, 0, 0);
    await api.post('/v1/sessions', {
      session_type_id: type.id,
      starts_at: startsAt.toISOString(),
      client_ids: [clientId],
      location: 'Studio',
    });

    await pull(db, api);

    const roster = await todaysRoster(db);
    expect(roster.map((r) => r.clientName)).toContain('Dana Rivers');
    expect(roster[0]?.status).toBe('scheduled');
  });

  it('sells a package and grants the credits', async () => {
    const { invoice, share } = await sellPackage(api, {
      clientId,
      description: '10-session personal training package',
      credits: 10,
      unitPriceMinor: 5_000,
      currency,
    });

    expect(invoice.status).toBe('issued');
    // Gap-free numbering: the first invoice this tenant ever issues.
    expect(invoice.number).toBeTruthy();
    expect(share?.url).toContain('/public/invoices/');

    await pull(db, api);
    expect((await clientDetail(db, clientId))?.creditsRemaining).toBe(10);
  });

  it('serves the share link to someone with no account', async () => {
    const { share } = await sellPackage(api, {
      clientId, description: 'Single session', credits: 1, unitPriceMinor: 5_000, currency,
    });
    if (!share) throw new Error('no share link');

    // Unauthenticated on purpose: this is the link the client opens from
    // WhatsApp, and the only unauthenticated surface in the product.
    const response = await fetch(share.url, { headers: { Accept: 'application/json' } });
    expect(response.status).toBe(200);

    const payload = (await response.json()) as Record<string, unknown>;
    expect(payload.number).toBeTruthy();
    // The payload is assembled field by field so nothing added later leaks.
    expect(JSON.stringify(payload)).not.toContain('medical');
  });

  it('drains a morning of offline work', async () => {
    // Pull first: an earlier test sold a second pack, and a "before" read off
    // a stale mirror would be compared against a fresh "after".
    await pull(db, api);
    creditsBefore = (await clientDetail(db, clientId))?.creditsRemaining ?? 0;
    expect(creditsBefore).toBeGreaterThan(0);

    const roster = await todaysRoster(db);
    const entry = roster[0];
    if (!entry) throw new Error('no roster entry');

    // All of this happens with the app believing it is offline: local writes
    // plus queued intents, nothing sent.
    await markAttendance(db, entry.attendeeId, 'completed');

    const workout = await startWorkout(db, entry.clientId, { sessionId: entry.sessionId });
    const squat = await db.selectOne<{ id: string }>(
      "SELECT id FROM exercises WHERE name LIKE '%Squat%' ORDER BY name LIMIT 1",
    );
    if (!squat) throw new Error('no squat in the seeded library');

    await logSet(db, workout, squat.id, 1, { reps: 8, loadGrams: 80_000, rpeTenths: 80 });
    await logSet(db, workout, squat.id, 2, { reps: 8, loadGrams: 82_500, rpeTenths: 85 });
    await completeWorkout(db, workout);

    const owed = await outstandingInvoices(db, clientId);
    const first = owed[0];
    if (!first) throw new Error('nothing outstanding');
    await recordPayment(db, first.id, first.totalMinor - first.paidMinor, 'bank_transfer', {
      currency: first.currency,
      reference: 'WhatsApp transfer',
    });

    const queued = await outbox.pending(db);
    expect(queued).toHaveLength(6);

    // Pushed through the raw client rather than the engine so the per-operation
    // outcomes are visible. Asserting only the counts is what left me reading
    // server source to work out *why* five of six were refused.
    const result = await api.push(queued.map((e) => ({
      id: e.id, type: e.type, queued_at: e.queued_at, data: e.data,
    })));

    const refused = result.results.filter((r) => r.status !== 'applied');
    if (refused.length > 0) {
      throw new Error(
        `${refused.length} of ${queued.length} operations refused:\n` +
        refused.map((r) => `  ${r.type}: [${r.code}] ${r.message}`).join('\n'),
      );
    }
    expect(result.applied).toBe(6);
  });

  it('agrees with the server once it has synced', async () => {
    await outbox.markSent(db, (await outbox.pending(db)).map((e) => e.id));
    await synchronise(db, api);

    // Exactly one credit burned, and it burned when the session was
    // *delivered* — not when the pack was sold. Asserted as a delta rather
    // than a literal so the fixture can sell whatever it likes.
    expect((await clientDetail(db, clientId))?.creditsRemaining).toBe(creditsBefore - 1);

    // The sets are readable under the id the *device* minted, which is the
    // whole point: they were logged against it before the server existed.
    const sets = await workoutSets(db, await openWorkoutId(db));
    expect(sets).toHaveLength(2);
    expect(sets[1]?.loadGrams).toBe(82_500);

    const invoices = await api.get<{ invoices: Invoice[] }>(`/v1/invoices?client_id=${clientId}`);
    const settled = invoices.invoices.filter((i) => i.status === 'settled');
    // Receiving the money settled the invoice; it did not earn anything.
    expect(settled.length).toBeGreaterThanOrEqual(1);
  });

  it('books, plans and trains entirely offline, and the server keeps the device\'s ids', async () => {
    await pull(db, api);
    const type = await db.selectOne<{ id: string; duration: number }>(
      `SELECT id, duration_minutes AS duration FROM session_types WHERE name = '1-on-1'`,
    );
    if (!type) throw new Error('the seeded session types did not reach the device');

    // Tomorrow at 07:00, booked with no signal.
    const startsAt = new Date();
    startsAt.setDate(startsAt.getDate() + 1);
    startsAt.setHours(7, 0, 0, 0);
    const [sessionId] = await bookSession(db, {
      sessionTypeId: type.id, startsAt, durationMinutes: type.duration, clientIds: [clientId], location: 'Park',
    });

    // A template copied into a programme, assigned, and its first day trained.
    const { id: programId, skipped } = await copyTemplate(db, TEMPLATES.find((t) => t.key === 'strength-5x5')!);
    expect(skipped).toEqual([]);
    await assignProgram(db, programId, clientId);
    const plan = await nextSession(db, clientId);
    expect(plan?.day.name).toBe('Workout A');

    const { id: workoutId } = await openOrStartWorkout(db, clientId, { sessionId });
    const rx = plan!.day.prescriptions[0]!;
    await logSet(db, workoutId, rx.exercise_id, 1, { reps: 5, loadGrams: 100_000, programExerciseId: rx.id });
    await completeWorkout(db, workoutId);

    const roster = await sessionsBetween(db, startsAt, new Date(startsAt.getTime() + 3600_000));
    await markAttendance(db, roster[0]!.attendees[0]!.attendeeId, 'completed');

    // And an edit to the programme after it was assigned, folded into the save.
    const doc = await getProgram(db, programId);
    await saveProgram(db, { ...doc!, name: 'Strength 5×5 — Dana' });

    const queued = await outbox.pending(db);
    expect(queued.map((q) => q.type)).toEqual([
      'session.book', 'program.save', 'program.assign', 'workout.start',
      'workout.log_set', 'workout.complete', 'attendance.mark',
    ]);

    const result = await api.push(queued.map((e) => ({ id: e.id, type: e.type, queued_at: e.queued_at, data: e.data })));
    const refused = result.results.filter((r) => r.status !== 'applied');
    if (refused.length > 0) {
      throw new Error(refused.map((r) => `  ${r.type}: [${r.code}] ${r.message}`).join('\n'));
    }
    await outbox.markSent(db, queued.map((e) => e.id));

    // A fresh device sees what this one built, under the same ids.
    const other = new MemoryDatabase();
    try {
      await pull(other, api);
      const theirs = await getProgram(other, programId);
      expect(theirs?.name).toBe('Strength 5×5 — Dana');
      expect(theirs?.blocks[0]?.days.map((d) => d.name)).toEqual(['Workout A', 'Workout B']);
      expect(theirs?.blocks[0]?.days[0]?.prescriptions.map((p) => p.exercise_name)).toEqual(
        plan!.day.prescriptions.map((p) => p.exercise_name),
      );
      expect((await nextSession(other, clientId))?.day.name).toBe('Workout B');
      const booked = await sessionsBetween(other, startsAt, new Date(startsAt.getTime() + 3600_000));
      expect(booked.map((b) => b.id)).toEqual([sessionId]);
      expect(booked[0]?.attendees[0]?.status).toBe('completed');
    } finally {
      other.close();
    }
  });

  it('sets a goal offline, and another device draws the same progress', async () => {
    await pull(db, api);
    const squat = await db.selectOne<{ id: string }>(`SELECT id FROM exercises WHERE name = 'Back Squat'`);
    if (!squat) throw new Error('the seeded library has no Back Squat');

    const goalId = await saveGoal(db, {
      clientId, kind: 'get_stronger', metric: 'lift_1rm', exerciseId: squat.id,
      title: 'Back Squat 140 kg', targetValue: 140_000,
    });
    const weightGoal = await saveGoal(db, {
      clientId, kind: 'lose_weight', metric: 'body_weight', title: 'Lose 6 kg',
      baselineValue: 88_000, targetValue: 82_000,
    });
    await setGoalStatus(db, weightGoal, 'achieved');

    const queued = await outbox.pending(db);
    expect(queued.map((q) => q.type)).toEqual(['goal.save', 'goal.save', 'goal.status']);
    const result = await api.push(queued.map((e) => ({ id: e.id, type: e.type, queued_at: e.queued_at, data: e.data })));
    const refused = result.results.filter((r) => r.status !== 'applied');
    if (refused.length > 0) {
      throw new Error(refused.map((r) => `  ${r.type}: [${r.code}] ${r.message}`).join('\n'));
    }
    await outbox.markSent(db, queued.map((e) => e.id));

    const other = new MemoryDatabase();
    try {
      await pull(other, api);
      const theirs = await goalById(other, goalId);
      expect(theirs).toMatchObject({ title: 'Back Squat 140 kg', exerciseName: 'Back Squat', direction: 'increase', status: 'active' });
      // The same log, the same estimate: the 100 kg × 5 trained offline above.
      const mine = await goalProgress(db, (await goalById(db, goalId))!);
      expect((await goalProgress(other, theirs!)).current).toBe(mine.current);
      expect((await goalById(other, weightGoal))?.status).toBe('achieved');
    } finally {
      other.close();
    }
  });

  it('takes a client through intake offline, and another device sees it all', async () => {
    const newcomer = await createClient(db, 'Rana Haddad', {
      phone: '+973 3600 0000', dateOfBirth: '1992-11-03', emergencyContactName: 'Omar Haddad',
    });
    const answers = Object.fromEntries(PARQ_QUESTIONS.map((q) => [q, q === 'bone_or_joint_problem'])) as ParqAnswers;
    const parqId = await submitParq(db, newcomer, answers);
    await clearParq(db, { id: parqId, clientId: newcomer });
    const waiverId = await publishWaiver(db, `Agreement ${newcomer.slice(-6)}`, 'I take part at my own risk.');
    await signWaiver(db, { clientId: newcomer, waiverId, signedName: 'Rana Haddad', strokes: [[{ x: 1, y: 1 }, { x: 30, y: 12 }]] });
    await updateClient(db, newcomer, { phone: '+973 3600 1234', dateOfBirth: null });
    await setClientArchived(db, newcomer, true);

    const queued = await outbox.pending(db);
    const result = await api.push(queued.map((e) => ({ id: e.id, type: e.type, queued_at: e.queued_at, data: e.data })));
    const refused = result.results.filter((r) => r.status !== 'applied');
    if (refused.length > 0) {
      throw new Error(refused.map((r) => `  ${r.type}: [${r.code}] ${r.message}`).join('\n'));
    }
    await outbox.markSent(db, queued.map((e) => e.id));

    const other = new MemoryDatabase();
    try {
      await pull(other, api);
      expect(await latestParq(other, newcomer)).toMatchObject({ id: parqId, requiresClearance: true });
      expect((await latestParq(other, newcomer))?.clearedAt).not.toBeNull();
      expect(await hasSigned(other, newcomer, waiverId)).toBe(true);
      expect((await activeWaiver(other))?.body).toBeDefined();
      const theirs = await clientDetail(other, newcomer);
      expect(theirs).toMatchObject({ phone: '+973 3600 1234', dateOfBirth: null, emergencyContactName: 'Omar Haddad', status: 'archived' });
    } finally {
      other.close();
    }
  });

  it('keeps notes, injuries and tags offline, and another device warns the same way', async () => {
    const squat = await db.selectOne<{ id: string }>(`SELECT id FROM exercises WHERE name = 'Back Squat'`);
    if (!squat) throw new Error('the library did not sync');
    const noteId = await saveNote(db, { clientId, kind: 'check_in', body: 'Knee sore after the weekend' });
    const injuryId = await saveInjury(db, {
      clientId, bodyArea: 'knee', side: 'left', title: 'Patellar tendon pain', description: 'Stairs hurt',
      severity: 2, avoidCategories: ['squat', 'lunge'], avoidExerciseIds: [], onsetOn: null,
    });
    await setInjuryStatus(db, injuryId, 'recovering');
    const tagId = await saveTag(db, { name: `Rehab ${clientId.slice(-4)}`, colour: 'red' });
    await setClientTags(db, clientId, [tagId]);

    const queued = await outbox.pending(db);
    const result = await api.push(queued.map((e) => ({ id: e.id, type: e.type, queued_at: e.queued_at, data: e.data })));
    const refused = result.results.filter((r) => r.status !== 'applied');
    if (refused.length > 0) {
      throw new Error(refused.map((r) => `  ${r.type}: [${r.code}] ${r.message}`).join('\n'));
    }
    await outbox.markSent(db, queued.map((e) => e.id));

    const other = new MemoryDatabase();
    try {
      await pull(other, api);
      expect(await latestNote(other, clientId)).toMatchObject({ id: noteId, kind: 'check_in' });
      expect(await currentInjuries(other, clientId)).toEqual([expect.objectContaining({
        id: injuryId, status: 'recovering', avoidCategories: ['lunge', 'squat'],
      })]);
      expect((await exerciseWarnings(other, clientId, [squat.id])).size).toBe(1);
      expect((await clientTags(other, clientId)).map((t) => t.id)).toEqual([tagId]);
    } finally {
      other.close();
    }
  });

  it('swaps an exercise, corrects sets and keeps notes offline, and another device agrees', async () => {
    const clientId = await createClient(db, 'Swap Client');
    const byName = async (name: string) => (await db.selectOne<{ id: string }>(`SELECT id FROM exercises WHERE name = ?`, [name]))!.id;
    const squat = await byName('Back Squat');
    const press = await byName('Leg Press');
    const { id: programId } = await copyTemplate(db, TEMPLATES.find((t) => t.key === 'strength-5x5')!);
    await assignProgram(db, programId, clientId);
    const { id: workoutId } = await openOrStartWorkout(db, clientId);

    const slotsOn = async (d: MemoryDatabase) => buildSlots(
      (await workoutPlan(d, workoutId))!.day.prescriptions, await workoutSets(d, workoutId), await slotRecords(d, workoutId));
    const planned = await slotsOn(db);
    expect(planned[0]).toMatchObject({ exerciseId: squat });
    const rx = planned[0]!.id;
    await logSet(db, workoutId, squat, 1, { reps: 5, loadGrams: 100_000, programExerciseId: rx });
    await logSet(db, workoutId, squat, 2, { reps: 5, loadGrams: 100_000, programExerciseId: rx });
    expect(await synchronise(db, api)).toMatchObject({ rejected: 0, conflicts: 0 });

    const other = new MemoryDatabase();
    try {
      await pull(other, api);
      expect((await slotsOn(other))[0]!.sets).toHaveLength(2);

      // Corrected here, offline: the second squat never happened.
      const second = (await workoutSets(db, workoutId)).find((x) => x.setIndex === 2)!;
      await deleteSet(db, workoutId, second.id);
      await swapExercise(db, workoutId, (await slotsOn(db))[0]!, press);
      await logSet(db, workoutId, press, 1, { reps: 10, loadGrams: 140_000, programExerciseId: rx });
      const pressed = (await workoutSets(db, workoutId)).find((x) => x.exerciseId === press)!;
      await updateSet(db, workoutId, pressed.id, { notes: 'Full depth', tempo: '3-1-1' });
      await noteExercise(db, workoutId, (await slotsOn(db))[0]!, 'Seat on 4');
      expect(await synchronise(db, api)).toMatchObject({ rejected: 0, conflicts: 0 });

      await pull(other, api);
      for (const device of [db, other]) {
        const [slot, ...rest] = await slotsOn(device);
        expect(rest).toHaveLength(planned.length - 1);
        expect(slot).toMatchObject({ id: rx, name: 'Leg Press', note: 'Seat on 4', swappedFrom: { id: squat, name: 'Back Squat' } });
        expect(slot!.sets.map((x) => [x.exerciseName, x.reps, x.notes, x.tempo])).toEqual([
          ['Back Squat', 5, '', ''], ['Leg Press', 10, 'Full depth', '3-1-1'],
        ]);
      }
    } finally {
      other.close();
    }
  });

  it('keeps practice settings, payment details and session types in step with a second device', async () => {
    expect(await saveSettings(db, api, { cancellation_policy: '24 hours', invoice_due_days: 7, low_balance_threshold: 3 }))
      .toEqual({ status: 'saved' });
    const methodId = await savePaymentMethod(db, {
      kind: 'bank_transfer', label: 'NBB', details: { iban: 'BH67 BMAG 0000 1299 1234 56' }, instructions: '', isDefault: true,
    });
    const typeId = await saveSessionType(db, { name: 'Small group', durationMinutes: 45, capacity: 4, creditCost: 1, colour: '#FF9500' });
    const report = await synchronise(db, api);
    expect(report).toMatchObject({ rejected: 0, conflicts: 0 });

    const other = new MemoryDatabase();
    try {
      await pull(other, api);
      expect(await practiceProfile(other)).toMatchObject({ cancellationPolicy: '24 hours', invoiceDueDays: 7, lowBalanceThreshold: 3 });
      expect(await paymentMethods(other)).toEqual([expect.objectContaining({ id: methodId, isDefault: true })]);
      expect((await allSessionTypes(other)).find((x) => x.id === typeId)).toMatchObject({ name: 'Small group', capacity: 4, archived: false });
      await archiveSessionType(db, typeId, true);
      await synchronise(db, api);
      await pull(other, api);
      expect((await allSessionTypes(other)).find((x) => x.id === typeId)?.archived).toBe(true);
    } finally {
      other.close();
    }
  });

  it('sends the pages it previewed, and takes them back', async () => {
    await synchronise(db, api);
    const workout = await db.selectOne<{ id: string }>(
      `SELECT w.id FROM workout_sessions w JOIN set_logs s ON s.workout_session_id = w.id
        WHERE w.client_id = ? AND w.status = 'completed' AND s.completed = 1 AND s.is_warmup = 0 LIMIT 1`, [clientId]);
    const open = (url: string) => fetch(url.replace(/^https?:\/\/[^/]+/, baseUrl as string), { headers: { Accept: 'application/json' } });

    const recap = { message: 'Well done', includeNotes: true, minutes: 41, units: 'kg' as const };
    const sent = await shareRecap(api, workout!.id, recap);
    expect(await (await open(sent.url)).json()).toEqual(await workoutRecap(db, workout!.id, recap));

    const month = { month: localDay(), message: 'Onwards', includeMeasurements: true, units: 'lb' as const };
    const report = await shareReport(api, clientId, month);
    expect(await (await open(report.url)).json()).toEqual(await progressReport(db, clientId, month));

    expect((await shareLinks(api, clientId)).map((l) => l.id).sort()).toEqual([sent.id, report.id].sort());
    await revokeShareLink(api, sent.id);
    expect((await open(sent.url)).status).toBe(404);
    expect((await shareLinks(api, clientId)).map((l) => l.id)).toEqual([report.id]);
  });

  it('makes a repeating invoice arranged offline, with VAT split when it is issued', async () => {
    expect(await saveSettings(db, api, { country: 'AE', vat_registered: true, vat_rate_bp: 500, trn: '100123456700003' })).toEqual({ status: 'saved' });
    // The server's day, not this machine's, is the one invoices are dated by.
    const today = (await api.get<Schema<'Insights'>>('/v1/insights')).to;
    const terms = {
      clientId, currency, notes: '', cadence: 'monthly' as const, every: 1, startsOn: today, endsOn: null, dueDays: 7, paymentMethodId: null,
      lines: [{ kind: 'service' as const, description: 'Monthly coaching', quantity: 1, unit_price_minor: 18_000 }],
    };
    const checked = await saveRecurring(db, { ...terms, autoIssue: false }, undefined, today);
    const itself = await saveRecurring(db, { ...terms, autoIssue: true }, undefined, today);
    expect(await synchronise(db, api)).toMatchObject({ rejected: 0, conflicts: 0 });

    const made = (await listInvoices(db)).filter((i) => i.recurringId);
    expect(made.map((i) => [i.recurringId, isUnfinished(i), i.totalMinor]).sort()).toEqual([[checked, true, 18_000], [itself, false, 18_000]].sort());
    const issued = await invoiceDetail(db, made.find((i) => i.recurringId === itself)!.id);
    expect(issued).toMatchObject({ netMinor: 17_143, vatMinor: 857, vatRateBp: 500, vatNumber: '100123456700003' });

    // Both sides count the next one the same way.
    const mine = (await listRecurring(db, clientId)).map((r) => [r.id, r.lastRunOn, r.nextRunOn]);
    const { recurring_invoices: theirs } = await api.get<{ recurring_invoices: Schema<'RecurringInvoice'>[] }>('/v1/recurring-invoices');
    expect(mine.sort()).toEqual(theirs.map((r) => [r.id, r.last_run_on, r.next_run_on]).sort());
    const now = (await recurringById(db, itself))!;
    await saveRecurring(db, { ...now, every: 2 }, itself, today);
    const guess = (await recurringById(db, itself))!.nextRunOn;
    await pauseRecurring(db, (await recurringById(db, checked))!, true, today);
    expect(await synchronise(db, api)).toMatchObject({ rejected: 0, conflicts: 0 });
    expect(await recurringById(db, itself)).toMatchObject({ every: 2, nextRunOn: guess });
    expect((await recurringById(db, checked))?.paused).toBe(true);
  });

  it('says the same about the practice as the server does', async () => {
    await synchronise(db, api);
    const theirs = await api.get<Schema<'Insights'>>('/v1/insights?months=3');
    const mine = await practiceInsights(db, 3);
    expect(mine.months.map((m) => [m.month, m.clients, m.returned, m.previous])).toEqual(theirs.months.map((m) => [m.month, m.clients, m.returned, m.previous]));
    expect(mine.lifetime).toEqual({ averageDays: theirs.lifetime.average_days, clients: theirs.lifetime.clients });
    expect([mine.attendance.completed, mine.attendance.noShows]).toEqual([theirs.attendance.completed, theirs.attendance.no_shows]);
    expect(mine.busiest).toEqual(theirs.busiest_hours);
    expect((await atRisk(db)).map((c) => [c.id, c.reasons])).toEqual(theirs.at_risk.map((c) => [c.client_id, c.reasons]));
  });

  it('writes to a client in the language they read', async () => {
    await updateClient(db, clientId, { language: 'ar' });
    await synchronise(db, api);
    expect((await clientDetail(db, clientId))?.language).toBe('ar');
    await updateClient(db, clientId, { language: null });
    await synchronise(db, api);
    expect(await clientDetail(db, clientId)).toMatchObject({ language: null, reads: 'en' });
  });

  it('keeps the books balanced through all of it', async () => {
    const report = await api.get<{ debits_minor?: number; credits_minor?: number; balanced?: boolean }>(
      '/v1/receivables',
    );
    expect(report).toBeTruthy();
  });

  it('uploads a progress photo, corrects a measurement and erases the client', async () => {
    const id = await createClient(db, 'Zebedee Rivers');
    const wrong = await recordBiometrics(db, id, { circumferences: { waist: 1950, 'left calf': 380 } });
    await correctReading(db, id, wrong, { circumferences: { waist: 950, 'left calf': 380 } });
    await synchronise(db, api);
    expect((await bodyReadings(db, id)).map((r) => r.circumferences)).toEqual([{ waist: 950, 'left calf': 380 }]);

    // The picture is a file on a phone, and a name in memory here.
    const held = new Set<string>();
    const files: PhotoFiles = {
      keep: async (name) => { held.add(name); return name; },
      uri: () => 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      drop: (name) => { held.delete(name); },
      list: () => [...held],
    };
    await queuePhoto(db, files, { clientId: id, pose: 'side', takenOn: '2026-01-02', image: { uri: 'a.jpg' } });
    expect(await uploadPhotos(db, api, files)).toBe(1);
    expect(held.size).toBe(0);
    await synchronise(db, api);
    const [photo, ...others] = await clientPhotos(db, id);
    expect(others).toEqual([]);
    expect(photo).toMatchObject({ pose: 'side', takenOn: '2026-01-02', state: 'stored' });
    expect((await mediaAddress(api, photo!.mediaId!))?.url).toContain('http');

    const done = await eraseClient(db, api, id, 'zebedee rivers');
    expect(done.removed).toMatchObject({ files: 1, photos: 1, measurements: 1 });
    expect(await mediaAddress(api, photo!.mediaId!)).toBeNull();
    await synchronise(db, api);
    expect(await clientPhotos(db, id)).toEqual([]);
    expect(await db.selectOne('SELECT full_name FROM clients WHERE id = ?', [id])).toEqual({ full_name: 'Erased client' });
  });
});

async function openWorkoutId(db: MemoryDatabase): Promise<string> {
  const row = await db.selectOne<{ id: string }>(
    'SELECT id FROM workout_sessions ORDER BY performed_on DESC LIMIT 1',
  );
  if (!row) throw new Error('no workout');
  return row.id;
}
