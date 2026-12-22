/**
 * Display formatting.
 *
 * Everything crossing the wire is an integer in its smallest unit — minor
 * currency units, grams, tenths of an RPE point. These turn those into
 * something a person reads, and nothing else in the app should be doing this
 * arithmetic inline.
 */

import { activeLanguage, deviceLanguage, intlTag, ltr } from '@/i18n/active';
import { parseDay } from '@/lib/day';

/**
 * ISO-4217 currencies whose minor unit is not a hundredth.
 *
 * Most of the Gulf counts in hundredths, but Kuwait, Bahrain and Oman count in
 * fils — thousandths — so a dinar rendered with two places would be off by a
 * factor of ten. Mirrors the table in internal/platform/money, and both are
 * held to the same vectors file.
 */
const EXPONENTS: Record<string, number> = {
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0,
  RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
};

/** Decimal places in the currency's minor unit. */
export function currencyExponent(currency: string): number {
  return EXPONENTS[currency.trim().toUpperCase()] ?? 2;
}

/**
 * Renders minor units as the device's own currency format: 50000 EUR is
 * "€500.00" in en-US and "500,00 €" in Dublin or Paris, and 12500 KWD is
 * "KWD 12.500" — each currency in its own precision, as the server renders it
 * on an invoice. Two places for a dinar would put the decimal point in the
 * wrong place by a factor of ten.
 *
 * The currency code is typed by the trainer at sign-up, so one Intl refuses
 * ("EURO", "xx") falls back to the plain "500.00 EURO" rather than throwing
 * into a render. In Arabic it is "‏25.500 د.ب.‏", whatever the device.
 */
export function money(minor: number, currency: string, locale: string | undefined = moneyTag()): string {
  const code = currency.trim().toUpperCase();
  const exponent = currencyExponent(code);
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency', currency: code, minimumFractionDigits: exponent, maximumFractionDigits: exponent,
    }).format(minor / 10 ** exponent);
  } catch {
    return `${moneyInput(minor, code)} ${code}`.trim();
  }
}

/**
 * Arabic pins its locale; English keeps the device's, currency habits and all
 * ("500,00 €" in Paris), except on a phone set to Arabic, where the device's
 * would put Arabic on an English screen.
 */
function moneyTag(): string | undefined {
  if (activeLanguage().locale === 'ar') return intlTag();
  return deviceLanguage() === 'ar' ? 'en-GB' : undefined;
}

/** A figure and its unit: "82.5 kg", "82.5 كغ". */
const UNITS = {
  en: { kg: 'kg', lb: 'lb', cm: 'cm', km: 'km', m: 'm', s: 's', min: 'm' },
  ar: { kg: 'كغ', lb: 'رطل', cm: 'سم', km: 'كم', m: 'م', s: 'ث', min: 'د' },
} as const;

/** The word for a unit in the language on screen: the "kg" beside a field. */
export function unitLabel(unit: keyof typeof UNITS.en): string {
  return UNITS[activeLanguage().locale][unit];
}

/**
 * Minor units as the plain decimal a trainer would type: 12500 KWD is
 * "12.500", 2500 EUR is "25.00", 3000 JPY is "3000".
 *
 * For prefilling an amount field, so what the field shows parses back to the
 * same integer through parseMoney(). Built from digits, not a float.
 */
