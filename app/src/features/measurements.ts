/**
 * The tape measure and the scale over time.
 *
 * A place on the body is one of five the app names (SITES), or one the
 * trainer names. A trainer's own is stored lower-cased and single-spaced, as
 * the server does (internal/crm/biometrics.go siteKey), so "Left Calf" typed
 * on two days is one line on one chart.
 */

import type { Database } from '@/db/types';
import { enqueue } from '@/sync/outbox';
import { newId } from '@/lib/id';
import type { TKey } from '@/i18n';
import { parseCentimetres, parseLoad } from '@/ui/format';
import { putReading, type ReadingInput } from './actions';
import { SITES } from './goals';

/** The server's limits. */
export const MAX_SITE_NAME = 40;
const MAX_MILLIMETRES = 3000;

/** The stored name for a place, or null for no name at all. A standard one typed in any language is that one. */
export function siteKey(name: string, t: (key: TKey) => string): string | null {
  const key = name.trim().split(/\s+/).join(' ').toLowerCase();
  if (key === '' || [...key].length > MAX_SITE_NAME) return null;
  return SITES.find((s) => s === key || t(`goals.sites.${s}`).toLowerCase() === key) ?? key;
}

/** What was typed for a place, in millimetres; null when it is not a length a body has. */
export function parseSite(text: string): number | null {
  const mm = parseCentimetres(text);
  return mm !== null && mm >= 1 && mm <= MAX_MILLIMETRES ? mm : null;
}

/** A body weight typed in the trainer's units, in grams; null when it is not one a person has. */
export function parseBodyWeight(text: string, units: 'kg' | 'lb'): number | null {
  const grams = parseLoad(text, units);
  return grams !== null && grams > 0 && grams <= 1_000_000 ? grams : null;
}

export interface BodyReading {
  id: string;
  measuredOn: string;
  weightGrams: number | null;
  bodyFatBP: number | null;
  circumferences: Record<string, number>;
  notes: string;
}

function parseSites(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    return Object.fromEntries(Object.entries(value ?? {}).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0));
  } catch {
    return {};
  }
}

/** Every reading of a client, oldest first. */
export async function bodyReadings(db: Database, clientId: string): Promise<BodyReading[]> {
  const rows = await db.select<Omit<BodyReading, 'circumferences'> & { sites: string | null }>(
    `SELECT id, measured_on AS measuredOn, weight_grams AS weightGrams, body_fat_bp AS bodyFatBP,
            circumferences AS sites, coalesce(notes, '') AS notes
       FROM biometric_entries WHERE client_id = ? AND deleted_at IS NULL ORDER BY measured_on, id`,
    [clientId],
  );
  return rows.map(({ sites, ...r }) => ({ ...r, circumferences: parseSites(sites) }));
}

export interface SiteSeries {
  site: string;
  points: { on: string; mm: number }[];
  latest: number;
  /** Since the first reading; null with only one. */
  change: number | null;
}

/** The places measured, the app's five first, each with its history. */
export function siteSeries(readings: BodyReading[]): SiteSeries[] {
  return sitesOf(readings).filter((site) => readings.some((r) => r.circumferences[site])).map((site) => {
    const points = readings.flatMap((r) => (r.circumferences[site] ? [{ on: r.measuredOn, mm: r.circumferences[site] }] : []));
    const latest = points.at(-1)!.mm;
    return { site, points, latest, change: points.length > 1 ? latest - points[0]!.mm : null };
  });
}

/** The places to offer: the app's five, then the client's own by name. */
export function sitesOf(readings: BodyReading[]): string[] {
  const standard: readonly string[] = SITES;
  const own = new Set(readings.flatMap((r) => Object.keys(r.circumferences)).filter((s) => !standard.includes(s)));
  return [...standard, ...[...own].sort()];
}

async function putRemoval(db: Database, clientId: string, entryId: string): Promise<void> {
  const at = new Date();
  await db.execute('UPDATE biometric_entries SET deleted_at = ? WHERE id = ?', [at.toISOString(), entryId]);
  await enqueue(db, newId(), 'biometrics.delete', { id: entryId, client_id: clientId }, at);
}

export async function deleteReading(db: Database, clientId: string, entryId: string): Promise<void> {
  await db.transaction(() => putRemoval(db, clientId, entryId));
}

/** A reading is corrected by taking it away and recording the right one, together or not at all. */
export async function correctReading(db: Database, clientId: string, entryId: string, input: ReadingInput): Promise<void> {
  await db.transaction(async () => {
    await putRemoval(db, clientId, entryId);
    await putReading(db, newId(), clientId, input);
  });
}
