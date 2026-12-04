import type { Result, UtcDay } from "./types";

const UTC_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SECONDS_PER_DAY = 86_400;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

/**
 * Parses a strict "YYYY-MM-DD" UTC calendar day in 1970-01-02..2099-12-31.
 */
export function parseUtcDay(s: string): Result<UtcDay, "INVALID_DAY"> {
  const match = UTC_DAY_RE.exec(s);
  if (!match) {
    return { ok: false, error: "INVALID_DAY" };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < 1970 || year > 2099) {
    return { ok: false, error: "INVALID_DAY" };
  }
  if (month < 1 || month > 12) {
    return { ok: false, error: "INVALID_DAY" };
  }
  if (day < 1 || day > daysInMonth(year, month)) {
    return { ok: false, error: "INVALID_DAY" };
  }
  if (year === 1970 && month === 1 && day === 1) {
    return { ok: false, error: "INVALID_DAY" };
  }

  return { ok: true, value: s as UtcDay };
}

/**
 * Returns the UTC day ("YYYY-MM-DD") containing `epochSeconds`.
 */
export function utcDayOf(epochSeconds: number): UtcDay {
  const d = new Date(epochSeconds * 1000);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}` as UtcDay;
}

/**
 * Returns the epoch seconds at 00:00:00Z of `day`.
 */
export function dayStartEpoch(day: UtcDay): number {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const dayNum = Number(day.slice(8, 10));
  return Math.floor(Date.UTC(year, month - 1, dayNum, 0, 0, 0) / 1000);
}

/**
 * Adds `delta` integer days to `day` (negative = past).
 */
export function addDays(day: UtcDay, delta: number): UtcDay {
  return utcDayOf(dayStartEpoch(day) + Math.trunc(delta) * SECONDS_PER_DAY);
}

/**
 * Returns the integer number of days (`later - earlier`).
 */
export function dayDiff(later: UtcDay, earlier: UtcDay): number {
  return Math.round((dayStartEpoch(later) - dayStartEpoch(earlier)) / SECONDS_PER_DAY);
}

/**
 * Returns the UTC weekday of `day` (0 = Sunday .. 6 = Saturday).
 */
export function weekdayUtc(day: UtcDay): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  return new Date(dayStartEpoch(day) * 1000).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6;
}
