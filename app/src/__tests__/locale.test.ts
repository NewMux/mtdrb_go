import { defaultCurrency, deviceCountry } from '@/lib/locale';

/**
 * A new practice's currency is hard to change once there is money in the
 * books, so sign-up starts from the device's country rather than the server's
 * US-dollar default.
 */
describe('a new practice\'s starting currency', () => {
  it('follows the region in the locale', () => {
    expect(defaultCurrency('en-BH', undefined)).toBe('BHD');
    expect(defaultCurrency('ar-KW', 'Asia/Kuwait')).toBe('KWD');
    expect(defaultCurrency('ar-Arab-OM', undefined)).toBe('OMR');
    expect(defaultCurrency('en-GB-u-nu-latn', undefined)).toBe('GBP');
    expect(defaultCurrency('fr-FR', undefined)).toBe('EUR');
  });

  it('falls back to the clock for a language with no region', () => {
    expect(defaultCurrency('ar', 'Asia/Riyadh')).toBe('SAR');
    expect(defaultCurrency('en', 'Asia/Dubai')).toBe('AED');
    expect(defaultCurrency('en', 'Asia/Qatar')).toBe('QAR');
  });

  it('believes a Gulf clock over a phone left on en-US', () => {
    expect(deviceCountry('en-US', 'Asia/Bahrain')).toBe('BH');
    expect(defaultCurrency('en-US', 'Asia/Bahrain')).toBe('BHD');
    // Outside the Gulf the locale's region wins: a Briton abroad keeps pounds.
    expect(defaultCurrency('en-GB', 'America/New_York')).toBe('GBP');
  });

  it('says US dollars, the server\'s own default, when the device gives no clue', () => {
    expect(defaultCurrency(undefined, undefined)).toBe('USD');
    expect(defaultCurrency('en', 'Pacific/Fiji')).toBe('USD');
  });
});
