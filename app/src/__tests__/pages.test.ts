import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { suggestTitle, type GoalKind, type GoalMetric } from '@/features/goals';
import { measureChange, measureName, setText, volumeText, type ReportMeasurement } from '@/features/shares';
import { i18nFor, speaking } from '@/i18n';
import { setActiveLanguage } from '@/i18n/active';
import { libraryAr } from '@/i18n/library';
import type { Locale } from '@/i18n/plural';
import { parseDay } from '@/lib/day';
import { dateText, load, money } from '@/ui/format';

/**
 * The pages a client opens are written by the server, in the client's
 * language. Its tests read the same files (internal/shares/arabic_test.go),
 * so an amount, a date or an exercise is the same words on the page as here.
 */
type Units = 'kg' | 'lb';
interface Vectors {
  money: { minor: number; currency: string; want: string }[];
  days: Record<string, string>;
  months: Record<string, string>;
  loads: { grams: number; units: Units; want: string }[];
  volumes: { grams: number; units: Units; want: string }[];
  sets: { reps: number | null; load_grams: number | null; units: Units; want: string }[];
  changes: (ReportMeasurement & { units: Units; name: string; want: string })[];
  goals: {
    kind: GoalKind; metric: GoalMetric; start?: number | null; target: number | null; exercise?: string; site?: string;
    distance_metres?: number; custom_unit?: string; en: string; ar: string;
  }[];
}

const root = join(__dirname, '../../../internal');
const read = <V,>(path: string): V => JSON.parse(readFileSync(join(root, path), 'utf8')) as V;

const v = read<Vectors>('shares/testdata/arabic.json');
const ar = i18nFor('ar', 'latn');

/** What the app says, in the shape of the file. */
function said(): Omit<Vectors, 'about'> {
  const title = (locale: Locale, g: Vectors['goals'][number]) => speaking(locale, ({ t }) => suggestTitle(t, {
    kind: g.kind, metric: g.metric, baselineValue: g.start ?? null, targetValue: g.target, site: g.site ?? null,
    distanceMetres: g.distance_metres ?? null, customUnit: g.custom_unit ?? '', exerciseName: g.exercise ?? null,
  }, 'kg'));
  return {
    money: v.money.map((m) => ({ ...m, want: money(m.minor, m.currency) })),
    days: Object.fromEntries(Object.keys(v.days).map((d) => [d, dateText(parseDay(d), { day: 'numeric', month: 'long', year: 'numeric' })])),
    months: Object.fromEntries(Object.keys(v.months).map((m) => [m, ar.date(`${m}-01`, 'month')])),
    loads: v.loads.map((l) => ({ ...l, want: load(l.grams, l.units) })),
    volumes: v.volumes.map((l) => ({ ...l, want: volumeText(l.grams, l.units, ar) })),
    sets: v.sets.map((s) => ({ ...s, want: setText(s, s.units, ar) })),
    changes: v.changes.map((c) => ({ ...c, name: measureName(c, ar), want: measureChange(c, c.units, ar)! })),
    goals: v.goals.map((g) => ({ ...g, en: title('en', g), ar: title('ar', g) })),
  };
}

describe('the pages a client opens, in Arabic', () => {
  beforeAll(() => setActiveLanguage('ar', 'latn'));
  afterAll(() => setActiveLanguage('en', 'latn'));

  it('say figures, dates and goals as the app does', () => {
    expect(v).toMatchObject(said());
  });

  it('name the exercise library as the app does', () => {
    expect(read('platform/pagelang/library_ar.json')).toEqual(libraryAr);
  });
});
