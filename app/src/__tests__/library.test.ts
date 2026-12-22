import { MemoryDatabase } from './support';
import { EXERCISE_LIBRARY, PATTERN_LABEL, TEMPLATES } from '@/features/library';
import { COMMON_ZONES, searchZones, zoneCity, zoneRegion } from '@/features/timezones';
import { copyTemplate, dayName, emptyProgram, getProgram } from '@/features/programs';
import { searchExercises } from '@/features/queries';
import { setActiveLanguage } from '@/i18n/active';
import { libraryAr, libraryMatch, shipped } from '@/i18n/library';
import { zonesAr } from '@/i18n/zones';

afterEach(() => setActiveLanguage('en', 'latn'));

/** Every word the shipped library can put on a screen. */
const words = new Set([
  ...Object.values(PATTERN_LABEL),
  ...EXERCISE_LIBRARY.flatMap(([name, , muscle, equipment]) => [name, muscle, equipment]),
  ...TEMPLATES.flatMap((t) => [
    t.name, t.summary, t.level, t.goal,
    ...t.days.flatMap((d) => [d.name, ...d.exercises.map((e) => e.notes ?? '')]),
  ]),
].filter(Boolean));

describe('the exercise library in Arabic', () => {
  it('has every exercise, muscle, movement and template, and nothing left over', () => {
    expect([...words].filter((w) => !Object.hasOwn(libraryAr, w))).toEqual([]);
    expect(Object.keys(libraryAr).filter((w) => !words.has(w))).toEqual([]);
    expect(Object.entries(libraryAr).filter(([, text]) => !/[\u0600-\u06ff]/.test(text))).toEqual([]);
  });

  it('gives no two exercises the same name', () => {
    const names = EXERCISE_LIBRARY.map(([name]) => libraryAr[name]!);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('translates only what ships, and only on an Arabic screen', () => {
    expect(shipped('Back Squat')).toBe('Back Squat');
    setActiveLanguage('ar', 'latn');
    expect(shipped('Back Squat')).toBe(libraryAr['Back Squat']);
    expect(shipped("Sam's Sled Medley")).toBe("Sam's Sled Medley");
    // A trainer may name an exercise anything, including this.
    expect(shipped('constructor')).toBe('constructor');
  });

  it('finds an exercise typed in either language, with or without its hamzas', () => {
    expect(libraryMatch('Back Squat', 'squat')).toBe(true);
    expect(libraryMatch('Back Squat', libraryAr['Back Squat']!)).toBe(true);
    expect(libraryMatch('Glutes', 'الارداف')).toBe(true);
    expect(libraryMatch('Glutes', 'squat')).toBe(false);
  });
});

describe('a programme started on an Arabic screen', () => {
  it('is written in Arabic, exercise names aside', async () => {
    const db = new MemoryDatabase();
    for (const [i, [name]] of EXERCISE_LIBRARY.entries()) {
      await db.execute(`INSERT INTO exercises (id, name, category) VALUES (?, ?, 'squat')`, [`e${i}`, name]);
    }
    setActiveLanguage('ar', 'latn');
    const template = TEMPLATES[0]!;
    const { id, skipped } = await copyTemplate(db, template);
    const doc = (await getProgram(db, id))!;
    expect(skipped).toEqual([]);
    expect(doc.name).toBe(libraryAr[template.name]);
    const day = doc.blocks[0]!.days[0]!;
    expect(day.name).toBe(libraryAr[template.days[0]!.name]);
    // The name on a prescription stays the library's: it is matched, not read.
    expect(day.prescriptions[0]!.exercise_name).toBe(template.days[0]!.exercises[0]!.name);
    expect((await searchExercises(db, 'سكوات')).map((e) => e.name)).toContain('Back Squat');
    db.close();
    expect(emptyProgram().name).toMatch(/[\u0600-\u06ff]/);
    expect(dayName(1)).toBe('اليوم ب');
  });

  it('is written in English on an English one', () => {
    expect(dayName(1)).toBe('Day B');
    expect(dayName(40)).toBe('Day 41');
  });
});

describe('time zones in Arabic', () => {
  it('names every city offered before anything is typed', () => {
    expect([...COMMON_ZONES].filter((z) => !zonesAr[z])).toEqual([]);
    expect(Object.keys(zonesAr).filter((z) => !COMMON_ZONES.includes(z))).toEqual([]);
  });

  it('finds a city by either name', () => {
    setActiveLanguage('ar', 'latn');
    expect(searchZones('الرياض')[0]).toBe('Asia/Riyadh');
    expect(searchZones('dubai')[0]).toBe('Asia/Dubai');
    expect(zoneCity('Asia/Riyadh')).toBe('الرياض');
    expect(zoneRegion('Asia/Riyadh')).toBe('آسيا');
    // A city with no Arabic here keeps its own name.
    expect(zoneCity('America/Boise')).toBe('Boise');
  });
});
