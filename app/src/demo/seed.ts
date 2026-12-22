/**
 * A practice with some history in it, seeded straight into the local database.
 *
 * Demo mode exists because the app is offline-first all the way down: every
 * screen reads local SQLite, and the server's only job is to keep that mirror
 * honest. So a build with no server is not a mock of the app — it *is* the
 * app, with the sync engine idle. The queries, the outbox, the programme
 * builder and the floor logger are the real ones.
 *
 * What it cannot show is anything the server decides: credits are not really
 * burned, revenue is not really recognised, and an invoice is not really
 * settled. Those live in the ledger, behind an API.
 *
 * The history is shaped to make each screen worth looking at: a busy week on
 * the calendar, six weeks of lifts that trend upward, body weight coming down,
 * six months of payments, someone running out of sessions, someone gone quiet,
 * and goals in every state: on track, behind with a deadline close, reached
 * and waiting to be celebrated, achieved last month. Intake is mostly done,
 * with gaps for the profile to flag, and one client archived. The business
 * side has a price list, half a year of expenses with one entered twice and
 * voided, an invoice issued by mistake, and two invoices that repeat.
 */

import type { Database } from '@/db/types';
import { newId } from '@/lib/id';
import { localDay, parseDay } from '@/lib/day';
import type { Account } from '@/api/types';
import { EXERCISE_LIBRARY, TEMPLATES } from '@/features/library';
import { PARQ_QUESTIONS } from '@/features/intake';
import { alternatives } from '@/features/logger';
import { nextSession } from '@/features/programs';
import { nextFrom, type Cadence, type RecurringLine } from '@/features/recurring';

export const DEMO_ACCOUNT: Account = {
  user_id: 'demo-user',
  tenant_id: 'demo-tenant',
  email: 'sam@riverastrength.example',
  display_name: 'Sam Rivera',
  role: 'trainer',
  currency: 'EUR',
};

/**
 * How the sample practice is paid and what it says about cancelling. Only
 * where nothing has been said yet, so what the person changed stays changed.
 */
async function seedPractice(db: Database): Promise<void> {
  await db.execute(
    `UPDATE settings SET invoice_due_days = 14, invoice_note = ?, cancellation_policy = ?
      WHERE cancellation_policy IS NULL`,
    [
      'Please use your name as the transfer reference.',
      'Please give at least 24 hours\u2019 notice to cancel or move a session. Later cancellations and missed sessions use one session from your package.',
    ],
  );
  // The bank's own published example IBAN: it passes its check digits and
  // belongs to nobody.
  await db.execute(
    `INSERT INTO payment_methods (id, kind, label, details, instructions, is_default, sort_order, updated_at)
     SELECT ?, 'bank_transfer', 'Bank transfer', ?, '', 1, 0, ?
      WHERE NOT EXISTS (SELECT 1 FROM payment_methods)`,
    [
      newId(),
      JSON.stringify({ account_holder: DEMO_ACCOUNT.display_name, bank_name: 'AIB', iban: 'IE29AIBK93115212345678' }),
      new Date().toISOString(),
    ],
  );
}

interface Person {
  name: string;
  phone: string;
  /** Hour of their regular slot, and the weekdays they come in (1 = Monday). */
  hour: number;
  days: number[];
  packSize: number;
  creditsLeft: number;
  /** Whether the current pack is still unpaid. */
  owes: boolean;
  /** Days since they last trained; large for someone who has gone quiet. */
  lastSeen: number;
  /** Starting squat, in kg, for the lift history. */
  squat: number;
  bench: number;
  weight: number;
  template?: string;
  notes: string;
}

const PEOPLE: Person[] = [
  { name: 'Dana Rivers', phone: '+353871234501', hour: 7, days: [1, 3, 5], packSize: 20, creditsLeft: 12, owes: false, lastSeen: 2, squat: 80, bench: 55, weight: 72, template: 'strength-5x5', notes: 'Loves heavy days. Competing in a novice meet in the spring.' },
  { name: 'Morgan Hale', phone: '+353871234502', hour: 9, days: [2, 4], packSize: 10, creditsLeft: 2, owes: true, lastSeen: 3, squat: 60, bench: 40, weight: 88, template: 'foundations', notes: 'Getting married soon. Left knee — no deep lunges.' },
  { name: 'Priya Raman', phone: '+353871234503', hour: 17, days: [1, 4], packSize: 10, creditsLeft: 0, owes: true, lastSeen: 4, squat: 50, bench: 32, weight: 61, template: 'glutes', notes: 'Runner. Building strength for a marathon block.' },
  { name: 'Leo Martins', phone: '+353871234504', hour: 12, days: [2, 5], packSize: 10, creditsLeft: 6, owes: false, lastSeen: 1, squat: 110, bench: 85, weight: 84, template: 'upper-lower', notes: 'Experienced lifter. Wants size — eat more!' },
  { name: 'Aisha Kone', phone: '+353871234505', hour: 18, days: [3], packSize: 5, creditsLeft: 4, owes: false, lastSeen: 6, squat: 40, bench: 25, weight: 66, notes: 'New this month. Nervous about the gym — keep it fun.' },
  { name: "Tom O'Brien", phone: '+353871234506', hour: 8, days: [], packSize: 10, creditsLeft: 3, owes: false, lastSeen: 23, squat: 90, bench: 70, weight: 95, notes: 'Travels for work. Has gone quiet — check in.' },
  { name: 'Sofia Lindqvist', phone: '+353871234507', hour: 10, days: [1, 3], packSize: 20, creditsLeft: 15, owes: false, lastSeen: 5, squat: 55, bench: 35, weight: 58, template: 'mobility', notes: 'Desk job, tight hips. Wants to run pain-free again.' },
  { name: 'Jamal Wright', phone: '+353871234508', hour: 16, days: [5], packSize: 10, creditsLeft: 1, owes: false, lastSeen: 7, squat: 100, bench: 75, weight: 79, template: 'power', notes: 'Plays rugby. In-season — keep volume moderate.' },
];

