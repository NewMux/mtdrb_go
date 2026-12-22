import { describeRefusal } from '@/api/describe';
import { buildMessage, MESSAGE_KINDS } from '@/features/messages';
import { suggest } from '@/features/training';
import { ar } from '@/i18n/ar';
import { en } from '@/i18n/en';
import { i18nFor } from '@/i18n';
import { ltr, rightToLeft, setActiveLanguage } from '@/i18n/active';
import { resolveLanguage } from '@/i18n/language';
import { pluralCategory } from '@/i18n/plural';
import { centimetres, load, parseLoad, parseMoney, repRange, shortDate, unitLabel, withSign } from '@/ui/format';

describe('plural rules', () => {
  it('uses all six Arabic forms', () => {
    expect([0, 1, 2, 3, 10, 11, 99, 100, 101, 102, 103, 111].map((n) => pluralCategory('ar', n))).toEqual([
      'zero', 'one', 'two', 'few', 'few', 'many', 'many', 'other', 'other', 'other', 'few', 'many',
    ]);
    expect(pluralCategory('ar', 2.5)).toBe('other');
  });

  it('keeps English to one and other', () => {
    expect([0, 1, 2].map((n) => pluralCategory('en', n))).toEqual(['other', 'one', 'other']);
  });
});

describe('translation', () => {
  it('interpolates and picks the plural form for the count', () => {
    const { t } = i18nFor('en', 'latn');
    expect(t('today.greeting', { name: 'Sam' })).toBe('Hello Sam');
    expect(t('common.credits', { count: 1 })).toBe('1 credit');
    expect(t('common.credits', { count: 3 })).toBe('3 credits');

    const arabic = i18nFor('ar', 'latn');
    expect(arabic.t('common.sessions', { count: 2 })).toBe('جلستان');
    expect(arabic.t('common.sessions', { count: 11 })).toBe('11 جلسة');
  });

  it('writes counts in Arabic-Indic numerals when chosen', () => {
    const { t } = i18nFor('ar', 'arab');
    expect(t('common.sessions', { count: 5 })).toBe('٥ جلسات');
  });

  it('says how overdue an invoice is, in either language', () => {
    const today = new Date('2026-05-10T12:00:00Z');
    const english = i18nFor('en', 'latn');
    expect(english.due('2026-05-07', today)).toBe('3 days overdue');
    expect(english.due('2026-05-10', today)).toBe('due today');
    expect(english.due('2026-05-15', today)).toBe('due in 5 days');
    expect(english.due('2026-05-09', today)).toBe('1 day overdue');
    expect(english.due(null, today)).toBe('');
    expect(i18nFor('ar', 'latn').due('2026-05-08', today)).toBe('متأخرة يومين');
  });

  it('formats money in the currency\'s precision, in both scripts', () => {
    expect(i18nFor('en', 'latn').amount(50000, 'AED')).toBe('500.00');
    expect(i18nFor('en', 'latn').amount(12500, 'KWD')).toBe('12.500');
    expect(i18nFor('ar', 'arab').amount(50000, 'AED')).toBe('٥٠٠٫٠٠');
    expect(i18nFor('en', 'latn').money(50000, 'AED')).toContain('500.00');
  });
});

type Tree = { [key: string]: string | Tree };

function leaves(tree: Tree, prefix = ''): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.set(path, [value]);
    else if (typeof value.other === 'string') out.set(path, Object.values(value) as string[]);
    else for (const [k, v] of leaves(value, path)) out.set(k, v);
  }
  return out;
}

const placeholders = (texts: string[]) =>
  [...new Set(texts.flatMap((text) => text.match(/\{\w+\}/g) ?? []))].sort();

