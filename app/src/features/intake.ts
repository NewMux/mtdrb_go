/**
 * Taking on a new client: the health screen, the waiver, and what is left.
 *
 * A personal trainer's insurer expects two things on file before the first
 * hard session: a PAR-Q (the seven-question readiness screen, with a doctor's
 * clearance when any answer is yes) and a signed liability waiver. Both are
 * done standing next to the client, which is where signal is worst, so both
 * are offline intents like everything else: written locally and queued in
 * one transaction, under ids minted here, and applied by the server through
 * the same rules as its REST routes.
 *
 * What stays off the device: a PAR-Q's follow-up detail and the encrypted
 * medical notes (ADR 0003), and the signature's strokes, the exact text as
 * signed and the address once the server has them (pull.go). The device
 * keeps whether a signature was drawn; the server keeps the evidence.
 *
 * Whether `requires_clearance` is set is decided by the server from the
 * answers, never sent. The local row works it out the same way so the
 * profile flags the client at once, and the server's answer replaces it.
 */

import type { Database } from '@/db/types';
import { act } from './actions';
import { currentI18n } from '@/i18n';
import { newId } from '@/lib/id';
import { normaliseNumber } from '@/ui/format';

/** A stored YYYY-MM-DD as the field shows it, day first: "02/04/1990". */
export function birthInput(day: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/**
 * A date of birth as typed, to YYYY-MM-DD: "1990-04-02", or day first as
 * the Gulf and Europe write it ("2/4/1990", "02.04.1990"), in either script.
 * Null for anything that is not a real day between 120 years ago and today.
 * An empty field is undefined: nothing to save, not a mistake.
 */
export function parseBirthDate(text: string, today: Date = new Date()): string | null | undefined {
  const raw = normaliseNumber(text).trim();
  if (raw === '') return undefined;
  let y: number; let m: number; let d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  const dayFirst = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(raw);
  if (iso) { y = Number(iso[1]); m = Number(iso[2]); d = Number(iso[3]); }
  else if (dayFirst) { d = Number(dayFirst[1]); m = Number(dayFirst[2]); y = Number(dayFirst[3]); }
  else return null;
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  if (date > today || y < today.getFullYear() - 120) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** The seven standard questions, in the server's order (internal/crm/parq.go). */
export const PARQ_QUESTIONS = [
  'heart_condition',
  'chest_pain_activity',
  'chest_pain_rest',
  'loses_balance_dizziness',
  'bone_or_joint_problem',
  'blood_pressure_medication',
  'other_reason',
] as const;

export type ParqQuestion = (typeof PARQ_QUESTIONS)[number];

/** One answer per question; a question not yet answered is absent. */
export type ParqAnswers = Partial<Record<ParqQuestion, boolean>>;

export function parqComplete(answers: ParqAnswers): boolean {
  return PARQ_QUESTIONS.every((q) => typeof answers[q] === 'boolean');
}

/** Any yes means a doctor should clear them first — the server's rule too. */
export function parqNeedsClearance(answers: ParqAnswers): boolean {
  return PARQ_QUESTIONS.some((q) => answers[q] === true);
}

export interface ParqResponse {
  id: string;
  clientId: string;
  answers: { question: string; yes: boolean }[];
  requiresClearance: boolean;
  clearedAt: string | null;
  completedAt: string;
}

/** A client's latest questionnaire, or null. */
export async function latestParq(db: Database, clientId: string): Promise<ParqResponse | null> {
  const row = await db.selectOne<{
    id: string; client_id: string; answers: string | null; requires_clearance: number | null;
    cleared_at: string | null; completed_at: string;
  }>(
    `SELECT id, client_id, answers, requires_clearance, cleared_at, completed_at
       FROM parq_responses WHERE client_id = ?
      ORDER BY completed_at DESC, id DESC LIMIT 1`,
    [clientId],
  );
  if (!row) return null;
  let answers: { question: string; yes: boolean }[] = [];
  try {
    const parsed: unknown = JSON.parse(row.answers ?? '[]');
    if (Array.isArray(parsed)) {
      answers = parsed
        .filter((a): a is { question: string; yes: unknown } => !!a && typeof a === 'object' && typeof (a as { question?: unknown }).question === 'string')
        .map((a) => ({ question: a.question, yes: a.yes === true }));
    }
  } catch {
    // An unreadable row still says a PAR-Q was done; the answers are on the server.
  }
  return {
    id: row.id, clientId: row.client_id, answers,
    requiresClearance: row.requires_clearance === 1, clearedAt: row.cleared_at, completedAt: row.completed_at,
  };
}

/**
 * Records a completed PAR-Q. Every question must be answered: the server
 * refuses a partial one, and a partial one is not a screen.
 */
export async function submitParq(
  db: Database, clientId: string, answers: ParqAnswers, at: Date = new Date(),
): Promise<string> {
  if (!parqComplete(answers)) throw new Error(currentI18n().t('intake.parq.answerAll'));
  const id = newId();
  const list = PARQ_QUESTIONS.map((question) => ({ question, yes: answers[question] === true }));
  const completedAt = at.toISOString();
  await act(
    db, 'parq.submit',
    { id, client_id: clientId, answers: list, completed_at: completedAt },
    async () => {
      await db.execute(
        `INSERT INTO parq_responses (id, client_id, answers, requires_clearance, cleared_at, completed_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`,
        [id, clientId, JSON.stringify(list), parqNeedsClearance(answers) ? 1 : 0, completedAt, completedAt],
      );
    },
  );
  return id;
}

/** Records that a doctor has cleared a flagged client to train. */
export async function clearParq(db: Database, response: Pick<ParqResponse, 'id' | 'clientId'>, at: Date = new Date()): Promise<void> {
  const clearedAt = at.toISOString();
  await act(
    db, 'parq.clear',
    { response_id: response.id, client_id: response.clientId, cleared_at: clearedAt },
    async () => {
      await db.execute(
        `UPDATE parq_responses SET cleared_at = coalesce(cleared_at, ?), updated_at = ? WHERE id = ?`,
        [clearedAt, clearedAt, response.id],
      );
    },
  );
}

/* ───────────────────────────── waivers ───────────────────────────── */

export interface Waiver {
  id: string;
  title: string;
  body: string;
  version: number;
}

/** The waiver new clients sign: the newest active version. */
export async function activeWaiver(db: Database): Promise<Waiver | null> {
  return db.selectOne<Waiver>(
    `SELECT id, title, body, version FROM waivers
      WHERE is_active = 1 ORDER BY created_at DESC, version DESC LIMIT 1`,
  );
}

/**
 * Publishes the practice's waiver, or a revision of it. A revision under the
 * same title is the next version and retires the old one, on the server and
 * here; signatures already given stay on the text they agreed to.
 */
export async function publishWaiver(db: Database, title: string, body: string): Promise<string> {
  const id = newId();
  const t = title.trim();
  const b = body.trim();
  if (!t || !b) throw new Error(currentI18n().t('errors.waiverIncomplete'));
  await act(db, 'waiver.publish', { id, title: t, body: b }, async () => {
    const now = new Date().toISOString();
    const prior = await db.selectOne<{ v: number | null }>(
      `SELECT max(version) AS v FROM waivers WHERE lower(title) = lower(?)`, [t],
    );
    await db.execute(`UPDATE waivers SET is_active = 0, updated_at = ? WHERE lower(title) = lower(?)`, [now, t]);
    await db.execute(
      `INSERT INTO waivers (id, title, body, version, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [id, t, b, (prior?.v ?? 0) + 1, now, now],
    );
  });
  return id;
}

export interface Point { x: number; y: number }

/** The column's limit on the server (20261012090000_intake_sync.sql). */
export const MAX_SIGNATURE_PATH = 32_768;

/**
 * A drawn signature as SVG path data: "M x y L x y …" per stroke.
 *
 * Only path commands and numbers, so what the server keeps can never carry
 * markup. Points closer than a pixel to the last kept one are dropped (a
 * finger at rest still reports), coordinates are rounded to a tenth, and a
 * tap becomes a dot. Null when nothing was drawn, or when it would not fit.
 */
export function signaturePath(strokes: Point[][]): string | null {
  const parts: string[] = [];
  const n = (v: number) => {
    const r = Math.round(Math.max(0, v) * 10) / 10;
    return Number.isFinite(r) ? String(r) : '0';
  };
  for (const stroke of strokes) {
    const pts = stroke.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (pts.length === 0) continue;
    const kept: Point[] = [pts[0]!];
    for (const p of pts.slice(1)) {
      const last = kept[kept.length - 1]!;
      if (Math.hypot(p.x - last.x, p.y - last.y) >= 1) kept.push(p);
    }
    if (kept.length === 1) kept.push({ x: kept[0]!.x + 0.5, y: kept[0]!.y });
    parts.push(`M${n(kept[0]!.x)} ${n(kept[0]!.y)}` + kept.slice(1).map((p) => ` L${n(p.x)} ${n(p.y)}`).join(''));
  }
  if (parts.length === 0) return null;
  const path = parts.join(' ');
  return path.length <= MAX_SIGNATURE_PATH ? path : null;
}

/**
 * The client signs. Their typed name is the signature; drawn strokes are
 * added evidence. The server copies the waiver's text onto the signature, so
 * what they agreed to cannot move later.
 */
export async function signWaiver(
  db: Database,
  input: { clientId: string; waiverId: string; signedName: string; strokes?: Point[][]; at?: Date },
): Promise<string> {
  const name = input.signedName.trim();
  if (!name) throw new Error(currentI18n().t('errors.signatureName'));
  const svg = input.strokes ? signaturePath(input.strokes) : null;
  const id = newId();
  const signedAt = (input.at ?? new Date()).toISOString();
  await act(
    db, 'waiver.sign',
    { id, waiver_id: input.waiverId, client_id: input.clientId, signed_name: name, signature_svg: svg, signed_at: signedAt },
    async () => {
      await db.execute(
        `INSERT INTO waiver_signatures (id, waiver_id, client_id, signed_name, signed_at, signature_media_id, drawn)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
        [id, input.waiverId, input.clientId, name, signedAt, svg ? 1 : 0],
      );
    },
  );
  return id;
}

/** Whether the client has signed this waiver (or, with none named, any). */
export async function hasSigned(db: Database, clientId: string, waiverId?: string): Promise<boolean> {
  const row = await db.selectOne(
    `SELECT 1 FROM waiver_signatures WHERE client_id = ? AND (? IS NULL OR waiver_id = ?) LIMIT 1`,
    [clientId, waiverId ?? null, waiverId ?? null],
  );
  return row !== null;
}

/* ───────────────────────────── progress ───────────────────────────── */

/** The steps of taking someone on, in the order the wizard asks them. */
export const INTAKE_STEPS = ['contact', 'goal', 'health', 'waiver', 'start', 'first'] as const;
export type IntakeStep = (typeof INTAKE_STEPS)[number];

export interface IntakeProgress {
  /** Each step and whether it is done. */
  done: Record<IntakeStep, boolean>;
  /** The PAR-Q is in, but asked for a doctor's clearance that is not. */
  needsClearance: boolean;
  /** The first step still to do, or null when intake is complete. */
  next: IntakeStep | null;
  completed: number;
  total: number;
}

/**
 * What is on file for a client, from the local mirror. Contact is a way to
 * reach them; the start is a first measurement; the first step is a package
 * sold or a programme assigned. A PAR-Q waiting on clearance counts as done
 * for intake — the client has answered — but is flagged on its own.
 */
export async function intakeProgress(db: Database, clientId: string): Promise<IntakeProgress> {
  const row = await db.selectOne<{
    contact: number; goal: number; parq: number; clearance: number; waiver: number; start: number; first: number;
  }>(
    `SELECT
       (SELECT CASE WHEN coalesce(phone, '') <> '' OR coalesce(email, '') <> '' THEN 1 ELSE 0 END
          FROM clients WHERE id = ?) AS contact,
       EXISTS (SELECT 1 FROM client_goals WHERE client_id = ? AND deleted_at IS NULL) AS goal,
       EXISTS (SELECT 1 FROM parq_responses WHERE client_id = ?) AS parq,
       coalesce((SELECT CASE WHEN requires_clearance = 1 AND cleared_at IS NULL THEN 1 ELSE 0 END
                   FROM parq_responses WHERE client_id = ? ORDER BY completed_at DESC, id DESC LIMIT 1), 0) AS clearance,
       EXISTS (SELECT 1 FROM waiver_signatures WHERE client_id = ?) AS waiver,
       EXISTS (SELECT 1 FROM biometric_entries WHERE client_id = ? AND deleted_at IS NULL) AS start,
       (EXISTS (SELECT 1 FROM packages WHERE client_id = ?)
        OR EXISTS (SELECT 1 FROM program_assignments WHERE client_id = ?)) AS first`,
    [clientId, clientId, clientId, clientId, clientId, clientId, clientId, clientId],
  );
  const done: Record<IntakeStep, boolean> = {
    contact: row?.contact === 1,
    goal: row?.goal === 1,
    health: row?.parq === 1,
    waiver: row?.waiver === 1,
    start: row?.start === 1,
    first: row?.first === 1,
  };
  const completed = INTAKE_STEPS.filter((s) => done[s]).length;
  return {
    done,
    needsClearance: row?.clearance === 1,
    next: INTAKE_STEPS.find((s) => !done[s]) ?? null,
    completed,
    total: INTAKE_STEPS.length,
  };
}
