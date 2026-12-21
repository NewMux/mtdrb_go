/**
 * Coach notes, the injury log, tags and the session prep card.
 *
 * These are the things a trainer wants in front of them in the minute before
 * a client walks in: what hurts and what to keep away from, what was said
 * last time, what they are working towards. All of it is read from the local
 * mirror, so it is there on a gym floor with no signal.
 *
 * Notes and injuries are last-write-wins documents (ADR 0004), saved whole
 * under the id the device minted. An injury's status moves on its own
 * operation, as a goal's does, so an edit from a device that has not heard an
 * injury was resolved cannot quietly reopen it. Injuries are structured on
 * purpose (ADR 0007): the logger matches what they rule out against the
 * exercises in front of it, which free text could never do reliably.
 */

import type { Database } from '@/db/types';
import type { Hue } from '@/ui/theme';
import { localDay } from '@/lib/day';
import { newId } from '@/lib/id';
import { act, parseTagIds, setClientTags } from './actions';
import type { ProgramTemplate } from './library';
import { getProgram } from './programs';

/* ───────────────────────────── notes ───────────────────────────── */

export type NoteKind = 'note' | 'check_in' | 'session';
export const NOTE_KINDS: NoteKind[] = ['note', 'check_in', 'session'];

/** As on the server: longer than this is a document, not a note. */
export const MAX_NOTE_LENGTH = 10_000;

export interface Note {
  id: string;
  clientId: string;
  kind: NoteKind;
  body: string;
  pinned: boolean;
  sessionId: string | null;
  workoutId: string | null;
  notedAt: string;
}

const NOTE_SELECT = `SELECT id, client_id AS clientId, kind, body, pinned, session_id AS sessionId,
                            workout_id AS workoutId, noted_at AS notedAt
                       FROM client_notes`;

function toNote(row: Omit<Note, 'pinned'> & { pinned: number | boolean | null }): Note {
  return { ...row, pinned: row.pinned === 1 || row.pinned === true };
}

/** A client's notes: pinned first, then newest first. */
export async function listNotes(db: Database, clientId: string, limit = 200): Promise<Note[]> {
  const rows = await db.select<Omit<Note, 'pinned'> & { pinned: number }>(
    `${NOTE_SELECT} WHERE client_id = ? AND deleted_at IS NULL
      ORDER BY pinned DESC, noted_at DESC, id DESC LIMIT ?`,
    [clientId, limit],
  );
  return rows.map(toNote);
}

/** The most recent note, pinned or not: what was said last time. */
export async function latestNote(db: Database, clientId: string): Promise<Note | null> {
  const row = await db.selectOne<Omit<Note, 'pinned'> & { pinned: number }>(
    `${NOTE_SELECT} WHERE client_id = ? AND deleted_at IS NULL ORDER BY noted_at DESC, id DESC LIMIT 1`,
    [clientId],
  );
  return row ? toNote(row) : null;
}

export async function noteById(db: Database, id: string): Promise<Note | null> {
  const row = await db.selectOne<Omit<Note, 'pinned'> & { pinned: number }>(
    `${NOTE_SELECT} WHERE id = ? AND deleted_at IS NULL`, [id],
  );
  return row ? toNote(row) : null;
}

export interface NoteDraft {
  id?: string;
  clientId: string;
  kind: NoteKind;
  body: string;
  pinned?: boolean;
  sessionId?: string | null;
  workoutId?: string | null;
  /** When it was written; an edit keeps the original moment. */
  notedAt?: string;
}

/** Why a note cannot be saved, or null. */
export function noteError(draft: NoteDraft): 'empty' | 'tooLong' | null {
  const body = draft.body.trim();
  if (!body) return 'empty';
  if ([...body].length > MAX_NOTE_LENGTH) return 'tooLong';
  return null;
}

/**
 * Writes a note, or replaces one. The whole note travels every time, with
 * the moment it was first written, so an edit does not move it in the
 * timeline.
 */
