import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { i18nFor } from '@/i18n';
import {
  money, moneyInput, load, rpe, bodyFat, rest, repRange, currencyExponent,
  parseLoad, parseMoney, parseRpe, parseReps, parseBodyFat, normaliseNumber, ratePercent,
} from '@/ui/format';

/** The vectors the Go formatter is held to, so a receipt and the app agree. */
const vectors = JSON.parse(
  readFileSync(join(__dirname, '../../../internal/platform/money/testdata/format_vectors.json'), 'utf8'),
) as { format: { minor: number; currency: string; want: string }[] };

describe('formatting', () => {
  it('renders money from minor units without floating point', () => {
    expect(money(50000, 'EUR', 'en-US')).toBe('€500.00');
    expect(money(5, 'USD', 'en-US')).toBe('$0.05');
    expect(money(0, 'GBP', 'en-US')).toBe('£0.00');
    // An overdrawn balance is shown as owed, not hidden.
    expect(money(-2500, 'EUR', 'en-US')).toBe('-€25.00');
    expect(money(123456789, 'EUR', 'en-US')).toBe('€1,234,567.89');
    // A code Intl refuses must not throw into a render.
    expect(money(50000, 'EURO', 'en-US')).toBe('500.00 EURO');
  });

  it('knows each currency\'s precision, as the server does', () => {
    expect(vectors.format.length).toBeGreaterThan(0);
    for (const v of vectors.format) {
      // "12.500 KWD" has three places, "3000 JPY" none.
      const amount = v.want.slice(0, v.want.lastIndexOf(' '));
      const places = amount.includes('.') ? amount.length - amount.indexOf('.') - 1 : 0;
      expect([v.currency, currencyExponent(v.currency)]).toEqual([v.currency, places]);
    }
    expect(currencyExponent('KWD')).toBe(3);
    expect(currencyExponent(' aed ')).toBe(2);
  });

  it('renders each currency in its own precision', () => {
    // Kuwait, Bahrain and Oman count in fils: two places would put the
    // decimal point in the wrong place by a factor of ten.
    expect(money(12_500, 'KWD', 'en-US')).toMatch(/12\.500/);
    expect(money(25_750, 'BHD', 'en-US')).toMatch(/25\.750/);
    expect(money(1_005, 'OMR', 'en-US')).toMatch(/1\.005/);
    expect(money(50_000, 'AED', 'en-US')).toMatch(/500\.00$/);
    expect(money(3_000, 'JPY', 'en-US')).toBe('¥3,000');
    // The fallback for a code Intl refuses keeps the precision too.
    expect(money(12_500, 'kwd ', 'xx-invalid-locale-!!')).toMatch(/12\.500/);
  });

  it('agrees with the server about every vector it is held to', () => {
    for (const v of vectors.format) {
      expect(`${moneyInput(v.minor, v.currency)} ${v.currency.trim().toUpperCase()}`).toBe(v.want);
    }
  });

  it('converts loads only at the edge', () => {
    // Stored in grams so it never rounds; 100kg is exactly 100000.
    expect(load(100000)).toBe('100 kg');
    expect(load(102500)).toBe('102.5 kg');
    expect(load(100000, 'lb')).toBe('220.5 lb');
    expect(load(null)).toBe('—');
  });

  it('renders RPE from tenths', () => {
    expect(rpe(85)).toBe('8.5');
    expect(rpe(100)).toBe('10');
    expect(rpe(null)).toBe('—');
  });

  it('renders body fat from basis points', () => {
    expect(bodyFat(1550)).toBe('15.5%');
    expect(bodyFat(2000)).toBe('20%');
  });

  it('renders rest intervals the way a trainer says them', () => {
    expect(rest(45)).toBe('45s');
    expect(rest(120)).toBe('2m');
    expect(rest(150)).toBe('2:30');
  });

  it('renders prescribed rep ranges', () => {
    expect(repRange(6, 8)).toBe('6–8');
    expect(repRange(8, 8)).toBe('8');
    expect(repRange(5, null)).toBe('5');
  });

  it('says how overdue an invoice is in plain words', () => {
    const today = new Date('2026-05-10T12:00:00Z');
    expect(i18nFor('en', 'latn').due('2026-05-07', today)).toBe('3 days overdue');
    expect(i18nFor('en', 'latn').due('2026-05-10', today)).toBe('due today');
    expect(i18nFor('en', 'latn').due('2026-05-15', today)).toBe('due in 5 days');
    expect(i18nFor('en', 'latn').due('2026-05-09', today)).toBe('1 day overdue');
  });
});

