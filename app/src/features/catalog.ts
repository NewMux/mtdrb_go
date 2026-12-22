/**
 * The practice's places and price list, read from the local mirror.
 *
 * Both are changed online (a location's name must be unique, an offer is
 * priced in the ledger's currency — the server checks both) and read offline:
 * the calendar colours by place and the sell screen starts from an offer in a
 * gym with no signal.
 */

import type { ApiClient } from '@/api/client';
import type { PackageOffer, PackageOfferInput } from '@/api/account';
import type { Database } from '@/db/types';
import { addLocalDays, localDay } from '@/lib/day';
import { newId } from '@/lib/id';

export type LocationKind = 'studio' | 'gym' | 'outdoor' | 'client_home' | 'online';

export interface LocalLocation {
  id: string;
  name: string;
  kind: LocationKind;
  address: string;
  region: string;
  colour: string | null;
  isPrimary: boolean;
  archived: boolean;
  /** Sessions booked here from today on. */
  upcoming: number;
}

export async function listLocations(db: Database, includeArchived = false): Promise<LocalLocation[]> {
  const rows = await db.select<Omit<LocalLocation, 'isPrimary' | 'archived'> & { isPrimary: number; archived: number }>(
    `SELECT l.id, l.name, coalesce(l.kind, 'studio') AS kind, coalesce(l.address, '') AS address,
            coalesce(l.region, '') AS region, l.colour,
            coalesce(l.is_primary, 0) AS isPrimary, l.archived_at IS NOT NULL AS archived,
            (SELECT count(*) FROM sessions s
              WHERE s.location_id = l.id AND s.status != 'cancelled' AND s.starts_at >= ?) AS upcoming
       FROM locations l
      WHERE ? OR l.archived_at IS NULL
      ORDER BY l.archived_at IS NOT NULL, coalesce(l.is_primary, 0) DESC, lower(l.name)`,
    [new Date(new Date().setHours(0, 0, 0, 0)).toISOString(), includeArchived ? 1 : 0],
  );
  return rows.map((r) => ({ ...r, isPrimary: Boolean(r.isPrimary), archived: Boolean(r.archived) }));
}

export type OfferKind = 'session_pack' | 'monthly_coaching' | 'online_coaching' | 'semi_private';
export type Cycle = 'one_off' | 'weekly' | 'monthly' | 'annual';

export interface LocalOffer {
  id: string;
  name: string;
  description: string;
  kind: OfferKind;
  credits: number | null;
  priceMinor: number;
  currency: string;
  priceIncludesVat: boolean;
  validityDays: number | null;
  cycle: Cycle;
  /** The kind of session it is meant for, shown on the price list. */
  sessionTypeId: string | null;
  sessionTypeName: string | null;
  archived: boolean;
}

export async function listOffers(db: Database, includeArchived = false): Promise<LocalOffer[]> {
  const rows = await db.select<Omit<LocalOffer, 'priceIncludesVat' | 'archived'> & { priceIncludesVat: number; archived: number }>(
    `SELECT o.id, o.name, coalesce(o.description, '') AS description, coalesce(o.kind, 'session_pack') AS kind,
            o.credits, coalesce(o.price_minor, 0) AS priceMinor, coalesce(o.currency, '') AS currency,
            coalesce(o.price_includes_vat, 1) AS priceIncludesVat, o.validity_days AS validityDays,
            coalesce(o.cycle, 'one_off') AS cycle, o.session_type_id AS sessionTypeId, t.name AS sessionTypeName,
            o.archived_at IS NOT NULL AS archived
       FROM package_offers o LEFT JOIN session_types t ON t.id = o.session_type_id
      WHERE ? OR o.archived_at IS NULL
      ORDER BY o.archived_at IS NOT NULL, coalesce(o.sort_order, 0), o.price_minor, lower(o.name)`,
    [includeArchived ? 1 : 0],
  );
  return rows.map((r) => ({ ...r, priceIncludesVat: Boolean(r.priceIncludesVat), archived: Boolean(r.archived) }));
}

/** The date an offer's credits run out if sold today, as YYYY-MM-DD. */
export function expiryFor(offer: Pick<LocalOffer, 'validityDays'>, soldOn: Date = new Date()): string | null {
  if (!offer.validityDays) return null;
  return localDay(addLocalDays(soldOn, offer.validityDays));
}