export async function saveNote(db: Database, draft: NoteDraft): Promise<string> {
  const id = draft.id ?? newId();
  const existing = draft.id ? await noteById(db, draft.id) : null;
  const notedAt = draft.notedAt ?? existing?.notedAt ?? new Date().toISOString();
  const doc = {
    id, client_id: draft.clientId, kind: draft.kind, body: draft.body.trim(),
    pinned: draft.pinned ?? false, session_id: draft.sessionId ?? null, workout_id: draft.workoutId ?? null,
    noted_at: notedAt,
  };
  await act(db, 'note.save', doc, async () => {
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO client_notes
         (id, client_id, kind, body, pinned, session_id, workout_id, noted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         kind = excluded.kind, body = excluded.body, pinned = excluded.pinned,
         session_id = excluded.session_id, workout_id = excluded.workout_id,
         noted_at = excluded.noted_at, updated_at = excluded.updated_at
       WHERE client_notes.deleted_at IS NULL`,
      [id, doc.client_id, doc.kind, doc.body, doc.pinned ? 1 : 0, doc.session_id, doc.workout_id, notedAt, now, now],
    );
  });
  return id;
}

/** Pins a note to the top of the timeline, or unpins it. */
export async function setNotePinned(db: Database, note: Note, pinned: boolean): Promise<void> {
  await saveNote(db, { ...note, pinned });
}

export async function deleteNote(db: Database, noteId: string): Promise<void> {
  await act(db, 'note.delete', { note_id: noteId }, async () => {
    await db.execute(`UPDATE client_notes SET deleted_at = coalesce(deleted_at, ?) WHERE id = ?`,
      [new Date().toISOString(), noteId]);
  });
}

/* ───────────────────────────── injuries ───────────────────────────── */

export const BODY_AREAS = [
  'neck', 'shoulder', 'upper_back', 'lower_back', 'chest', 'elbow', 'wrist_hand', 'abdomen',
  'hip', 'groin', 'hamstring', 'quadriceps', 'knee', 'calf', 'ankle_foot', 'other',
] as const;
export type BodyArea = (typeof BODY_AREAS)[number];

export const SIDES = ['left', 'right', 'both', 'none'] as const;
export type Side = (typeof SIDES)[number];

export type InjuryStatus = 'active' | 'recovering' | 'resolved';
export type Severity = 1 | 2 | 3;

/** The movement patterns an injury can rule out: the exercise categories. */
export const MOVEMENT_PATTERNS = [
  'squat', 'hinge', 'lunge', 'horizontal_push', 'vertical_push', 'horizontal_pull',
  'vertical_pull', 'carry', 'core', 'olympic', 'conditioning', 'mobility',
] as const;
export type MovementPattern = (typeof MOVEMENT_PATTERNS)[number];

/**
 * What a trainer would usually keep an injured area away from, offered as
 * the starting choice when an injury is logged. A suggestion only: the
 * trainer ticks and unticks patterns, and the stored list is theirs.
 */
export const SUGGESTED_AVOID: Record<BodyArea, MovementPattern[]> = {
  neck: ['olympic', 'vertical_push', 'carry'],
  shoulder: ['vertical_push', 'horizontal_push', 'olympic'],
  upper_back: ['olympic', 'carry'],
  lower_back: ['hinge', 'olympic', 'carry'],
  chest: ['horizontal_push'],
  elbow: ['horizontal_push', 'vertical_pull'],
  wrist_hand: ['horizontal_push', 'olympic', 'carry'],
  abdomen: ['core'],
  hip: ['squat', 'hinge', 'lunge'],
  groin: ['lunge'],
  hamstring: ['hinge'],
  quadriceps: ['squat', 'lunge'],
  knee: ['squat', 'lunge'],
  calf: ['conditioning'],
  ankle_foot: ['lunge', 'conditioning', 'olympic'],
  other: [],
};

/** Whether these are still the patterns the area suggests, in any order. */
export function isSuggestedAvoid(area: BodyArea, patterns: readonly MovementPattern[]): boolean {
  return [...patterns].sort().join() === [...SUGGESTED_AVOID[area]].sort().join();
}

export interface Injury {
  id: string;
  clientId: string;
  bodyArea: BodyArea;
  side: Side;
  title: string;
  description: string;
  severity: Severity;
  status: InjuryStatus;
  avoidCategories: MovementPattern[];
  avoidExerciseIds: string[];
  onsetOn: string | null;
  resolvedOn: string | null;
}

interface InjuryRow extends Omit<Injury, 'avoidCategories' | 'avoidExerciseIds'> {
  avoidCategories: string | null;
  avoidExerciseIds: string | null;
}

const INJURY_SELECT = `SELECT id, client_id AS clientId, body_area AS bodyArea, side, title, description,
                              severity, status, avoid_categories AS avoidCategories,
                              avoid_exercise_ids AS avoidExerciseIds, onset_on AS onsetOn, resolved_on AS resolvedOn
                         FROM client_injuries`;

function jsonList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function toInjury(row: InjuryRow): Injury {
  return {
    ...row,
    severity: (Math.min(3, Math.max(1, Number(row.severity) || 1))) as Severity,
    avoidCategories: jsonList(row.avoidCategories) as MovementPattern[],
    avoidExerciseIds: jsonList(row.avoidExerciseIds),
  };
}

/** A client's injuries: current ones first, the most severe first, then history. */
export async function listInjuries(db: Database, clientId: string): Promise<Injury[]> {
  const rows = await db.select<InjuryRow>(
    `${INJURY_SELECT} WHERE client_id = ? AND deleted_at IS NULL
      ORDER BY (status <> 'resolved') DESC, severity DESC, onset_on DESC, id`,
    [clientId],
  );
  return rows.map(toInjury);
}

/** The injuries that still limit training: active and recovering. */
export async function currentInjuries(db: Database, clientId: string): Promise<Injury[]> {
  return (await listInjuries(db, clientId)).filter((i) => i.status !== 'resolved');
}

export async function injuryById(db: Database, id: string): Promise<Injury | null> {
  const row = await db.selectOne<InjuryRow>(`${INJURY_SELECT} WHERE id = ? AND deleted_at IS NULL`, [id]);
  return row ? toInjury(row) : null;
}

export interface InjuryDraft {
  id?: string;
  clientId: string;
  bodyArea: BodyArea;
  side: Side;
  title: string;
  description: string;
  severity: Severity;
  avoidCategories: MovementPattern[];
  avoidExerciseIds: string[];
  onsetOn: string | null;
  /** Only for a new injury; afterwards status moves through setInjuryStatus. */
  status?: InjuryStatus;
}

export type InjuryError = 'title' | 'descriptionTooLong' | 'onsetFuture';

/** Why an injury cannot be saved, or null. The server checks the same. */
export function injuryError(draft: InjuryDraft, today: string = localDay()): InjuryError | null {
  const title = draft.title.trim();
  if (!title || [...title].length > 120) return 'title';
  if ([...draft.description.trim()].length > 1000) return 'descriptionTooLong';
  if (draft.onsetOn && draft.onsetOn > today) return 'onsetFuture';
  return null;
}

function injuryDocument(id: string, draft: InjuryDraft, deleted = false) {
  return {
    id, client_id: draft.clientId, body_area: draft.bodyArea, side: draft.side,
    title: draft.title.trim(), description: draft.description.trim(), severity: draft.severity,
    avoid_categories: [...new Set(draft.avoidCategories)].sort(),
    avoid_exercise_ids: [...new Set(draft.avoidExerciseIds)].sort(),
    onset_on: draft.onsetOn, status: draft.status ?? 'active',
    resolved_on: draft.status === 'resolved' ? localDay() : null,
    ...(deleted ? { deleted: true } : {}),
  };
}

/** Logs an injury, or saves an edit to one. Status is left alone on an edit. */
export async function saveInjury(db: Database, draft: InjuryDraft): Promise<string> {
  const id = draft.id ?? newId();
  const doc = injuryDocument(id, draft);
  await act(db, 'injury.save', doc, async () => {
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO client_injuries
         (id, client_id, body_area, side, title, description, severity, status,
          avoid_categories, avoid_exercise_ids, onset_on, resolved_on, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         body_area = excluded.body_area, side = excluded.side, title = excluded.title,
         description = excluded.description, severity = excluded.severity,
         avoid_categories = excluded.avoid_categories, avoid_exercise_ids = excluded.avoid_exercise_ids,
         onset_on = excluded.onset_on, updated_at = excluded.updated_at
       WHERE client_injuries.deleted_at IS NULL`,
      [
        id, doc.client_id, doc.body_area, doc.side, doc.title, doc.description, doc.severity, doc.status,
        JSON.stringify(doc.avoid_categories), JSON.stringify(doc.avoid_exercise_ids), doc.onset_on,
        doc.resolved_on, now, now,
      ],
    );
  });
  return id;
}

