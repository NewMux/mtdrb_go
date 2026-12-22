/**
 * Which language the app speaks: what the trainer chose in Settings, or the
 * first of the phone's languages we have. Pure, so it is tested without a
 * phone.
 */

import { LOCALES, type Locale } from './plural';

export type LanguagePreference = 'system' | Locale;

export function resolveLanguage(preference: unknown, deviceLanguages: readonly (string | null | undefined)[]): Locale {
  const known = (code: unknown): code is Locale => (LOCALES as readonly unknown[]).includes(code);
  if (known(preference)) return preference;
  // In the phone's order: someone with French first and Arabic second reads
  // Arabic better than an English they never listed.
  return deviceLanguages.map((l) => l?.toLowerCase().split(/[-_]/)[0]).find(known) ?? 'en';
}