export function moneyInput(minor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  const negative = minor < 0;
  const abs = Math.abs(Math.trunc(minor));
  if (exponent === 0) return `${negative ? '-' : ''}${abs}`;
  const scale = 10 ** exponent;
  const whole = Math.floor(abs / scale);
  const fraction = String(abs % scale).padStart(exponent, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/**
 * Renders a load in the trainer's preferred unit.
 *
 * Stored in grams so it never rounds; converted only here, at the edge.
 */
export function load(grams: number | null | undefined, unit: 'kg' | 'lb' = 'kg'): string {
  if (grams === null || grams === undefined) return '—';
  if (unit === 'lb') {
    const pounds = grams / 453.59237;
    return `${signed(trimZeros(pounds.toFixed(1)))} ${unitLabel('lb')}`;
  }
  return `${signed(trimZeros((grams / 1000).toFixed(2)))} ${unitLabel('kg')}`;
}

/** Renders RPE from tenths: 85 becomes "8.5". */
export function rpe(tenths: number | null | undefined): string {
  if (tenths === null || tenths === undefined) return '—';
  return trimZeros((tenths / 10).toFixed(1));
}

/** Renders body fat from basis points: 1550 becomes "15.5%". */
export function bodyFat(basisPoints: number | null | undefined): string {
  if (basisPoints === null || basisPoints === undefined) return '—';
  return `${trimZeros((basisPoints / 100).toFixed(1))}%`;
}

/** Renders a rest interval as "2:30" or "90s". */
export function rest(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 60) return `${seconds}${gap()}${unitLabel('s')}`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}${gap()}${unitLabel('min')}` : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

/** A prescribed rep range: "6–8", or "8" when both bounds match. */
export function repRange(min?: number | null, max?: number | null): string {
  if (min === null || min === undefined) return max ? `${max}` : '—';
  if (max === null || max === undefined || max === min) return `${min}`;
  return ltr(`${min}–${max}`);
}

/** A time of day, as "09:00". */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** A date a person reads: "Fri 1 May". */
export function shortDate(iso: string): string {
  return dateText(parseDay(iso), { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * A date in the language on screen. Every date the app shows goes through
 * here or `useT().date`: `toLocaleDateString(undefined, …)` speaks the phone's
 * language, which is not always the app's.
 */
export function dateText(date: Date, style: Intl.DateTimeFormatOptions): string {
  return date.toLocaleDateString(intlTag(), style);
}

/** The first and last times of a slot: "09:00–10:00", in that order in Arabic too. */
export function timeRange(from: string, to: string): string {
  return ltr(`${from}–${to}`);
}

/** Sets by reps, "3 × 10", which Arabic would otherwise turn round. */
export function by(sets: string | number, reps: string | number): string {
  return ltr(`${sets} × ${reps}`);
}

/**
 * The inverse direction: what a trainer types, turned back into integers.
 *
 * These live beside the formatters on purpose. Unit conversion happens in
 * exactly one file, in both directions, so a screen can never invent its own
 * rounding — and every one of them returns null rather than NaN, because a
 * half-typed "1." must leave the field empty, not write garbage to the ledger.
 */

/** "72.5" kg becomes 72500 grams. */
export function parseLoad(text: string, unit: 'kg' | 'lb' = 'kg'): number | null {
  const value = parseNumber(text);
  if (value === null) return null;
  return Math.round(unit === 'lb' ? value * 453.59237 : value * 1000);
}

/** "8.5" becomes 85 tenths. Out-of-range values are rejected, not clamped. */
export function parseRpe(text: string): number | null {
  const value = parseNumber(text);
  if (value === null) return null;
  const tenths = Math.round(value * 10);
  return tenths < 0 || tenths > 100 ? null : tenths;
}

/** "12" becomes 12. Reps are whole; "12.5" is a typo, not half a rep. */
export function parseReps(text: string): number | null {
  const value = parseNumber(text);
  if (value === null || value < 0 || !Number.isInteger(value)) return null;
  return value;
}

/**
 * "120.50" EUR becomes 12050 minor units; "12.5" KWD becomes 12500.
 *
 * Parsed as digits rather than through a float, so "0.29" is 29 and never
 * 28.999… rounded, and in the currency's own precision. A fraction finer than
 * the currency has ("12.505" dirhams) is refused rather than silently rounded
 * away: it is a typo, and a typo should not reach the ledger.
 */
export function parseMoney(text: string, currency: string): number | null {
  const trimmed = normaliseNumber(text);
  if (!/^-?\d*\.?\d+$/.test(trimmed)) return null;
  const negative = trimmed.startsWith('-');
  const [whole = '', fraction = ''] = trimmed.replace('-', '').split('.');
  const exponent = currencyExponent(currency);
  if (fraction.length > exponent) return null;
  const minor = Number((whole || '0') + fraction.padEnd(exponent, '0'));
  if (!Number.isSafeInteger(minor)) return null;
  return negative && minor !== 0 ? -minor : minor;
}

/** "82.4" kg becomes 82400 grams. */
export function parseWeight(text: string): number | null {
  return parseLoad(text, 'kg');
}

/** "15.5" becomes 1550 basis points. */
export function parseBodyFat(text: string): number | null {
  const value = parseNumber(text);
  if (value === null) return null;
  const bp = Math.round(value * 100);
  return bp < 0 || bp > 10000 ? null : bp;
}

/**
 * What a trainer typed, in the one form the parsers read: ASCII digits and a
 * full stop.
 *
 * An Arabic keyboard types Arabic-Indic digits (٠١٢…, and the Persian/Urdu
 * forms ۰۱۲…) and the Arabic decimal separator ٫, and a phone keyboard in
 * most of Europe offers a comma: "٧٢٫٥", "۷۲٫۵", "72,5" and "72.5" all mean
 * seventy-two and a half, not nothing. The Arabic thousands separator ٬ and
 * spaces carry no value and are dropped.
 */
export function normaliseNumber(text: string): string {
  return latinDigits(text)
    .trim()
    .replace(/[\u066C\s]/g, '')
    .replace(/[\u066B,]/, '.')
    .replace(/^\u2212/, '-');
}

/**
 * Arabic-Indic digits as ASCII ones, and nothing else changed: for numbers
 * that are names (an IBAN, a tax number, a sign-in code), not amounts.
 */
export function latinDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/** Renders a circumference from millimetres: 825 becomes "82.5 cm". */
export function centimetres(mm: number | null | undefined): string {
  if (mm === null || mm === undefined) return '—';
  return `${trimZeros((mm / 10).toFixed(1))} ${unitLabel('cm')}`;
}

/** "82.5" cm becomes 825 millimetres. */
export function parseCentimetres(text: string): number | null {
  const value = parseNumber(text);
  if (value === null || value <= 0) return null;
  return Math.round(value * 10);
}

/** Renders a distance in metres: 5000 becomes "5 km", 400 becomes "400 m". */
export function distance(metres: number | null | undefined): string {
  if (metres === null || metres === undefined) return '—';
  if (metres >= 1000) return `${trimZeros((metres / 1000).toFixed(2))} ${unitLabel('km')}`;
  return `${metres} ${unitLabel('m')}`;
}

/** "5" or "21.1" km becomes metres. */
export function parseKilometres(text: string): number | null {
  const value = parseNumber(text);
  if (value === null || value <= 0) return null;
  return Math.round(value * 1000);
}

/** Renders a duration as "28:30", or "1:05:00" past an hour. */
export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—';
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

/**
 * "28:30", "1:05:00" or a bare "30" (minutes) becomes seconds.
 *
 * A bare number is minutes because that is how a trainer says a run time
 * out loud ("under thirty"); seconds alone are never what is meant.
 */
export function parseDuration(text: string): number | null {
  const parts = normaliseNumber(text).split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) {
    const minutes = parts.length === 1 ? parseNumber(parts[0]!) : null;
    return minutes !== null && minutes > 0 ? Math.round(minutes * 60) : null;
  }
  const [a, b, c] = parts.map(Number) as [number, number?, number?];
  let total: number;
  if (parts.length === 1) total = a * 60;
  else if (parts.length === 2) total = a * 60 + b!;
  else total = a * 3600 + b! * 60 + c!;
  if (parts.length > 1 && parts.slice(1).some((p) => Number(p) >= 60)) return null;
  return total > 0 ? total : null;
}

/** A whole, non-negative count: "3" becomes 3. */
export function parseCount(text: string): number | null {
  const value = parseNumber(text);
  return value === null || value < 0 || !Number.isInteger(value) ? null : value;
}

/** A finite number, or null. */
export function parseNumber(text: string): number | null {
  const trimmed = normaliseNumber(text);
  if (trimmed === '') return null;
  if (!/^-?\d*\.?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** A negative figure keeps its minus in front in Arabic. */
function signed(text: string): string {
  return text.startsWith('-') ? ltr(text) : text;
}

/**
 * A change with its sign: "+1.5 cm", "−3 cm". Only the figure is held
 * together, so the unit still comes after it in Arabic.
 */
export function withSign(change: number, amount: string): string {
  if (change === 0) return amount;
  return amount.replace(/^[\d.,]+%?/, (figure) => ltr(`${change > 0 ? '+' : '−'}${figure}`));
}

/** "90s" is written closed up in English; an Arabic letter needs the space. */
function gap(): string {
  return activeLanguage().locale === 'ar' ? ' ' : '';
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

/** Basis points as a percentage, with decimals only where there are some: 5, 7.5. */
export const ratePercent = (bp: number, number: (n: number, digits?: number) => string): string =>
  number(bp / 100, bp % 100 === 0 ? 0 : bp % 10 === 0 ? 1 : 2);
