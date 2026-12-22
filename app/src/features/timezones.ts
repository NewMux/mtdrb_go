/**
 * Choosing a time zone by city.
 *
 * The practice's zone decides what "today" and "this month" mean in the
 * books, so it is picked from names the server will know, never typed.
 */

import { activeLanguage } from '@/i18n/active';
import { fold } from '@/i18n/library';
import { regionsAr, zonesAr } from '@/i18n/zones';

/**
 * The zones offered where the platform will not list its own (Hermes, on some
 * phones): the Gulf and the region first, then the cities our clients' trainers
 * are likely to work in.
 */
export const COMMON_ZONES = [
  'Asia/Dubai', 'Asia/Riyadh', 'Asia/Bahrain', 'Asia/Muscat', 'Asia/Qatar', 'Asia/Kuwait',
  'Africa/Cairo', 'Asia/Amman', 'Asia/Beirut', 'Asia/Baghdad', 'Africa/Casablanca', 'Africa/Tunis',
  'Europe/Istanbul', 'Europe/London', 'Europe/Dublin', 'Europe/Lisbon', 'Europe/Paris', 'Europe/Madrid',
  'Europe/Berlin', 'Europe/Rome', 'Europe/Amsterdam', 'Europe/Brussels', 'Europe/Zurich', 'Europe/Vienna',
  'Europe/Stockholm', 'Europe/Oslo', 'Europe/Copenhagen', 'Europe/Helsinki', 'Europe/Warsaw', 'Europe/Prague',
  'Europe/Athens', 'Europe/Bucharest', 'Europe/Kiev', 'Europe/Moscow', 'Asia/Karachi', 'Asia/Kolkata',
  'Asia/Dhaka', 'Asia/Colombo', 'Asia/Kathmandu', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Kuala_Lumpur',
  'Asia/Jakarta', 'Asia/Manila', 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul',
  'Australia/Perth', 'Australia/Adelaide', 'Australia/Brisbane', 'Australia/Sydney', 'Australia/Melbourne',
  'Pacific/Auckland', 'Africa/Lagos', 'Africa/Nairobi', 'Africa/Johannesburg', 'America/Halifax',
  'America/Toronto', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix',
  'America/Los_Angeles', 'America/Vancouver', 'America/Anchorage', 'Pacific/Honolulu', 'America/Mexico_City',
  'America/Bogota', 'America/Lima', 'America/Santiago', 'America/Sao_Paulo', 'America/Argentina/Buenos_Aires',
];

/** Every zone the device can name, the common ones first. */
export function allZones(): string[] {
  let platform: string[] = [];
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    platform = intl.supportedValuesOf?.('timeZone') ?? [];
  } catch {
    platform = [];
  }
  return [...new Set([...COMMON_ZONES, ...platform])];
}

/** "America/Argentina/Buenos_Aires" as people say it: "Buenos Aires". */
export function zoneCity(zone: string): string {
  if (activeLanguage().locale === 'ar' && zonesAr[zone]) return zonesAr[zone];
  return (zone.split('/').pop() ?? zone).replace(/_/g, ' ');
}

/** The part of the world it is in, "Asia", to tell two cities of one name apart. */
export function zoneRegion(zone: string): string {
  const region = zone.split('/')[0] ?? '';
  return activeLanguage().locale === 'ar' ? regionsAr[region] ?? region : region;
}

/** "GMT+3", as the zone stands on `at`; empty where the device cannot say. */
export function zoneOffset(zone: string, at: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/**
 * Zones matching what was typed, by city or region, in either language. With nothing typed, the
 * one in use, the device's own, then the common ones.
 */
export function searchZones(query: string, first: readonly (string | undefined)[] = [], limit = 40): string[] {
  const wanted = fold(query).replace(/\s+/g, ' ');
  if (!wanted) return [...new Set([...first.filter((z): z is string => !!z), ...COMMON_ZONES])].slice(0, limit);
  const starts = (z: string) => [z.split('/').pop() ?? z, zonesAr[z] ?? ''].some((name) => fold(name).startsWith(wanted));
  const matches = allZones().filter((z) => fold(z).includes(wanted) || fold(zonesAr[z] ?? '').includes(wanted));
  // A city that starts with what was typed before one that merely holds it.
  return matches
    .sort((a, b) => Number(starts(b)) - Number(starts(a)))
    .slice(0, limit);
}