const SESSION_TYPES = [
  { name: '1-on-1', minutes: 60, capacity: 1, colour: '#007AFF' },
  { name: 'Duo', minutes: 60, capacity: 2, colour: '#AF52DE' },
  { name: 'Assessment', minutes: 45, capacity: 1, colour: '#34C759' },
];

const iso = (d: Date) => d.toISOString();
const ymd = (d: Date) => localDay(d);

/**
 * Fills an empty database.
 *
 * Returns immediately if anything is already there, so a reload keeps whatever
 * the person did last time rather than wiping it.
 */
export async function seedDemo(db: Database): Promise<void> {
  // The practice's own row, set up two months ago: the set-up wizard (opened
  // from Settings) starts from it, and the calendar draws its hours. Outside
  // the early return so a browser seeded before it existed gains it too.
  await db.execute(
    `INSERT OR IGNORE INTO settings (id, business_name, currency, timezone, country, language, week_start,
       working_hours, buffer_minutes, low_balance_threshold, plan, plan_status, vat_registered,
       vat_rate_bp, prices_include_vat, onboarded_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'en', 1, ?, 15, 2, 'pro', 'active', 0, 0, 1, ?, ?)`,
    [
      DEMO_ACCOUNT.tenant_id, 'Rivera Strength', DEMO_ACCOUNT.currency, 'Europe/Dublin', 'IE',
      JSON.stringify(Object.fromEntries(['1', '2', '3', '4', '5'].map((d) => [d, [['06:30', '20:00']]]))),
      new Date(Date.now() - 60 * 86_400_000).toISOString(), new Date().toISOString(),
    ],
  );

  await seedPractice(db);

  const existing = await db.selectOne<{ n: number }>('SELECT count(*) AS n FROM clients');
  if ((existing?.n ?? 0) > 0) {
    // A browser seeded before goals or intake existed gains them too.
    await seedGoals(db);
    await seedIntake(db);
    await seedCoaching(db);
    await seedLogger(db);
    await seedBusiness(db);
    return;
  }

  const now = new Date();
  const at = (offsetDays: number, hour = 9, minute = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offsetDays);
    d.setHours(hour, minute, 0, 0);
    return d;
  };

  await db.transaction(async () => {
    const exercise = new Map<string, string>();
    for (const [name, category, muscle, equipment] of EXERCISE_LIBRARY) {
      const id = newId();
      exercise.set(name, id);
      await db.execute(
        `INSERT INTO exercises (id, name, category, primary_muscle, equipment, is_custom) VALUES (?, ?, ?, ?, ?, 0)`,
        [id, name, category, muscle, equipment],
      );
    }

    const typeIds: string[] = [];
    for (const t of SESSION_TYPES) {
      const id = newId();
      typeIds.push(id);
      await db.execute(
        `INSERT INTO session_types (id, name, duration_minutes, capacity, credit_cost, colour) VALUES (?, ?, ?, ?, 1, ?)`,
        [id, t.name, t.minutes, t.capacity, t.colour],
      );
    }

    // Programmes, copied from the gallery the way a trainer would.
    const programIds = new Map<string, { id: string; dayIds: string[] }>();
    for (const key of new Set(PEOPLE.map((p) => p.template).filter(Boolean) as string[])) {
      const t = TEMPLATES.find((x) => x.key === key)!;
      const pid = newId();
      const dayIds: string[] = [];
      const structure = {
        blocks: [{
          id: newId(), name: `${t.weeks}-Week Block`, weeks: t.weeks, sort_order: 0, notes: '',
          days: t.days.map((d, di) => {
            const dayId = newId();
            dayIds.push(dayId);
            return {
              id: dayId, name: d.name, sort_order: di, notes: '',
              prescriptions: d.exercises.filter((e) => exercise.has(e.name)).map((e, pi) => ({
                id: newId(), exercise_id: exercise.get(e.name)!, sort_order: pi, target_sets: e.sets,
                target_reps_min: e.reps[0], target_reps_max: e.reps[1], target_load_grams: null,
                target_rpe_tenths: e.rpe ? e.rpe * 10 : null, target_rir: null, rest_seconds: e.rest ?? null,
                tempo: '', superset_group: e.superset ?? '', notes: e.notes ?? '',
              })),
            };
          }),
        }],
      };
      await db.execute(
        `INSERT INTO programs (id, name, description, is_template, structure, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?, ?)`,
        [pid, t.name, t.summary, JSON.stringify(structure), iso(at(-60)), iso(at(-40))],
      );
      programIds.set(key, { id: pid, dayIds });
    }

    let invoiceNumber = 1;

    for (const [index, person] of PEOPLE.entries()) {
      const clientId = newId();
      const joined = at(-150 + index * 12);
      await db.execute(
        `INSERT INTO clients (id, full_name, email, phone, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        [clientId, person.name, `${person.name.split(' ')[0]!.toLowerCase()}@example.com`, person.phone, person.notes, iso(joined), iso(joined)],
      );

      // Intake: most have done it, a couple have gaps for the profile to flag.
      if (index !== 4) {
        await db.execute(
          `INSERT INTO parq_responses (id, client_id, answers, requires_clearance, cleared_at, completed_at)
           VALUES (?, ?, '{}', ?, NULL, ?)`,
          [newId(), clientId, index === 1 ? 1 : 0, iso(joined)],
        );
      }
      if (index !== 4 && index !== 5) {
        await db.execute(
          `INSERT INTO waiver_signatures (id, waiver_id, client_id, signed_name, signed_at) VALUES (?, NULL, ?, ?, ?)`,
          [newId(), clientId, person.name, iso(joined)],
        );
      }

      // Payment history: one earlier pack, paid, then the current one.
      const price = person.packSize >= 20 ? 4500 : person.packSize >= 10 ? 5000 : 5500;
      const packs = [
        { size: person.packSize, left: 0, bought: at(-120 + index * 7), paid: true },
        { size: person.packSize, left: person.creditsLeft, bought: at(-35 + index * 3), paid: !person.owes },
      ];
      for (const [pi, pack] of packs.entries()) {
        if (index >= 4 && pi === 0) continue; // the newer clients have only bought once
        const invoiceId = newId();
        await db.execute(
          `INSERT INTO packages (id, client_id, invoice_id, name, credits_total, credits_remaining, unit_price_minor,
             currency, purchased_on, expires_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'EUR', ?, ?, ?)`,
          [newId(), clientId, invoiceId, `${pack.size}-session personal training package`, pack.size, pack.left, price,
            ymd(pack.bought), ymd(new Date(pack.bought.getTime() + 180 * 86_400_000)), pack.left > 0 ? 'active' : 'exhausted'],
        );
        await db.execute(
          `INSERT INTO invoices (id, client_id, number, status, currency, total_minor, issue_date, due_date, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'EUR', ?, ?, ?, '', ?, ?)`,
          [invoiceId, clientId, `INV-2026-${String(invoiceNumber++).padStart(4, '0')}`, pack.paid ? 'settled' : 'issued',
            pack.size * price, ymd(pack.bought), ymd(new Date(pack.bought.getTime() + (person.name === 'Priya Raman' ? 14 : 45) * 86_400_000)),
            iso(pack.bought), iso(pack.bought)],
        );
        if (pack.paid) {
          await db.execute(
            `INSERT INTO payments (id, invoice_id, client_id, amount_minor, currency, instrument, received_on, reference, notes, created_at)
             VALUES (?, ?, ?, ?, 'EUR', ?, ?, ?, '', ?)`,
            [newId(), invoiceId, clientId, pack.size * price, index % 3 === 0 ? 'cash' : 'bank_transfer',
              ymd(new Date(pack.bought.getTime() + 3 * 86_400_000)), index % 3 === 0 ? 'Envelope' : 'SEPA transfer', iso(pack.bought)],
          );
        } else {
          // A transfer recorded against this invoice by mistake, then
          // reversed: the invoice is still owed in full, and the books keep
          // both entries rather than neither.
          const mistakeId = newId();
          const reversalId = newId();
          const recorded = new Date(pack.bought.getTime() + 2 * 86_400_000);
          const corrected = new Date(pack.bought.getTime() + 4 * 86_400_000);
          await db.execute(
            `INSERT INTO payments (id, invoice_id, client_id, amount_minor, currency, instrument, received_on, reference, notes, reversed_by, reverses_id, created_at)
             VALUES (?, ?, ?, ?, 'EUR', 'bank_transfer', ?, 'SEPA transfer', '', ?, NULL, ?),
                    (?, ?, ?, ?, 'EUR', 'bank_transfer', ?, '', 'Recorded on the wrong invoice', NULL, ?, ?)`,
            [mistakeId, invoiceId, clientId, pack.size * price, ymd(recorded), reversalId, iso(recorded),
              reversalId, invoiceId, clientId, pack.size * price, ymd(corrected), mistakeId, iso(corrected)],
          );
        }
      }

      // The regular slot: last week (marked) and this week and next (booked).
      for (let offset = -7; offset <= 13; offset++) {
        const d = at(offset, person.hour);
        const iso8601 = (d.getDay() + 6) % 7 + 1;
        if (!person.days.includes(iso8601)) continue;
        const sessionId = newId();
        const past = d.getTime() + 3600_000 < now.getTime();
        await db.execute(
          `INSERT INTO sessions (id, session_type_id, starts_at, ends_at, status, location, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'scheduled', 'Studio', '', ?, ?)`,
          [sessionId, typeIds[0], iso(d), iso(new Date(d.getTime() + 3600_000)), iso(now), iso(now)],
        );
        const status = !past ? 'scheduled' : offset === -3 && index === 2 ? 'no_show' : offset === 0 ? 'scheduled' : 'completed';
        await db.execute(
          `INSERT INTO session_attendees (id, session_id, client_id, status, credits_charged, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, '', ?, ?)`,
          [newId(), sessionId, clientId, status, status === 'completed' ? 1 : 0, iso(now), iso(now)],
        );
      }

      // Six weeks of training that trends upward, ending `lastSeen` days ago.
      const plan = person.template ? programIds.get(person.template) : undefined;
      let assignmentId: string | null = null;
      if (plan) {
        assignmentId = newId();
        await db.execute(
          `INSERT INTO program_assignments (id, program_id, client_id, starts_on, status, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'active', '', ?, ?)`,
          [assignmentId, plan.id, clientId, ymd(at(-person.lastSeen - 35)), iso(now), iso(now)],
        );
      }
      const sessions = 12;
      for (let k = 0; k < sessions; k++) {
        const day = at(-person.lastSeen - (sessions - 1 - k) * 3);
        const workoutId = newId();
        await db.execute(
          `INSERT INTO workout_sessions (id, client_id, assignment_id, day_id, week_number, performed_on, status, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'completed', '', ?, ?)`,
          [workoutId, clientId, assignmentId, plan ? plan.dayIds[k % plan.dayIds.length] : null, Math.floor(k / 3) + 1, ymd(day), iso(day), iso(day)],
        );
        const progress = 1 + k * 0.012;
        const lifts: [string, number, number][] = [
          ['Back Squat', person.squat, k % 4 === 3 ? 6 : 5],
          ['Bench Press', person.bench, 8],
          ['Romanian Deadlift', person.squat * 0.8, 8],
        ];
        for (const [name, base, reps] of lifts) {
          const load = Math.round((base * progress) / 2.5) * 2.5 * 1000;
          await db.execute(
            `INSERT INTO set_logs (id, workout_session_id, exercise_id, set_index, reps, load_grams, rpe_tenths, is_warmup, completed, notes)
             VALUES (?, ?, ?, 1, 8, ?, NULL, 1, 1, '')`,
            [newId(), workoutId, exercise.get(name), Math.round(load * 0.5 / 2500) * 2500],
          );
          for (let set = 2; set <= 4; set++) {
            await db.execute(
              `INSERT INTO set_logs (id, workout_session_id, exercise_id, set_index, reps, load_grams, rpe_tenths, is_warmup, completed, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, '')`,
              [newId(), workoutId, exercise.get(name), set, reps, load, 70 + set * 5],
            );
          }
        }
      }

      // Photos from the start, the middle and lately. Rows only: the demo has
      // no real person to show, and draws a figure in their place (ui/photo.tsx).
      if (index < 3) {
        for (const back of [84, 42, 0]) {
          for (const pose of ['front', 'side', 'back']) {
            await db.execute(
              `INSERT INTO progress_photos (id, client_id, media_id, pose, taken_on, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [newId(), clientId, newId(), pose, ymd(at(-person.lastSeen - back)), iso(now), iso(now)],
            );
          }
        }
      }

      // Body weight and the tape, every couple of weeks, drifting toward their goal.
      for (let m = 0; m < 7; m++) {
        const drift = person.name === 'Leo Martins' ? 0.35 : -0.5;
        await db.execute(
          `INSERT INTO biometric_entries (id, client_id, measured_on, weight_grams, body_fat_bp, circumferences, notes)
           VALUES (?, ?, ?, ?, ?, ?, '')`,
          [newId(), clientId, ymd(at(-person.lastSeen - (6 - m) * 14)),
            Math.round((person.weight + drift * m + (m % 2 ? 0.3 : -0.2)) * 1000),
            Math.round((22 - m * 0.4 - index * 0.8) * 100),
            // The tape comes out every four weeks. Dana's calf is her own addition.
            JSON.stringify(m % 2 ? {} : {
              waist: Math.round(person.weight * 7.2 + 290 + (drift > 0 ? 2 : -6) * m),
              hips: Math.round(person.weight * 5 + 620 + (drift > 0 ? 2 : -4) * m),
              arm: Math.round(person.weight * 1.6 + 200 + m * 1.5),
              ...(index === 0 ? { 'left calf': 372 + m } : {}),
            })],
        );
      }
    }

    // A duo session later this week, so the calendar shows a shared slot.
    const duo = newId();
    const duoAt = at(2, 19);
    await db.execute(
      `INSERT INTO sessions (id, session_type_id, starts_at, ends_at, status, location, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'scheduled', 'Park', '', ?, ?)`,
      [duo, typeIds[1], iso(duoAt), iso(new Date(duoAt.getTime() + 3600_000)), iso(now), iso(now)],
    );
    const pair = await db.select<{ id: string }>(`SELECT id FROM clients WHERE full_name IN ('Aisha Kone', 'Sofia Lindqvist')`);
    for (const p of pair) {
      await db.execute(
        `INSERT INTO session_attendees (id, session_id, client_id, status, credits_charged, notes, created_at, updated_at)
         VALUES (?, ?, ?, 'scheduled', 0, '', ?, ?)`,
        [newId(), duo, p.id, iso(now), iso(now)],
      );
    }
  });

  await seedGoals(db);
  await seedIntake(db);
  await seedCoaching(db);
  await seedLogger(db);
  await seedBusiness(db);
}