/**
 * Moves an injury along: recovering, resolved (on a day, today by default),
 * or active again when it flares up. Resolving twice keeps the first day.
 */
export async function setInjuryStatus(db: Database, injuryId: string, status: InjuryStatus, on: Date = new Date()): Promise<void> {
  const day = localDay(on);
  await act(db, 'injury.status', { injury_id: injuryId, status, resolved_on: status === 'resolved' ? day : null }, async () => {
    await db.execute(
      `UPDATE client_injuries
          SET status = ?,
              resolved_on = CASE WHEN ? = 'resolved' THEN coalesce(resolved_on, max(?, coalesce(onset_on, ?))) ELSE NULL END,
              updated_at = ?
        WHERE id = ? AND deleted_at IS NULL`,
      [status, status, day, day, new Date().toISOString(), injuryId],
    );
  });
}

/** Removes an injury entered by mistake. A healed one is resolved instead, and kept. */
export async function deleteInjury(db: Database, injury: Injury): Promise<void> {
  await act(db, 'injury.save', injuryDocument(injury.id, injury, true), async () => {
    await db.execute(`UPDATE client_injuries SET deleted_at = coalesce(deleted_at, ?) WHERE id = ?`,
      [new Date().toISOString(), injury.id]);
  });
}

/* ───────────────────────────── contraindications ───────────────────────────── */