describe('the Arabic dictionary', () => {
  it('uses the same placeholders as English for every key', () => {
    const english = leaves(en as unknown as Tree);
    const arabic = leaves(ar as unknown as Tree);
    const mismatched: string[] = [];
    for (const [key, texts] of english) {
      const other = arabic.get(key);
      if (!other) { mismatched.push(`${key}: missing`); continue; }
      // A plural form may drop {count} ("جلستان" is two sessions), so Arabic
      // must use a subset of English's placeholders, never an invented one.
      const extra = placeholders(other).filter((p) => !placeholders(texts).includes(p));
      if (extra.length) mismatched.push(`${key}: ${extra.join(', ')}`);
    }
    expect(mismatched).toEqual([]);
  });

  it('has every key English has, and none it does not', () => {
    expect([...leaves(ar as unknown as Tree).keys()].sort()).toEqual([...leaves(en as unknown as Tree).keys()].sort());
  });

  it('is in Arabic, with all six forms of every count', () => {
    // The same in both languages: names, and what is written in Latin letters
    // on an Arabic form too.
    const same = new Set(['RPE', 'RPE {value}', 'English', 'CoachPulse', 'IBAN', 'SWIFT / BIC', 'PAR-Q', 'you@example.com']);
    const arabic = leaves(ar as unknown as Tree);
    const wrong: string[] = [];
    for (const [key, english] of leaves(en as unknown as Tree)) {
      const texts = arabic.get(key) ?? [];
      if (english.length > 1 && texts.length !== 6) wrong.push(`${key}: ${texts.length} of 6 forms`);
      for (const text of texts) {
        const words = /[A-Za-z]{2}/.test(english[0]!.replace(/\{\w+\}/g, ''));
        if (words && !/[\u0600-\u06ff]/.test(text) && !same.has(text)) wrong.push(`${key}: ${text}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('choosing a language', () => {
  it('follows the first of the phone\'s languages it speaks, until told otherwise', () => {
    expect(resolveLanguage('system', ['fr-FR', 'ar-SA', 'en-GB'])).toBe('ar');
    expect(resolveLanguage('system', ['en_US'])).toBe('en');
    expect(resolveLanguage('system', ['fr', null, undefined])).toBe('en');
    expect(resolveLanguage('en', ['ar-BH'])).toBe('en');
    expect(resolveLanguage('ar', ['en-GB'])).toBe('ar');
    expect(resolveLanguage('klingon', ['ar-BH'])).toBe('ar');
  });
});

describe('figures on an Arabic screen', () => {
  beforeEach(() => setActiveLanguage('ar', 'latn'));
  afterEach(() => setActiveLanguage('en', 'latn'));

  it('says units in Arabic and keeps the digits', () => {
    expect(load(82_500, 'kg')).toBe('82.5 كغ');
    expect(centimetres(805)).toBe('80.5 سم');
    expect(unitLabel('lb')).toBe('رطل');
  });

  it('keeps ranges, sets and minus signs in order', () => {
    expect(repRange(6, 8)).toBe('\u20666–8\u2069');
    expect(ltr('+973 3300 0000')).toBe('\u2066+973 3300 0000\u2069');
    expect(load(-500, 'kg')).toContain('\u2066-0.5\u2069');
    setActiveLanguage('en', 'latn');
    expect(ltr('6–8')).toBe('6–8');
  });

  it('runs a line from the right when Arabic follows a Latin name', () => {
    expect(rightToLeft('Dana Rivers · الأسبوع 4')).toBe('\u200FDana Rivers · الأسبوع 4');
    expect(rightToLeft('الأسبوع 4 · Dana Rivers')).toBe('الأسبوع 4 · Dana Rivers');
    expect(rightToLeft('Kept the lunges out.')).toBe('Kept the lunges out.');
    expect(rightToLeft('+973 3300 0000')).toBe('+973 3300 0000');
    expect(rightToLeft('صالحة 120 يومًا · 1-on-1')).toBe('صالحة 120 يومًا · \u20661-on-1\u2069');
    expect(rightToLeft('باع 10 Sessions اليوم')).toBe('باع \u206610 Sessions\u2069 اليوم');
    expect(rightToLeft('الفاتورة INV-2026-0006')).toBe('الفاتورة INV-2026-0006');
  });

  it('puts a sign before its figure and the unit after', () => {
    expect(withSign(-3, '3 كغ')).toBe('\u2066−3\u2069 كغ');
    expect(withSign(0.6, '0.6%')).toBe('\u2066+0.6%\u2069');
    expect(withSign(0, '3 كغ')).toBe('3 كغ');
  });

  it('keeps a day with its month after a Latin name', () => {
    expect(rightToLeft('Fuel · 2 ديسمبر')).toBe('\u200FFuel · \u200F2 ديسمبر');
    expect(rightToLeft('07:00 · 1-on-1')).toBe('07:00 · 1-on-1');
  });

  it('writes Gregorian dates with the month names of the Gulf', () => {
    expect(shortDate('2026-01-05')).toContain('يناير');
    expect(shortDate('2026-01-05')).toMatch(/\b5\b/);
  });

  it('reads what an Arabic keypad types', () => {
    expect(parseLoad('٨٢٫٥')).toBe(82_500);
    expect(parseMoney('١٢٫٥٠٠', 'BHD')).toBe(12_500);
  });

  it('gives a reason for a suggested load in the trainer\'s language', () => {
    const previous = [{ loadGrams: 60_000, reps: 8, completed: 1 }];
    for (const opts of [{ previous, repsMax: 8 }, { previous, repsMax: 12 }, { previous }, { previous: [], targetLoadGrams: 60_000 }]) {
      expect(suggest({ ...opts, units: 'kg' })?.reason).toMatch(/[\u0600-\u06ff]/);
    }
  });
});

describe('a refusal from the server', () => {
  it('keeps the server\'s own sentence in English and goes by its code in Arabic', () => {
    const english = i18nFor('en', 'latn');
    const arabic = i18nFor('ar', 'latn');
    expect(describeRefusal('overpayment', 'payment exceeds the 200.00 owed', english)).toBe('payment exceeds the 200.00 owed');
    expect(describeRefusal('overpayment', 'payment exceeds the 200.00 owed', arabic)).toBe(arabic.t('errors.refusals.overpayment'));
    expect(describeRefusal('brand_new_code', 'something new', arabic)).toContain('brand_new_code');
    expect(describeRefusal(null, null, english)).toBe(english.t('outboxScreen.serverRefused'));
  });
});

describe('messages to a client', () => {
  const ctx = {
    firstName: 'Dana', trainerName: 'Sam', creditsRemaining: 2, nextSession: '2026-05-14T09:00:00',
    owed: { minor: 12_500, currency: 'BHD' }, goalTitle: 'Lose 6 kg',
  };

  it('are written in the client\'s language, whatever the app is in', () => {
    for (const kind of MESSAGE_KINDS) {
      expect(buildMessage(kind, ctx, 'ar')).toMatch(/^مرحبًا Dana/);
      expect(buildMessage(kind, ctx, 'en')).toMatch(/^Hi Dana.*— Sam$/s);
    }
    expect(buildMessage('renewal', ctx, 'ar')).toContain('جلستان');
    expect(buildMessage('invoice', ctx, 'en')).toContain('12.500');
    expect(buildMessage('invoice', ctx, 'ar')).toContain('12.500');
    expect(buildMessage('reminder', ctx, 'en')).toMatch(/Thursday.*09:00/);
    expect(buildMessage('reminder', ctx, 'ar')).toMatch(/الخميس.*09:00/);
  });

  it('still make sense with nothing booked, owed or left', () => {
    const bare = { firstName: 'Dana', trainerName: 'Sam', creditsRemaining: 0 };
    for (const kind of MESSAGE_KINDS) {
      for (const locale of ['en', 'ar'] as const) expect(buildMessage(kind, bare, locale)).not.toMatch(/undefined|null|\{/);
    }
  });
});