/** The practice's liability waiver, as a trainer in Ireland might word it. */
const DEMO_WAIVER = {
  title: 'Training Agreement and Waiver',
  body: [
    'I am taking part in personal training with Rivera Strength of my own free will.',
    'I understand that exercise carries a risk of injury, and I accept that risk. I have answered the health questionnaire truthfully and will tell my trainer about any change in my health, an injury, or a medication before my next session.',
    'I will stop and tell my trainer straight away if I feel pain, dizziness or shortness of breath.',
    'I release Rivera Strength and its trainers from liability for injury, except where caused by their negligence.',
    'Sessions cancelled with less than 24 hours’ notice are charged in full.',
  ].join('\n\n'),
};

/**
 * Intake records for the demo practice: the waiver everyone signed, PAR-Qs
 * with all seven answers (Morgan's knee asked for clearance, not yet
 * recorded), Aisha with no PAR-Q or waiver and Tom with no waiver — so the
 * profile has something to flag and fix — and Chris, who stopped training
 * last winter and is archived.
 *
 * Idempotent: repairs rows an older demo seeded without a waiver or answers,
 * and does nothing once the waiver exists.
 */
export async function seedIntake(db: Database): Promise<void> {
  const any = await db.selectOne('SELECT 1 FROM waivers LIMIT 1');
  if (any) return;
  const now = new Date();
  const stamp = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString();
  const answers = (yes: string[]) => JSON.stringify(PARQ_QUESTIONS.map((question) => ({ question, yes: yes.includes(question) })));

  await db.transaction(async () => {
    const waiverId = newId();
    await db.execute(
      `INSERT INTO waivers (id, title, body, version, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)`,
      [waiverId, DEMO_WAIVER.title, DEMO_WAIVER.body, stamp(-200), stamp(-200)],
    );
    await db.execute(`UPDATE waiver_signatures SET waiver_id = ?, drawn = 1 WHERE waiver_id IS NULL`, [waiverId]);
    await db.execute(
      `UPDATE parq_responses SET answers = CASE WHEN requires_clearance = 1 THEN ? ELSE ? END
        WHERE answers IS NULL OR answers NOT LIKE '[%'`,
      [answers(['bone_or_joint_problem']), answers([])],
    );

    const chris = newId();
    await db.execute(
      `INSERT INTO clients (id, full_name, email, phone, status, notes, tag_ids, created_at, updated_at)
       VALUES (?, 'Chris Doyle', 'chris@example.com', '+353871234509', 'archived',
               'Moved to Galway in January. Happy to come back for a block in the summer.', '[]', ?, ?)`,
      [chris, stamp(-320), stamp(-60)],
    );
    await db.execute(
      `INSERT INTO parq_responses (id, client_id, answers, requires_clearance, cleared_at, completed_at, updated_at)
       VALUES (?, ?, ?, 0, NULL, ?, ?)`,
      [newId(), chris, answers([]), stamp(-320), stamp(-320)],
    );
    await db.execute(
      `INSERT INTO waiver_signatures (id, waiver_id, client_id, signed_name, signed_at, drawn) VALUES (?, ?, ?, 'Chris Doyle', ?, 1)`,
      [newId(), waiverId, chris, stamp(-320)],
    );
    await db.execute(
      `INSERT INTO packages (id, client_id, invoice_id, name, credits_total, credits_remaining, unit_price_minor,
         currency, purchased_on, expires_at, status)
       VALUES (?, ?, NULL, '10 Sessions', 10, 0, 5000, ?, ?, NULL, 'exhausted')`,
      [newId(), chris, DEMO_ACCOUNT.currency, localDay(new Date(now.getTime() - 300 * 86_400_000))],
    );
  });
}