describe('parsing what a trainer types', () => {
  it('converts kilos to grams without floating-point drift', () => {
    expect(parseLoad('82.5')).toBe(82_500);
    expect(parseLoad('0.5')).toBe(500);
    expect(parseLoad('100')).toBe(100_000);
  });

  it('accepts a comma as the decimal separator', () => {
    // A European phone keyboard offers a comma, and "72,5" means seventy-two
    // and a half — not nothing.
    expect(parseLoad('72,5')).toBe(72_500);
    expect(parseMoney('120,50', 'EUR')).toBe(12_050);
  });

  it('returns null for a half-typed number rather than NaN', () => {
    for (const input of ['', ' ', '.', '-', 'abc', '12kg', '1.2.3']) {
      expect(parseLoad(input)).toBeNull();
      expect(parseMoney(input, 'EUR')).toBeNull();
    }
  });

  it('rejects an RPE outside the scale instead of clamping it', () => {
    expect(parseRpe('8.5')).toBe(85);
    expect(parseRpe('10')).toBe(100);
    // Clamping 12 to 10 would silently record something the trainer did not
    // mean; an empty field is honest.
    expect(parseRpe('12')).toBeNull();
    expect(parseRpe('-1')).toBeNull();
  });

  it('refuses a fractional rep', () => {
    expect(parseReps('12')).toBe(12);
    expect(parseReps('12.5')).toBeNull();
  });

  it('round-trips through the formatters', () => {
    expect(load(parseLoad('82.5'))).toBe('82.5 kg');
    expect(rpe(parseRpe('8.5'))).toBe('8.5');
    expect(money(parseMoney('120.50', 'EUR') ?? 0, 'EUR', 'en-US')).toBe('€120.50');
    expect(bodyFat(parseBodyFat('15.5'))).toBe('15.5%');
  });

  it('parses money exactly, in the currency\'s precision', () => {
    expect(parseMoney('0.29', 'AED')).toBe(29);
    expect(parseMoney('12.5', 'KWD')).toBe(12_500);
    expect(parseMoney('25.750', 'BHD')).toBe(25_750);
    expect(parseMoney('12.505', 'OMR')).toBe(12_505);
    // A fraction finer than the currency has is a typo, not something to round.
    expect(parseMoney('12.505', 'AED')).toBeNull();
    expect(parseMoney('3000', 'JPY')).toBe(3000);
    expect(parseMoney('30.5', 'JPY')).toBeNull();
    expect(parseMoney('-25', 'EUR')).toBe(-2500);
  });

  it('prefills an amount field with text that parses back to the same amount', () => {
    for (const [minor, currency] of [[12_500, 'KWD'], [5, 'BHD'], [2_505, 'EUR'], [3_000, 'JPY'], [0, 'OMR']] as const) {
      expect(parseMoney(moneyInput(minor, currency), currency)).toBe(minor);
    }
    expect(moneyInput(12_500, 'KWD')).toBe('12.500');
    expect(moneyInput(2_505, 'EUR')).toBe('25.05');
  });

  it('reads what an Arabic keyboard types', () => {
    // Arabic-Indic digits, the Persian forms, and the Arabic decimal separator.
    expect(normaliseNumber('٧٢٫٥')).toBe('72.5');
    expect(parseLoad('٧٢٫٥')).toBe(72_500);
    expect(parseLoad('۷۲٫۵')).toBe(72_500);
    expect(parseReps('١٢')).toBe(12);
    expect(parseRpe('٨٫٥')).toBe(85);
    expect(parseMoney('١٢٫٥٠٠', 'KWD')).toBe(12_500);
    // The Arabic thousands separator carries no value.
    expect(parseMoney('١٬٢٥٠', 'AED')).toBe(125_000);
    expect(parseBodyFat('١٥٫٥')).toBe(1550);
  });

  it('gives a VAT rate decimals only where it has some', () => {
    const { number } = i18nFor('en', 'latn');
    expect([500, 1500, 750, 1925].map((bp) => ratePercent(bp, number))).toEqual(['5', '15', '7.5', '19.25']);
  });

  it('converts pounds for a trainer working in them', () => {
    expect(parseLoad('225', 'lb')).toBe(102_058);
    expect(load(parseLoad('225', 'lb'), 'lb')).toBe('225 lb');
  });
});
