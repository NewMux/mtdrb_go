/**
 * Progress photos.
 *
 * A stored photo is a synced row: which client, which pose, which day, and
 * the id of its file. The picture itself is never kept on the device; its
 * address is asked for when it is looked at.
 *
 * Taking one is different from every other write in the app. An outbox
 * operation is a line of JSON, and a photograph is megabytes that must go to
 * storage first, so photos have a queue of their own: the picture is copied
 * somewhere safe, sent when there is signal, tried again until it lands, and
 * deleted from the device once it has.
 */

import type { Database } from '@/db/types';
import { ApiError, NetworkError, type ApiClient } from '@/api/client';
import { newId } from '@/lib/id';
import { ACCEPTS, ImageError, imageType, plainFetch, putImage, type PickedImage } from './media';
import type { BodyReading } from './measurements';

export const POSES = ['front', 'side', 'back'] as const;
export type Pose = (typeof POSES)[number];

/** Where pictures wait on this device (src/lib/photo-files). */
export interface PhotoFiles {
  /** Copies a picture somewhere it will survive, and returns the name to find it by. */
  keep(id: string, uri: string, extension: string): Promise<string>;
  uri(name: string): string;
  drop(name: string): void;
  /** Every name held, so one no row mentions can be deleted. */
  list(): string[];
}

export interface ProgressPhoto {
  id: string;
  clientId: string;
  pose: Pose;
  takenOn: string;
  /** The stored file, once there is one. */
  mediaId: string | null;
  /** The copy still on this device, for one that has not uploaded. */
  file: string | null;
  state: 'stored' | 'waiting' | 'failed';
}

interface Row {
  id: string; clientId: string; pose: Pose; takenOn: string;
  mediaId: string | null; file: string | null; problem: string | null;
}

const toPhoto = ({ problem, ...r }: Row): ProgressPhoto => ({
  ...r, state: r.file === null ? 'stored' : problem ? 'failed' : 'waiting',
});

const ALL_PHOTOS = `
  SELECT id, client_id AS clientId, pose, taken_on AS takenOn, media_id AS mediaId, NULL AS file, NULL AS problem
    FROM progress_photos WHERE deleted_at IS NULL
  UNION ALL
  SELECT id, client_id, pose, taken_on, media_id, file, problem FROM photo_queue
   WHERE id NOT IN (SELECT id FROM progress_photos)`;

/** A client's photos, oldest first, with those still waiting to upload. */
export async function clientPhotos(db: Database, clientId: string): Promise<ProgressPhoto[]> {
  return (await db.select<Row>(`SELECT * FROM (${ALL_PHOTOS}) WHERE clientId = ? ORDER BY takenOn, id`, [clientId])).map(toPhoto);
}

export async function photoById(db: Database, id: string): Promise<ProgressPhoto | null> {
  const row = await db.selectOne<Row>(`SELECT * FROM (${ALL_PHOTOS}) WHERE id = ?`, [id]);
  return row ? toPhoto(row) : null;
}

/* ──────────────────────────── the queue ──────────────────────────── */

/** Photos being copied in, whose rows are not written yet: not strays. */
const arriving = new Set<string>();

