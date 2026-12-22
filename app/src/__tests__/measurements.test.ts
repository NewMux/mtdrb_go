import { MemoryDatabase } from './support';
import { siteLabel } from '@/features/goals';
import {
  bodyReadings, correctReading, deleteReading, parseBodyWeight, parseSite, siteKey, siteSeries, sitesOf,
} from '@/features/measurements';
import { recordBiometrics } from '@/features/actions';
import type { TKey } from '@/i18n';
import { parseDay } from '@/lib/day';
import { pending } from '@/sync/outbox';

const arabic: Record<string, string> = { 'goals.sites.waist': 'الخصر' };
const t = (key: TKey) => arabic[key] ?? key;

describe('places on the body', () => {
  it('stores one name however it was typed', () => {
    expect(siteKey('  Left   Calf ', t)).toBe('left calf');
    expect(siteKey('WAIST', t)).toBe('waist');
    expect(siteKey('الخصر', t)).toBe('waist');
    expect(siteKey('   ', t)).toBeNull();
    expect(siteKey('x'.repeat(41), t)).toBeNull();
    expect(siteLabel('left calf', t)).toBe('Left calf');
    expect(siteLabel('waist', t)).toBe('الخصر');
  });

  it('refuses a length the server would', () => {
    expect(parseSite('82.5')).toBe(825);
    expect(parseSite('300')).toBe(3000);
    expect(parseSite('301')).toBeNull();
    expect(parseSite('0')).toBeNull();
    expect(parseSite('abc')).toBeNull();
  });

  it('refuses a weight no person has', () => {
    expect(parseBodyWeight('82.4', 'kg')).toBe(82_400);
    expect(parseBodyWeight('180', 'lb')).toBe(81_647);
    expect(parseBodyWeight('0', 'kg')).toBeNull();
    expect(parseBodyWeight('8240000', 'kg')).toBeNull();
  });
});

describe('measurements', () => {
  let db: MemoryDatabase;
  beforeEach(() => { db = new MemoryDatabase(); });
  afterEach(() => { db.close(); });
  const record = (day: string, circumferences: Record<string, number>) => recordBiometrics(db, 'c1', { measuredOn: parseDay(day), circumferences });

  it('charts each place from its first reading', async () => {
    await record('2026-03-01', { waist: 900, neck: 380 });
    await record('2026-01-01', { waist: 950 });
    const readings = await bodyReadings(db, 'c1');
    expect(siteSeries(readings)).toEqual([
      { site: 'waist', points: [{ on: '2026-01-01', mm: 950 }, { on: '2026-03-01', mm: 900 }], latest: 900, change: -50 },
      { site: 'neck', points: [{ on: '2026-03-01', mm: 380 }], latest: 380, change: null },
    ]);
    expect(sitesOf(readings)).toEqual(['waist', 'hips', 'chest', 'arm', 'thigh', 'neck']);
  });

  it('replaces a wrong reading, and tells the server both halves', async () => {
    const wrong = await record('2026-01-01', { waist: 1950 });
    await correctReading(db, 'c1', wrong, { measuredOn: parseDay('2026-01-01'), circumferences: { waist: 950 } });
    const [only, ...rest] = await bodyReadings(db, 'c1');
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ measuredOn: '2026-01-01', circumferences: { waist: 950 } });
    const ops = (await pending(db)).slice(1);
    expect(ops.map((o) => o.type)).toEqual(['biometrics.delete', 'biometrics.record']);
    expect(ops[0]!.data).toEqual({ id: wrong, client_id: 'c1' });

    await deleteReading(db, 'c1', only!.id);
    expect(await bodyReadings(db, 'c1')).toEqual([]);
  });
});
