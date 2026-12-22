/**
 * Calendar days, as the trainer's clock sees them.
 *
 * A workout, a weigh-in, a payment and a due date are days, not instants, and
 * the day is the one on the wall where the trainer is standing. Cutting it
 * from `toISOString()` gives the day in UTC instead: in New York an evening
 * workout at 20:30 on the 19th was stored as the 20th, and in Dubai a 02:00
 * weigh-in on the 19th as the 18th. Every day the app writes or compares goes
 * through here.
 */

/** A local calendar day as YYYY-MM-DD. */
export function localDay(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The local midnight a YYYY-MM-DD day starts at.
 *
 * `new Date('2026-12-19')` is midnight UTC, which west of Greenwich is still
 * the 18th, so a date-only string read that way shows the day before. Anything
 * that is not a plain day (a full timestamp) is read as the instant it is.
 */
export function parseDay(value: string): Date {
  const m = DAY.exec(value);
  if (!m) return new Date(value);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** The same day `days` later (or earlier), at local midnight. */
export function addLocalDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

/** The days of a month in rows of seven, padded with null to the week's start (0 Sunday). */
export function monthGrid(year: number, month: number, weekStart: number): (string | null)[][] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - weekStart + 7) % 7;
  const count = new Date(year, month + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: count }, (_, i) => localDay(new Date(year, month, i + 1))),
  ];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, r) => cells.slice(r * 7, r * 7 + 7));
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