/** Keeps a picture and queues it. Refuses here what the server would refuse later. */
export async function queuePhoto(
  db: Database, files: PhotoFiles,
  input: { clientId: string; pose: Pose; takenOn: string; image: PickedImage },
): Promise<string> {
  const type = imageType(input.image);
  if (!type || !ACCEPTS.progress_photo.types.includes(type)) throw new ImageError('type');
  const id = newId();
  arriving.add(id);
  try {
    const file = await files.keep(id, input.image.uri, type.split('/')[1]!);
    await db.execute(
      `INSERT INTO photo_queue (id, client_id, pose, taken_on, file, content_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, input.clientId, input.pose, input.takenOn, file, type, new Date().toISOString()],
    );
  } finally {
    arriving.delete(id);
  }
  return id;
}

export interface FailedPhoto { id: string; clientName: string; takenOn: string; problem: string }

/** Photos the server or the file itself refused, for the sync screen. */
export async function failedPhotos(db: Database): Promise<FailedPhoto[]> {
  return db.select<FailedPhoto>(
    `SELECT q.id, coalesce(c.full_name, '') AS clientName, q.taken_on AS takenOn, q.problem
       FROM photo_queue q LEFT JOIN clients c ON c.id = q.client_id
      WHERE q.problem IS NOT NULL ORDER BY q.created_at`,
  );
}

export async function photoCounts(db: Database): Promise<{ waiting: number; failed: number }> {
  const row = await db.selectOne<{ waiting: number; failed: number }>(
    `SELECT coalesce(sum(problem IS NULL), 0) AS waiting, coalesce(sum(problem IS NOT NULL), 0) AS failed FROM photo_queue`,
  );
  return row ?? { waiting: 0, failed: 0 };
}

export async function retryPhoto(db: Database, id: string): Promise<void> {
  // From the beginning: the address it was given may be the thing that was wrong.
  await db.execute('UPDATE photo_queue SET problem = NULL, media_id = NULL WHERE id = ?', [id]);
}

/**
 * Lets go of a photo that has not been filed, and its picture.
 *
 * One whose picture did reach storage, and whose filing then failed or was
 * never answered, is taken out of there too, so that needs the server: else a
 * photo the trainer deleted would sit in storage, or come back at the next sync.
 */
export async function discardPhoto(db: Database, api: ApiClient, files: PhotoFiles, id: string): Promise<void> {
  const row = await db.selectOne<{ file: string; media_id: string | null }>('SELECT file, media_id FROM photo_queue WHERE id = ?', [id]);
  if (row?.media_id) await deleteUnlessGone(api, `/v1/media/${row.media_id}`);
  await db.execute('DELETE FROM photo_queue WHERE id = ?', [id]);
  if (row) files.drop(row.file);
}

/** Deletes pictures no queued photo needs: the client erased, the practice signed out. */
export async function sweepPhotoFiles(db: Database, files: PhotoFiles): Promise<void> {
  // Looked at together, before anything is awaited: a photo taken while a sync
  // tidies up is either still arriving or already has its row.
  const names = files.list().filter((name) => !arriving.has(name.split('.')[0]!));
  if (names.length === 0) return;
  const kept = new Set((await db.select<{ file: string }>('SELECT file FROM photo_queue')).map((r) => r.file));
  for (const name of names) if (!kept.has(name)) files.drop(name);
}

async function deleteUnlessGone(api: ApiClient, path: string): Promise<void> {
  try {
    await api.delete(path);
  } catch (cause) {
    if (!(cause instanceof ApiError && cause.status === 404)) throw cause;
  }
}

interface Queued { id: string; client_id: string; pose: Pose; taken_on: string; file: string; content_type: string; media_id: string | null }

const uploading = new WeakMap<Database, Promise<number>>();

/**
 * Sends what is waiting and returns how many landed.
 *
 * One run at a time: a sync that starts while the last is still pushing a
 * picture up a slow connection joins it, rather than sending it twice.
 */
export function uploadPhotos(
  db: Database, api: ApiClient, files: PhotoFiles, fetchImpl: typeof fetch = plainFetch,
): Promise<number> {
  const running = uploading.get(db);
  if (running) return running;
  const run = drain(db, api, files, fetchImpl).finally(() => { uploading.delete(db); });
  uploading.set(db, run);
  return run;
}

async function drain(db: Database, api: ApiClient, files: PhotoFiles, fetchImpl: typeof fetch): Promise<number> {
  // One for a client the server has not been told about waits its turn: it
  // would be answered "no such client".
  const queue = await db.select<Queued>(
    `SELECT id, client_id, pose, taken_on, file, content_type, media_id FROM photo_queue q
      WHERE problem IS NULL
        AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.type = 'client.create' AND json_extract(o.data, '$.id') = q.client_id)
      ORDER BY created_at, id`,
  );
  let landed = 0;
  for (const photo of queue) {
    try {
      let mediaId = photo.media_id;
      if (!mediaId) {
        mediaId = await putImage(api, 'progress_photo', { uri: files.uri(photo.file), mimeType: photo.content_type },
          { clientId: photo.client_id, fetchImpl });
        // Remembered, so a connection lost before the next line does not
        // send the picture again.
        await db.execute('UPDATE photo_queue SET media_id = ? WHERE id = ?', [mediaId, photo.id]);
      }
      // Its pose or day may have been corrected while it was going up.
      const now = await db.selectOne<Queued>('SELECT * FROM photo_queue WHERE id = ?', [photo.id]);
      if (!now) {
        // Discarded meanwhile, and what was sent goes too.
        await api.delete(`/v1/media/${mediaId}`).catch(() => undefined);
        continue;
      }
      const answer = await api.post<{ pose?: Pose; taken_on?: string } | undefined>(`/v1/clients/${photo.client_id}/photos`, {
        id: photo.id, media_id: mediaId, pose: now.pose, taken_on: now.taken_on,
      });
      // The answer says how it is filed, which for a retry is how the first
      // try filed it. Whatever the trainer has done since is made true of it.
      let filed = { pose: answer?.pose ?? now.pose, taken_on: answer?.taken_on ?? now.taken_on };
      let latest = await db.selectOne<Queued>('SELECT * FROM photo_queue WHERE id = ?', [photo.id]);
      while (latest && (latest.pose !== filed.pose || latest.taken_on !== filed.taken_on)) {
        filed = { pose: latest.pose, taken_on: latest.taken_on };
        await api.patch(`/v1/clients/${photo.client_id}/photos/${photo.id}`, filed);
        latest = await db.selectOne<Queued>('SELECT * FROM photo_queue WHERE id = ?', [photo.id]);
      }
      if (!latest) {
        await api.delete(`/v1/media/${mediaId}`).catch(() => undefined);
        continue;
      }
      const at = new Date().toISOString();
      await db.transaction(async () => {
        // Only if it is still wanted: the practice may have signed out, or
        // the client been erased, while this was in the air.
        await db.execute(
          `INSERT INTO progress_photos (id, client_id, media_id, pose, taken_on, created_at, updated_at)
           SELECT id, client_id, ?, pose, taken_on, ?, ? FROM photo_queue WHERE id = ?
           ON CONFLICT (id) DO NOTHING`,
          [mediaId, at, at, photo.id],
        );
        await db.execute('DELETE FROM photo_queue WHERE id = ?', [photo.id]);
      });
      files.drop(photo.file);
      landed++;
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'upload_incomplete') {
        // Storage does not have it after all. Sent again next time.
        await db.execute('UPDATE photo_queue SET media_id = NULL WHERE id = ?', [photo.id]);
        continue;
      }
      const problem = problemOf(cause);
      // No signal, a server in trouble, a lapsed plan: the rest would fare no better.
      if (!problem) break;
      await db.execute('UPDATE photo_queue SET problem = ? WHERE id = ?', [problem, photo.id]);
    }
  }
  await sweepPhotoFiles(db, files);
  return landed;
}

/** What to tell the trainer, or null for a failure worth simply trying again. */
function problemOf(cause: unknown): string | null {
  if (cause instanceof NetworkError) return null;
  if (cause instanceof ImageError) return cause.problem === 'upload' ? null : cause.problem;
  if (cause instanceof ApiError) {
    if (cause.status === 404) return 'client';
    return [400, 409, 413, 422].includes(cause.status) ? 'refused' : null;
  }
  // The picture itself could not be read back.
  return 'file';
}

/* ──────────────────────── correcting, deleting ───────────────────── */

/** Moves a photo to another pose or day. One already stored needs the server. */
export async function correctPhoto(db: Database, api: ApiClient, id: string, to: { pose: Pose; takenOn: string }): Promise<void> {
  // Read now: it may have uploaded since the screen drew it.
  const photo = await photoById(db, id);
  if (!photo) return;
  if (photo.state === 'stored') {
    await api.patch(`/v1/clients/${photo.clientId}/photos/${photo.id}`, { pose: to.pose, taken_on: to.takenOn });
    await db.execute('UPDATE progress_photos SET pose = ?, taken_on = ? WHERE id = ?', [to.pose, to.takenOn, photo.id]);
  } else {
    await db.execute('UPDATE photo_queue SET pose = ?, taken_on = ? WHERE id = ?', [to.pose, to.takenOn, photo.id]);
  }
}

/**
 * Deletes a photo everywhere. A stored one needs the server: saying "deleted"
 * while the picture sat in storage until the next signal would not be true.
 */
export async function deletePhoto(db: Database, api: ApiClient, files: PhotoFiles, id: string): Promise<void> {
  const photo = await photoById(db, id);
  if (!photo) return;
  if (photo.state !== 'stored') return discardPhoto(db, api, files, photo.id);
  // Not there means another device got to it first.
  await deleteUnlessGone(api, `/v1/clients/${photo.clientId}/photos/${photo.id}`);
  await db.execute('DELETE FROM progress_photos WHERE id = ?', [photo.id]);
}

/* ───────────────────────────── comparing ─────────────────────────── */

/** The pose with the most to compare, for the screen to open on. */
export function busiestPose(photos: ProgressPhoto[]): Pose {
  const count = (pose: Pose) => photos.filter((p) => p.pose === pose).length;
  return POSES.reduce((best, pose) => (count(pose) > count(best) ? pose : best), POSES[0]);
}

/** The stop on a slider of `stops` nearest to a finger `fraction` of the way along. */
export function nearestStop(fraction: number, stops: number): number {
  return Math.max(0, Math.min(stops - 1, Math.round(fraction * (stops - 1))));
}

/**
 * The pair after one end of the slider moves. The ends never meet or cross:
 * comparing a photo with itself, or the later with the earlier, says nothing.
 */
export function movePair(pair: readonly [number, number], end: 0 | 1, stop: number, stops: number): [number, number] {
  return end === 0
    ? [Math.max(0, Math.min(stop, pair[1] - 1)), pair[1]]
    : [pair[0], Math.min(stops - 1, Math.max(stop, pair[0] + 1))];
}

export interface BodyChange { metric: 'body_weight' | 'body_fat' | 'circumference'; site: string | null; from: number; to: number }

/** How far from a photo's day a measurement may be and still describe it. */
const NEAR_DAYS = 14;

/**
 * What the tape and the scale say about the same two days: each measure's
 * reading nearest to either photo, where there is one within a fortnight of
 * both and it is not the same reading twice.
 */
export function changesBetween(readings: BodyReading[], from: string, to: string): BodyChange[] {
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  const nearest = (on: string, value: (r: BodyReading) => number | null) => readings
    .filter((r) => value(r) !== null && days(r.measuredOn, on) <= NEAR_DAYS)
    .reduce<BodyReading | null>((best, r) => (best === null || days(r.measuredOn, on) < days(best.measuredOn, on) ? r : best), null);
  const sites = [...new Set(readings.flatMap((r) => Object.keys(r.circumferences)))];
  const measures: [BodyChange['metric'], string | null, (r: BodyReading) => number | null][] = [
    ['body_weight', null, (r) => r.weightGrams],
    ['body_fat', null, (r) => r.bodyFatBP],
    ...sites.map((s): [BodyChange['metric'], string, (r: BodyReading) => number | null] => ['circumference', s, (r) => r.circumferences[s] ?? null]),
  ];
  return measures.flatMap(([metric, site, value]) => {
    const a = nearest(from, value);
    const b = nearest(to, value);
    return a && b && a !== b ? [{ metric, site, from: value(a)!, to: value(b)! }] : [];
  });
}