export interface Contraindication {
  exerciseId: string;
  injury: Injury;
  /** "exercise" when the injury names it, else "pattern". */
  reason: 'exercise' | 'pattern';
  category: string | null;
}

/**
 * Which of these exercises the injuries say to avoid: by name first, then by
 * movement pattern. Only active and recovering injuries count; the most
 * severe comes first where one exercise meets several. A warning, never a
 * block — the trainer may have cleared a variation with the client's physio.
 */
export function contraindications(
  injuries: Injury[],
  exercises: { id: string; category: string | null }[],
): Map<string, Contraindication[]> {
  const out = new Map<string, Contraindication[]>();
  const current = injuries
    .filter((i) => i.status !== 'resolved')
    .sort((a, b) => b.severity - a.severity);
  for (const ex of exercises) {
    const hits: Contraindication[] = [];
    for (const injury of current) {
      if (injury.avoidExerciseIds.includes(ex.id)) {
        hits.push({ exerciseId: ex.id, injury, reason: 'exercise', category: ex.category });
      } else if (ex.category && (injury.avoidCategories as string[]).includes(ex.category)) {
        hits.push({ exerciseId: ex.id, injury, reason: 'pattern', category: ex.category });
      }
    }
    if (hits.length > 0) out.set(ex.id, hits);
  }
  return out;
}

/** The warnings for a client's exercises, read from the device. */
export async function exerciseWarnings(db: Database, clientId: string, exerciseIds: string[]): Promise<Map<string, Contraindication[]>> {
  if (!clientId || exerciseIds.length === 0) return new Map();
  const injuries = await currentInjuries(db, clientId);
  if (injuries.length === 0) return new Map();
  const unique = [...new Set(exerciseIds)];
  const rows = await db.select<{ id: string; category: string | null }>(
    `SELECT id, category FROM exercises WHERE id IN (${unique.map(() => '?').join(', ')})`, unique,
  );
  // An exercise not on the device yet can still be named by an injury.
  const known = new Map(rows.map((r) => [r.id, r.category]));
  return contraindications(injuries, unique.map((id) => ({ id, category: known.get(id) ?? null })));
}

/**
 * The exercises in a programme that this client's current injuries say to
 * avoid, by name, in programme order — what Assign Program warns about
 * before the plan is chosen. The server returns the same list when the
 * assignment reaches it.
 */