/**
 * Goals for the demo practice, set against the history above so each card
 * has something true to say: Dana's squat is on track, Morgan's wedding is
 * close and the scale is behind, Sofia is training as often as she meant to
 * (a goal reached, waiting to be marked), Priya's 5 km time is a result the
 * trainer types in, and Dana's first squat target was achieved last month.
 *
 * Idempotent: does nothing once any goal exists.
 */
export async function seedGoals(db: Database): Promise<void> {
  const any = await db.selectOne('SELECT 1 FROM client_goals LIMIT 1');
  if (any) return;
  const clients = new Map((await db.select<{ id: string; full_name: string }>('SELECT id, full_name FROM clients'))
    .map((c) => [c.full_name, c.id]));
  const squat = await db.selectOne<{ id: string }>(`SELECT id FROM exercises WHERE name = 'Back Squat'`);
  const now = new Date();
  const day = (offset: number) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const stamp = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString();

  const goals: {
    client: string; kind: string; metric: string; direction: string; title: string;
    exercise?: string | null; distance?: number; baseline?: number | null; target?: number | null;
    current?: number; currentOn?: string; starts: number; due?: number | null;
    status?: string; achieved?: number; notes?: string;
  }[] = [
    { client: 'Dana Rivers', kind: 'get_stronger', metric: 'lift_1rm', direction: 'increase', title: 'Back Squat 115 kg',
      exercise: squat?.id ?? null, target: 115_000, starts: -30, due: 40, notes: 'Novice meet in the spring.' },
    { client: 'Dana Rivers', kind: 'get_stronger', metric: 'lift_1rm', direction: 'increase', title: 'Back Squat 95 kg',
      exercise: squat?.id ?? null, target: 95_000, starts: -120, due: -40, status: 'achieved', achieved: -38 },
    { client: 'Morgan Hale', kind: 'lose_weight', metric: 'body_weight', direction: 'decrease', title: 'Lose 8 kg',
      baseline: 88_000, target: 80_000, starts: -90, due: 10, notes: 'For the wedding.' },
    { client: 'Leo Martins', kind: 'gain_muscle', metric: 'body_weight', direction: 'increase', title: 'Gain 4 kg',
      baseline: 84_000, target: 88_000, starts: -90, due: 60 },
    { client: 'Sofia Lindqvist', kind: 'mobility', metric: 'sessions_per_week', direction: 'increase', title: 'Train 2 times a week',
      target: 2, starts: -40, due: null, notes: 'Hips first, then back to running.' },
    { client: 'Priya Raman', kind: 'endurance', metric: 'distance_time', direction: 'decrease', title: '5 km under 27:30',
      distance: 5000, baseline: 1920, target: 1650, current: 1750, currentOn: day(-6), starts: -60, due: 30 },
    { client: 'Aisha Kone', kind: 'general_health', metric: 'sessions_per_week', direction: 'increase', title: 'Train 2 times a week',
      target: 2, starts: -20, due: null },
  ];

  await db.transaction(async () => {
    for (const g of goals) {
      const clientId = clients.get(g.client);
      if (!clientId || (g.metric === 'lift_1rm' && !g.exercise)) continue;
      await db.execute(
        `INSERT INTO client_goals
           (id, client_id, kind, metric, direction, title, exercise_id, site, distance_metres, custom_unit,
            baseline_value, target_value, current_value, current_on, starts_on, target_date, status,
            achieved_at, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId(), clientId, g.kind, g.metric, g.direction, g.title, g.exercise ?? null, g.distance ?? null,
          g.baseline ?? null, g.target ?? null, g.current ?? null, g.currentOn ?? null,
          day(g.starts), g.due === null || g.due === undefined ? null : day(g.due), g.status ?? 'active',
          g.achieved !== undefined ? stamp(g.achieved) : null, g.notes ?? '', stamp(g.starts), stamp(g.starts),
        ],
      );
    }
  });
}

/**
 * Coaching records for the demo practice: the practice's tags, Morgan's
 * knee (active, no squats or lunges, so the logger flags today's Foundations
 * squat), Jamal's hamstring on the mend, Sofia's resolved hip, and a few
 * weeks of dated notes — a check-in, session notes linked to real workouts,
 * one pinned reminder — so the timeline and Today's prep card have true
 * things to say.
 *
 * Idempotent: does nothing once any note or injury exists.
 */
export async function seedCoaching(db: Database): Promise<void> {
  const any = await db.selectOne('SELECT 1 FROM client_notes UNION ALL SELECT 1 FROM client_injuries LIMIT 1');
  if (any) return;
  const clients = new Map((await db.select<{ id: string; full_name: string }>('SELECT id, full_name FROM clients'))
    .map((c) => [c.full_name, c.id]));
  if (clients.size === 0) return;
  const now = new Date();
  const day = (offset: number) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const stamp = (offset: number, hour = 10) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, 15);
    return d.toISOString();
  };
  const exercise = async (name: string) => (await db.selectOne<{ id: string }>(`SELECT id FROM exercises WHERE name = ?`, [name]))?.id ?? null;
  const lastWorkout = async (clientId: string) => (await db.selectOne<{ id: string; performed_on: string }>(
    `SELECT id, performed_on FROM workout_sessions WHERE client_id = ? AND status = 'completed'
      ORDER BY performed_on DESC LIMIT 1`, [clientId]));

  await db.transaction(async () => {
    // Tags: tiers and needs a trainer groups people by.
    const existingTags = await db.selectOne('SELECT 1 FROM tags LIMIT 1');
    if (!existingTags) {
      const tags = [
        { name: 'VIP', colour: 'yellow', people: ['Dana Rivers', 'Leo Martins'] },
        { name: 'Rehab', colour: 'red', people: ['Morgan Hale', 'Jamal Wright'] },
        { name: 'Semi-private', colour: 'purple', people: ['Aisha Kone', 'Sofia Lindqvist'] },
        { name: 'Runner', colour: 'teal', people: ['Priya Raman', 'Sofia Lindqvist'] },
      ];
      const byClient = new Map<string, string[]>();
      for (const tag of tags) {
        const id = newId();
        await db.execute(`INSERT INTO tags (id, name, colour, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
          [id, tag.name, tag.colour, stamp(-90), stamp(-90)]);
        for (const person of tag.people) {
          const clientId = clients.get(person);
          if (clientId) byClient.set(clientId, [...(byClient.get(clientId) ?? []), id]);
        }
      }
      for (const [clientId, ids] of byClient) {
        await db.execute(`UPDATE clients SET tag_ids = ? WHERE id = ?`, [JSON.stringify([...ids].sort()), clientId]);
      }
    }

    const injuries: {
      client: string; area: string; side: string; title: string; description: string; severity: number;
      status: string; avoid: string[]; avoidExercises?: string[]; onset: number; resolved?: number;
    }[] = [
      { client: 'Morgan Hale', area: 'knee', side: 'left', title: 'Patellar tendon pain',
        description: 'Sore below the kneecap on deep flexion and stairs. Box squats to parallel are fine; no lunges.',
        severity: 2, status: 'active', avoid: ['lunge', 'squat'], avoidExercises: ['Bulgarian Split Squat'], onset: -21 },
      { client: 'Jamal Wright', area: 'hamstring', side: 'right', title: 'Hamstring strain',
        description: 'Grade 1 from a match. Physio says no heavy hinging until he is sprinting again.',
        severity: 1, status: 'recovering', avoid: ['hinge'], onset: -12 },
      { client: 'Sofia Lindqvist', area: 'hip', side: 'both', title: 'Tight hip flexors',
        description: 'Desk posture. Cleared after six weeks of mobility work.',
        severity: 1, status: 'resolved', avoid: ['lunge'], onset: -80, resolved: -30 },
    ];
    for (const i of injuries) {
      const clientId = clients.get(i.client);
      if (!clientId) continue;
      const named = (await Promise.all((i.avoidExercises ?? []).map(exercise))).filter((x): x is string => x !== null);
      await db.execute(
        `INSERT INTO client_injuries
           (id, client_id, body_area, side, title, description, severity, status, avoid_categories,
            avoid_exercise_ids, onset_on, resolved_on, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId(), clientId, i.area, i.side, i.title, i.description, i.severity, i.status,
          JSON.stringify([...i.avoid].sort()), JSON.stringify(named.sort()), day(i.onset),
          i.resolved !== undefined ? day(i.resolved) : null, stamp(i.onset), stamp(i.resolved ?? i.onset),
        ],
      );
    }

    const notes: { client: string; kind: string; body: string; offset: number; pinned?: boolean; workout?: boolean }[] = [
      { client: 'Morgan Hale', kind: 'note', body: 'Wedding is in ten days. Keep sessions short and upbeat; no new exercises this week.', offset: -4, pinned: true },
      { client: 'Morgan Hale', kind: 'check_in', body: 'Knee felt better after the weekend. Stairs still a 3/10.', offset: -3 },
      { client: 'Morgan Hale', kind: 'session', body: 'Box squats to parallel pain-free. Kept the lunges out. Good energy.', offset: -3, workout: true },
      { client: 'Dana Rivers', kind: 'session', body: 'Squat moved fast at 85 kg. Ready for 87.5 next time. Bracing is much better.', offset: -2, workout: true },
      { client: 'Dana Rivers', kind: 'check_in', body: 'Sleeping well, eating to plan. Meet registration is done.', offset: -9 },
      { client: 'Jamal Wright', kind: 'check_in', body: 'Hamstring tight after Saturday’s match but no pain walking. Physio again Thursday.', offset: -6 },
      { client: 'Priya Raman', kind: 'note', body: 'Marathon block starts next month: drop to one strength day from then.', offset: -10 },
      { client: "Tom O'Brien", kind: 'note', body: 'Away for work most of the month. Suggested the hotel-gym program; check in on the 20th.', offset: -20 },
    ];
    for (const n of notes) {
      const clientId = clients.get(n.client);
      if (!clientId) continue;
      const workout = n.workout ? await lastWorkout(clientId) : null;
      const at = workout ? new Date(`${workout.performed_on}T18:30:00`).toISOString() : stamp(n.offset, 18);
      await db.execute(
        `INSERT INTO client_notes (id, client_id, kind, body, pinned, session_id, workout_id, noted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
        [newId(), clientId, n.kind, n.body, n.pinned ? 1 : 0, workout?.id ?? null, at, at, at],
      );
    }
  });
}

/**
 * A swap and the notes that go with it, for Dana Rivers: the last time she
 * trained the day she is due next, the first lift on it was done as something
 * else, so her next workout offers the same swap and shows the note. Her last
 * workout's top set carries a note and a tempo.
 *
 * Idempotent: does nothing once any exercise of a workout has a record.
 */
export async function seedLogger(db: Database): Promise<void> {
  if (await db.selectOne('SELECT 1 FROM workout_exercises LIMIT 1')) return;
  const client = await db.selectOne<{ id: string }>(`SELECT id FROM clients WHERE full_name = 'Dana Rivers'`);
  const plan = client ? await nextSession(db, client.id) : null;
  if (!client || !plan) return;
  const workout = await db.selectOne<{ id: string; performed_on: string }>(
    `SELECT id, performed_on FROM workout_sessions WHERE client_id = ? AND day_id = ? AND status = 'completed'
      ORDER BY performed_on DESC, id DESC LIMIT 1`, [client.id, plan.day.id],
  );
  if (!workout) return;
  const onTheDay = plan.day.prescriptions.map((p) => p.exercise_id);
  const logged = await db.select<{ id: string }>(
    `SELECT DISTINCT exercise_id AS id FROM set_logs WHERE workout_session_id = ?`, [workout.id],
  );

  await db.transaction(async () => {
    for (const rx of plan.day.prescriptions) {
      const instead = (await alternatives(db, {
        clientId: client.id, exerciseId: rx.exercise_id, exclude: [...onTheDay, ...logged.map((x) => x.id)],
      })).find((x) => x.equipment === 'Machine' || x.equipment === 'Dumbbell');
      if (!instead) continue;
      const at = new Date(`${workout.performed_on}T18:20:00`).toISOString();
      await db.execute(
        `INSERT INTO workout_exercises
           (id, workout_session_id, slot_id, exercise_id, swapped_from_exercise_id, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId(), workout.id, rx.id, instead.id, rx.exercise_id, 'Rack was taken. Felt strong here; start one step heavier next time.', at, at],
      );
      // Done instead of it, not as well as it.
      await db.execute(`DELETE FROM set_logs WHERE workout_session_id = ? AND exercise_id = ?`, [workout.id, rx.exercise_id]);
      for (let set = 1; set <= (rx.target_sets ?? 3); set++) {
        await db.execute(
          `INSERT INTO set_logs (id, workout_session_id, exercise_id, program_exercise_id, set_index, reps, load_grams,
             rpe_tenths, tempo, is_warmup, completed, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 0, 1, ?)`,
          [newId(), workout.id, instead.id, rx.id, set, rx.target_reps_max ?? 10, 30_000, 70 + Math.min(set, 4) * 5,
            set === 1 ? 'Setting up took a minute; first rep was slow.' : ''],
        );
      }
      break;
    }
    await db.execute(
      `UPDATE set_logs SET notes = 'Moved fast. Bracing held all the way up.', tempo = '3-1-1'
        WHERE id = (SELECT sl.id FROM set_logs sl JOIN workout_sessions w ON w.id = sl.workout_session_id
                      JOIN exercises e ON e.id = sl.exercise_id
                     WHERE w.client_id = ? AND e.name = 'Back Squat' AND sl.is_warmup = 0
                     ORDER BY w.performed_on DESC, sl.set_index DESC LIMIT 1)`,
      [client.id],
    );
  });
}

const DEMO_OFFERS = [
  { name: '10 Sessions', kind: 'session_pack', credits: 10, minor: 50_000, days: 120, archived: false },
  { name: '20 Sessions', kind: 'session_pack', credits: 20, minor: 90_000, days: 180, archived: false },
  { name: 'Duo, 10 Sessions', kind: 'semi_private', credits: 10, minor: 70_000, days: 120, archived: false },
  { name: 'New Year Starter', kind: 'session_pack', credits: 5, minor: 22_500, days: 60, archived: true },
];

/**
 * Two invoices that repeat, and a client who reads Arabic. A retainer due on
 * the first of the month and a pack every four weeks: what each would bill is
 * the person's own usual pack.
 */
async function seedRepeats(db: Database, now: Date): Promise<void> {
  const idOf = async (name: string) => (await db.selectOne<{ id: string }>('SELECT id FROM clients WHERE full_name = ?', [name]))?.id;
  await db.execute(`UPDATE clients SET language = 'ar' WHERE full_name = 'Aisha Kone'`);
  const repeat = async (name: string, lines: RecurringLine[], cadence: Cadence, every: number, starts: Date, auto: boolean) => {
    const client = await idOf(name);
    if (!client) return;
    const startsOn = ymd(starts);
    const terms = { startsOn, cadence, every, endsOn: null };
    const tomorrow = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    await db.execute(
      `INSERT INTO recurring_invoices (id, client_id, currency, lines, notes, cadence, every, starts_on, next_run_on, auto_issue, due_days, created_at, updated_at)
       VALUES (?, ?, 'EUR', ?, '', ?, ?, ?, ?, ?, 14, ?, ?)`,
      [newId(), client, JSON.stringify(lines), cadence, every, startsOn, nextFrom(terms, tomorrow), auto ? 1 : 0, iso(starts), iso(starts)],
    );
  };
  // Neither has had its first date yet, so there is no made invoice to be missing.
  await repeat('Dana Rivers', [{ kind: 'service', description: 'Monthly coaching', quantity: 1, unit_price_minor: 18_000 }],
    'monthly', 1, new Date(now.getFullYear(), now.getMonth() + 1, 1, 9), true);
  await repeat('Leo Martins', [{ kind: 'package', description: '10-session personal training package', quantity: 1, unit_price_minor: 50_000, package_credits: 10, credits_expire_days: 180 }],
    'weekly', 4, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 9, 9), false);
}

/** The categories a practice starts with on the server (internal/ledger). */
const EXPENSE_CATEGORIES: [string, string][] = [
  ['expense_floor_rent', 'Floor Rent'], ['expense_equipment', 'Equipment'], ['expense_certifications', 'Certifications'],
  ['expense_supplement_inventory', 'Supplement Inventory'], ['expense_travel_mileage', 'Travel and Mileage'],
  ['expense_insurance', 'Insurance'], ['expense_other', 'Other Operating Expenses'],
];

/**
 * The business side: a price list, six months of expenses, an invoice voided,
 * and the sessions each pack has been used on — which is what lets the demo's
 * reports work out what was earned, and when, instead of being told.
 *
 * Idempotent: does nothing once there are expense categories.
 */
export async function seedBusiness(db: Database): Promise<void> {
  if (await db.selectOne('SELECT 1 FROM expense_categories LIMIT 1')) return;
  const now = new Date();
  const day = (ago: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - ago, 10);

  await db.transaction(async () => {
    for (const [i, o] of DEMO_OFFERS.entries()) {
      await db.execute(
        `INSERT INTO package_offers (id, name, description, kind, credits, price_minor, currency, price_includes_vat,
           validity_days, cycle, session_type_id, sort_order, archived_at, updated_at)
         VALUES (?, ?, '', ?, ?, ?, 'EUR', 1, ?, 'one_off',
           (SELECT id FROM session_types WHERE name = ? LIMIT 1), ?, ?, ?)`,
        [newId(), o.name, o.kind, o.credits, o.minor, o.days, o.kind === 'semi_private' ? 'Duo' : '1-on-1', i,
          o.archived ? iso(day(200)) : null, iso(day(90))],
      );
    }

    for (const [slug, name] of EXPENSE_CATEGORIES) {
      await db.execute(`INSERT INTO expense_categories (id, slug, name, is_system) VALUES (?, ?, ?, 1)`, [newId(), slug, name]);
    }
    // One of the trainer's own, as the app makes them.
    const ownId = newId();
    const own = `expense_${ownId.replace(/-/g, '')}`;
    await db.execute(`INSERT INTO expense_categories (id, slug, name, is_system) VALUES (?, ?, 'Music Licence', 0)`, [ownId, own]);

    const spend = async (on: Date, minor: number, category: string, instrument: string, vendor: string, notes = '', voided = false) => {
      // Never dated ahead: the first of this month can only be today or before.
      const at = on > now ? now : on;
      await db.execute(
        `INSERT INTO expenses (id, spent_on, amount_minor, currency, category, instrument, vendor, notes, voided_at, void_reason, created_at, updated_at)
         VALUES (?, ?, ?, 'EUR', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId(), ymd(at), minor, category, instrument, vendor, notes, voided ? iso(at) : null, voided ? 'Entered by mistake' : '', iso(at), iso(at)],
      );
    };
    for (let back = 5; back >= 0; back--) {
      const first = new Date(now.getFullYear(), now.getMonth() - back, 1, 9);
      await spend(first, 35_000, 'expense_floor_rent', 'bank_transfer', 'Dockside Gym');
      if (back > 0) {
        await spend(new Date(now.getFullYear(), now.getMonth() - back, 12, 18), 4_200 + back * 310, 'expense_travel_mileage', 'digital_wallet', 'Fuel');
      }
    }
    await spend(new Date(now.getFullYear(), now.getMonth(), 1, 9), 35_000, 'expense_floor_rent', 'bank_transfer', 'Dockside Gym', 'Entered twice', true);
    await spend(day(150), 21_000, 'expense_insurance', 'bank_transfer', 'Coach Cover', 'Public liability, one year');
    await spend(day(118), 14_500, 'expense_certifications', 'bank_transfer', 'First Aid Dublin', 'Renewal');
    await spend(day(64), 8_990, 'expense_equipment', 'digital_wallet', 'Kit Shop', 'Two kettlebells');
    await spend(day(20), 6_500, own, 'bank_transfer', 'Music licensing office');
    await spend(day(3), 3_450, 'expense_equipment', 'cash', 'Kit Shop', 'Resistance bands');

    await seedRepeats(db, now);

    // An invoice issued to the wrong person and voided: its number stays used.
    const tom = await db.selectOne<{ id: string }>(`SELECT id FROM clients WHERE full_name = 'Tom O''Brien'`);
    const last = await db.selectOne<{ number: string }>('SELECT max(number) AS number FROM invoices');
    if (tom && last?.number) {
      const next = Number(last.number.slice(-4)) + 1;
      await db.execute(
        `INSERT INTO invoices (id, client_id, number, status, currency, total_minor, issue_date, due_date, notes, issued_at, voided_at, created_at, updated_at)
         VALUES (?, ?, ?, 'void', 'EUR', 50000, ?, ?, '', ?, ?, ?, ?)`,
        [newId(), tom.id, `${last.number.slice(0, -4)}${String(next).padStart(4, '0')}`, ymd(day(26)), ymd(day(12)), iso(day(26)), iso(day(26)), iso(day(26)), iso(day(26))],
      );
    }

    // Each session a pack has paid for, spread from its sale to the next one.
    const packs = await db.select<{ id: string; client: string; total: number; left: number; bought: string }>(
      `SELECT id, client_id AS client, credits_total AS total, credits_remaining AS "left", purchased_on AS bought
         FROM packages WHERE id NOT IN (SELECT package_id FROM credit_transactions WHERE package_id IS NOT NULL) ORDER BY client_id, purchased_on`,
    );
    for (const [i, p] of packs.entries()) {
      const start = parseDay(p.bought);
      const following = packs[i + 1]?.client === p.client ? parseDay(packs[i + 1]!.bought) : now;
      const add = (at: Date, delta: number, reason: string) => db.execute(
        `INSERT INTO credit_transactions (id, package_id, client_id, delta, reason, memo, created_at) VALUES (?, ?, ?, ?, ?, '', ?)`,
        [newId(), p.id, p.client, delta, reason, iso(at)],
      );
      await add(new Date(start.getTime() + 9 * 3_600_000), p.total, 'purchase');
      const used = p.total - p.left;
      for (let k = 1; k <= used; k++) {
        await add(new Date(start.getTime() + ((following.getTime() - start.getTime()) * k) / (used + 1)), -1, 'session_completed');
      }
    }
  });
}
