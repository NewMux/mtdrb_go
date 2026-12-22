/**
 * What the device says about where the trainer is.
 *
 * A new practice is created with a time zone and a currency, and both are
 * hard to change once there is money in the books: the server's "today" and
 * "this month" run on the zone, and the ledger is kept in the currency. Left
 * to the server's defaults every practice was in UTC and US dollars. The
 * device already knows better, so sign-up starts from what it says; the
 * trainer can still change the currency before the account exists.
 */

/** The device's IANA zone ("Asia/Bahrain"), or undefined if it will not say. */
export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** The device's locale ("en-BH", "ar-KW"), or undefined. */
export function deviceLocale(): string | undefined {
  try {
    return Intl.NumberFormat().resolvedOptions().locale || undefined;
  } catch {
    return undefined;
  }
}

/**
 * A first guess at the country from the clock, for a locale with no region
 * ("en", "ar") — common on phones set to a language rather than a country.
 * The Gulf first: that is the market.
 */
const ZONE_COUNTRY: Record<string, string> = {
  'Asia/Dubai': 'AE', 'Asia/Riyadh': 'SA', 'Asia/Bahrain': 'BH', 'Asia/Muscat': 'OM',
  'Asia/Qatar': 'QA', 'Asia/Kuwait': 'KW', 'Africa/Cairo': 'EG', 'Asia/Amman': 'JO',
  'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE',
  'Europe/Madrid': 'ES', 'Europe/Rome': 'IT', 'Europe/Amsterdam': 'NL', 'Asia/Karachi': 'PK',
  'Asia/Kolkata': 'IN', 'Australia/Sydney': 'AU', 'America/Toronto': 'CA',
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Los_Angeles': 'US',
};

/** The currency a country keeps its books in, for the countries we expect. */
const COUNTRY_CURRENCY: Record<string, string> = {
  AE: 'AED', SA: 'SAR', BH: 'BHD', OM: 'OMR', QA: 'QAR', KW: 'KWD', EG: 'EGP', JO: 'JOD',
  GB: 'GBP', US: 'USD', CA: 'CAD', AU: 'AUD', NZ: 'NZD', IN: 'INR', PK: 'PKR', CH: 'CHF',
  SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', ZA: 'ZAR', SG: 'SGD', JP: 'JPY', LB: 'LBP',
  IE: 'EUR', FR: 'EUR', DE: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', BE: 'EUR', PT: 'EUR',
  AT: 'EUR', FI: 'EUR', GR: 'EUR', LU: 'EUR', CY: 'EUR', MT: 'EUR', SK: 'EUR', SI: 'EUR',
  EE: 'EUR', LV: 'EUR', LT: 'EUR', HR: 'EUR',
};

/** The currency a country keeps its books in, or undefined for one we do not list. */
export function currencyForCountry(country: string | null | undefined): string | undefined {
  return country ? COUNTRY_CURRENCY[country.toUpperCase()] : undefined;
}

/** The region of a BCP 47 tag: "en-BH" and "ar-Arab-KW" give BH and KW. */
function regionOf(locale: string | undefined): string | undefined {
  if (!locale) return undefined;
  const parts = locale.split('-u-')[0]!.split(/[-_]/);
  return parts.slice(1).find((p) => /^[A-Za-z]{2}$/.test(p))?.toUpperCase();
}

/** The country the device seems to be in, or undefined. */
export function deviceCountry(
  locale: string | undefined = deviceLocale(),
  timeZone: string | undefined = deviceTimeZone(),
): string | undefined {
  // The clock first in the Gulf: a phone in Manama set to en-US is still in
  // Bahrain, and its books are kept in dinars.
  const fromZone = timeZone ? ZONE_COUNTRY[timeZone] : undefined;
  const region = regionOf(locale);
  if (fromZone && region !== fromZone && ['AE', 'SA', 'BH', 'OM', 'QA', 'KW'].includes(fromZone)) return fromZone;
  return region ?? fromZone;
}

/**
 * The currency a new practice should start in: the device's country's, or
 * US dollars — the server's own default — when the device gives no clue.
 */
export function defaultCurrency(
  locale: string | undefined = deviceLocale(),
  timeZone: string | undefined = deviceTimeZone(),
): string {
  const country = deviceCountry(locale, timeZone);
  return (country && COUNTRY_CURRENCY[country]) || 'USD';
}
