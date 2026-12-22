/**
 * The language the app is speaking right now, for code that is not a component.
 *
 * A screen reads its language from `useT()`. But a price, a load or a nudge is
 * put into words by plain functions (`ui/format.ts`, `features/insights.ts`)
 * that are called from queries and other functions as often as from a render,
 * and threading a language through every one of them would make it the first
 * argument of half the app. They read it here; `I18nProvider` keeps it in step
 * with the context, and `useQuery` re-runs when it changes, so nothing on
 * screen is left in the old language.
 *
 * No imports but types: `ui/format.ts` and `i18n/format.ts` both sit on this.
 */

import type { Digits } from './format';
import type { Locale } from './plural';

let active: { locale: Locale; digits: Digits } = { locale: 'en', digits: 'latn' };

export function setActiveLanguage(locale: Locale, digits: Digits): void {
  active = { locale, digits };
}

export function activeLanguage(): { locale: Locale; digits: Digits } {
  return active;
}

let device: string | null | undefined;

/** The language the device formats in, "en" from "en-BH". It does not change while we run. */
export function deviceLanguage(): string | null {
  if (device === undefined) {
    try {
      device = Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0] ?? null;
    } catch {
      device = null;
    }
  }
  return device;
}

/**
 * The BCP 47 tag to hand Intl, or undefined for the device's own.
 *
 * In English that is the device's English, so a trainer in Ohio and one in
 * Dubai each see dates the way they write them; on a phone set to any other
 * language it is day-first English, never "Fr. 1. Mai" on an English screen.
 *
 * In Arabic it is pinned in three ways. The region is the UAE's, whose month
 * names (يناير، فبراير) the Gulf uses. The calendar is Gregorian, because
 * Arabic for Saudi Arabia would otherwise print Hijri dates beside Gregorian
 * due dates. And the digits are the chosen ones (i18n/format.ts says why they
 * are Latin by default).
 */
export function intlTag(): string | undefined {
  if (active.locale === 'ar') return `ar-AE-u-ca-gregory-nu-${active.digits}`;
  const language = deviceLanguage();
  return language === null || language === 'en' ? undefined : 'en-GB';
}

/**
 * Keeps a run of figures in left-to-right order inside an Arabic sentence.
 *
 * Digits are left to right in both languages, but the signs between them are
 * not: without this "6–8" reads "8–6", "3 × 10" reads "10 × 3", "−5" puts its
 * minus after the number, and "+973 3300 0000" comes out back to front. The
 * marks are invisible, and only added in Arabic. For anything shown; never for
 * text that is stored, copied or parsed.
 */
export function ltr(text: string): string {
  return active.locale === 'ar' && text !== '' ? `\u2066${text}\u2069` : text;
}

/**
 * Sets an Arabic line that opens with a Latin name from the right.
 *
 * Text takes its order from its first letter, so "Dana Rivers · الأسبوع 4"
 * would run from the left, with the week before the name. An invisible mark in
 * front settles it. A line with no Arabic in it is left alone: a note the
 * trainer wrote in English reads as English, full stop at its end.
 *
 * A Latin name that opens with a figure, "1-on-1" or "10 Sessions", is held
 * together too, or its figure would jump to the far side of its words.
 */
export function rightToLeft(text: string): string {
  if (!/[\u0600-\u06FF]/.test(text)) return text;
  // A figure right after a Latin name joins its run: "Fuel · 2 ديسمبر" would
  // set the 2 on the name's far side, away from its month. A mark after the
  // separator lets it stand with the Arabic.
  const held = text.replace(/(?<![\w\u2066.,–-])\d[\d.,×–-]*(?:[A-Za-z][\w’'-]*|(?: [A-Za-z][\w’'-]*)+)/g, '\u2066$&\u2069')
    .replace(/([A-Za-z][^A-Za-z\u0600-\u06FF]*[·،:]) (?=\d)/g, '$1 \u200F');
  const first = /[A-Za-z\u00C0-\u024F\u0600-\u06FF]/.exec(text)?.[0];
  return first !== undefined && first < '\u0600' ? `\u200F${held}` : held;
}