/**
 * What a client is charged for an offer. One quoted "plus VAT" by a practice
 * registered for it has the tax put on here: the prices on an invoice include
 * VAT and it is split back out at issue, so leaving it off would have the
 * trainer pay it out of their own pocket.
 */
export function chargedMinor(
  offer: Pick<LocalOffer, 'priceMinor' | 'priceIncludesVat'>, practice: { vatRegistered: boolean; vatRateBp: number } | null,
): number {
  if (offer.priceIncludesVat || !practice?.vatRegistered) return offer.priceMinor;
  return offer.priceMinor + Math.round((offer.priceMinor * practice.vatRateBp) / 10_000);
}

/** What the sell screen can sell: a number of sessions, held until trained. */
export function sellable(offers: readonly LocalOffer[]): LocalOffer[] {
  return offers.filter((o) => !o.archived && (o.credits ?? 0) > 0);
}

export interface OfferTerms {
  id?: string;
  name: string;
  kind: OfferKind;
  credits: number;
  priceMinor: number;
  validityDays: number | null;
  sessionTypeId: string | null;
}

/**
 * Saves an offer through the server, or — in the demo, which has none — on
 * this device alone. Selling is what must work from the price list on the
 * floor; setting prices is desk work, and the server is the one that knows
 * the practice's currency.
 */
export async function saveOffer(db: Database, api: ApiClient | null, offer: OfferTerms): Promise<void> {
  const body: PackageOfferInput = {
    name: offer.name.trim(), kind: offer.kind, credits: offer.credits, price_minor: offer.priceMinor,
    // "Never expires" and "any kind" are said outright: a missing field means
    // "leave it as it was".
    ...(offer.validityDays ? { validity_days: offer.validityDays } : offer.id ? { clear_validity: true } : {}),
    ...(offer.sessionTypeId ? { session_type_id: offer.sessionTypeId } : offer.id ? { clear_session_type: true } : {}),
  };
  if (!offer.id) {
    // As the practice quotes its prices everywhere else.
    const quoted = await db.selectOne<{ v: number | null }>('SELECT prices_include_vat AS v FROM settings LIMIT 1');
    body.price_includes_vat = (quoted?.v ?? 1) !== 0;
  }
  if (api) {
    const saved = offer.id
      ? await api.patch<PackageOffer>(`/v1/package-offers/${offer.id}`, body)
      : await api.post<PackageOffer>('/v1/package-offers', body, newId());
    await mirrorOffer(db, saved);
    return;
  }
  const id = offer.id ?? newId();
  await db.execute(
    `INSERT INTO package_offers (id, name, description, kind, credits, price_minor, currency, price_includes_vat,
       validity_days, cycle, session_type_id, sort_order, updated_at)
     VALUES (?, ?, '', ?, ?, ?, (SELECT currency FROM settings LIMIT 1), ?, ?, 'one_off', ?, 0, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, credits = excluded.credits,
       price_minor = excluded.price_minor, validity_days = excluded.validity_days,
       session_type_id = excluded.session_type_id, updated_at = excluded.updated_at`,
    [id, body.name, offer.kind, offer.credits, offer.priceMinor, body.price_includes_vat === false ? 0 : 1, offer.validityDays, offer.sessionTypeId, new Date().toISOString()],
  );
}

/** Takes an offer off the price list, or puts it back. What was sold stays sold. */
export async function archiveOffer(db: Database, api: ApiClient | null, id: string, archived: boolean): Promise<void> {
  if (api) {
    await mirrorOffer(db, await api.post<PackageOffer>(`/v1/package-offers/${id}/${archived ? 'archive' : 'restore'}`, {}));
    return;
  }
  await db.execute('UPDATE package_offers SET archived_at = ? WHERE id = ?', [archived ? new Date().toISOString() : null, id]);
}

/** Keeps the answer, so the list is right before the next sync brings it. */
async function mirrorOffer(db: Database, o: PackageOffer): Promise<void> {
  await db.execute(
    `INSERT OR REPLACE INTO package_offers (id, name, description, kind, credits, price_minor, currency,
       price_includes_vat, validity_days, cycle, session_type_id, sort_order, archived_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [o.id, o.name, o.description, o.kind, o.credits ?? null, o.price_minor, o.currency, o.price_includes_vat ? 1 : 0,
      o.validity_days ?? null, o.cycle, o.session_type_id ?? null, o.sort_order, o.archived_at ?? null, new Date().toISOString()],
  );
}