export async function programWarnings(db: Database, clientId: string, programId: string): Promise<string[]> {
  const program = await getProgram(db, programId);
  if (!program) return [];
  const prescriptions = program.blocks.flatMap((b) => b.days.flatMap((d) => d.prescriptions));
  const warnings = await exerciseWarnings(db, clientId, prescriptions.map((p) => p.exercise_id));
  const names: string[] = [];
  for (const p of prescriptions) {
    if (!warnings.has(p.exercise_id)) continue;
    const name = p.exercise_name ?? (await db.selectOne<{ name: string }>(`SELECT name FROM exercises WHERE id = ?`, [p.exercise_id]))?.name;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The same warning for a starter template that has not been copied yet, by
 * the names it would be matched to the library under.
 */
export async function templateWarnings(db: Database, clientId: string, template: ProgramTemplate): Promise<string[]> {
  const library = await db.select<{ id: string; name: string }>(`SELECT id, name FROM exercises WHERE archived_at IS NULL`);
  const byName = new Map(library.map((e) => [e.name.toLowerCase(), e]));
  const used = new Map<string, string>();
  for (const e of template.days.flatMap((d) => d.exercises)) {
    const match = byName.get(e.name.toLowerCase());
    if (match) used.set(match.id, match.name);
  }
  const warnings = await exerciseWarnings(db, clientId, [...used.keys()]);
  return [...used].filter(([id]) => warnings.has(id)).map(([, name]) => name);
}

/* ───────────────────────────── tags ───────────────────────────── */

export interface TagRow {
  id: string;
  name: string;
  colour: string | null;
}

/** The practice's tags, A to Z. */
export async function listTags(db: Database): Promise<TagRow[]> {
  return db.select<TagRow>(
    `SELECT id, name, colour FROM tags WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE`,
  );
}

/** A client's tags, A to Z, skipping any tag since removed. */
export async function clientTags(db: Database, clientId: string): Promise<TagRow[]> {
  const row = await db.selectOne<{ tag_ids: string | null }>(`SELECT tag_ids FROM clients WHERE id = ?`, [clientId]);
  const ids = new Set(parseTagIds(row?.tag_ids));
  if (ids.size === 0) return [];
  return (await listTags(db)).filter((t) => ids.has(t.id));
}

/**
 * Puts a tag on a client or takes it off. The set travels whole, so it is
 * read from the device at the moment of the tap: two quick taps on a stale
 * screen would otherwise drop the first tag.
 */
export async function toggleClientTag(db: Database, clientId: string, tagId: string): Promise<void> {
  const row = await db.selectOne<{ tag_ids: string | null }>(`SELECT tag_ids FROM clients WHERE id = ?`, [clientId]);
  const current = parseTagIds(row?.tag_ids);
  await setClientTags(db, clientId, current.includes(tagId) ? current.filter((x) => x !== tagId) : [...current, tagId]);
}

/** How many clients on the roster (not archived) carry each tag. */
export async function tagCounts(db: Database): Promise<Map<string, number>> {
  const rows = await db.select<{ tag_ids: string | null }>(
    `SELECT tag_ids FROM clients WHERE deleted_at IS NULL AND coalesce(status, 'active') <> 'archived'`,
  );
  const counts = new Map<string, number>();
  for (const r of rows) for (const id of parseTagIds(r.tag_ids)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

/**
 * The colours a tag can take: the system palette, stored by name so it
 * follows light and dark mode rather than freezing one hex value.
 */
export const TAG_COLOURS = ['tint', 'green', 'orange', 'red', 'purple', 'pink', 'teal', 'indigo', 'yellow', 'gray'] as const satisfies readonly Hue[];
export type TagColour = (typeof TAG_COLOURS)[number];

/** A stored colour as one the palette has, so an odd value from elsewhere still draws. */
export function tagHue(colour: string | null | undefined): TagColour {
  return (TAG_COLOURS as readonly string[]).includes(colour ?? '') ? (colour as TagColour) : 'gray';
}

/* ───────────────────────────── session prep ───────────────────────────── */

export interface SessionPrep {
  injuries: Injury[];
  latestNote: Note | null;
  goal: { id: string; title: string; targetDate: string | null } | null;
  lastWorkout: { id: string; performedOn: string; sets: number } | null;
  tags: TagRow[];
}

/**
 * What to know before this client walks in: what hurts, what was said last
 * time, what they are working towards, how the last workout went.
 */
export async function sessionPrep(db: Database, clientId: string): Promise<SessionPrep> {
  const [injuries, note, goal, last, tags] = await Promise.all([
    currentInjuries(db, clientId),
    latestNote(db, clientId),
    db.selectOne<{ id: string; title: string; targetDate: string | null }>(
      `SELECT id, title, target_date AS targetDate FROM client_goals
        WHERE client_id = ? AND deleted_at IS NULL AND status = 'active'
        ORDER BY target_date IS NULL, target_date, created_at LIMIT 1`, [clientId]),
    db.selectOne<{ id: string; performedOn: string; sets: number }>(
      `SELECT w.id, w.performed_on AS performedOn,
              (SELECT count(*) FROM set_logs s WHERE s.workout_session_id = w.id
                 AND s.completed = 1 AND coalesce(s.is_warmup, 0) = 0) AS sets
         FROM workout_sessions w
        WHERE w.client_id = ? AND w.deleted_at IS NULL AND w.status = 'completed'
        ORDER BY w.performed_on DESC, w.created_at DESC LIMIT 1`, [clientId]),
    clientTags(db, clientId),
  ]);
  return { injuries, latestNote: note, goal, lastWorkout: last, tags };
}

/** True when the prep card has anything worth showing. */
export function hasPrep(p: SessionPrep): boolean {
  return p.injuries.length > 0 || p.latestNote !== null || p.goal !== null || p.lastWorkout !== null;
}

/** Whether a tag name is already used (names are unique, ignoring case). */
export function tagNameTaken(tags: TagRow[], name: string, exceptId?: string): boolean {
  const wanted = name.trim().toLocaleLowerCase();
  return tags.some((t) => t.id !== exceptId && t.name.trim().toLocaleLowerCase() === wanted);
}
