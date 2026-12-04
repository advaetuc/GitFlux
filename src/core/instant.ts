import type { LocalDateTime, Result, TimeWindow, UtcDay } from "./types";
import { dayStartEpoch } from "./utcDay";

const MINUTES_PER_DAY = 1440;

interface MinuteInterval {
  readonly start: number;
  readonly len: number;
}

/**
 * Computes the UTC minute-of-day intervals [0, 1440) on `day` that fall inside
 * `window` at local timezone `offsetMinutes`.
 */
export function utcMinuteIntervalsForDay(
  offsetMinutes: number,
  window: TimeWindow,
): { readonly intervals: readonly MinuteInterval[]; readonly totalMinutes: number } {
  if (window.endMinutes <= window.startMinutes) {
    return { intervals: [], totalMinutes: 0 };
  }

  const intervals: MinuteInterval[] = [];
  let totalMinutes = 0;

  for (const diff of [-1, 0, 1] as const) {
    const rawStart = diff * MINUTES_PER_DAY - offsetMinutes + window.startMinutes;
    const rawEnd = diff * MINUTES_PER_DAY - offsetMinutes + window.endMinutes;
    const start = Math.max(0, rawStart);
    const end = Math.min(MINUTES_PER_DAY, rawEnd);
    if (end > start) {
      const len = end - start;
      intervals.push({ start, len });
      totalMinutes += len;
    }
  }

  return { intervals, totalMinutes };
}

/**
 * Picks a deterministic instant strictly inside `day` (UTC) and within `window` (local time
 * at `offsetMinutes`). Consumes exactly 2 draws from `rng` when an overlap exists.
 */
export function pickInstantInUtcDay(
  day: UtcDay,
  offsetMinutes: number,
  window: TimeWindow,
  rng: () => number,
): Result<{ epochSeconds: number; local: LocalDateTime }, "NO_OVERLAP"> {
  const { intervals, totalMinutes } = utcMinuteIntervalsForDay(offsetMinutes, window);
  if (totalMinutes <= 0) {
    return { ok: false, error: "NO_OVERLAP" };
  }

  const u1 = rng();
  const u2 = rng();

  let pick = Math.min(totalMinutes - 1, Math.max(0, Math.floor(u1 * totalMinutes)));
  let utcMinuteOfDay = 0;
  for (const iv of intervals) {
    if (pick < iv.len) {
      utcMinuteOfDay = iv.start + pick;
      break;
    }
    pick -= iv.len;
  }

  const second = Math.min(59, Math.max(0, Math.floor(u2 * 60)));
  const epochSeconds = dayStartEpoch(day) + utcMinuteOfDay * 60 + second;

  const localDate = new Date((epochSeconds + offsetMinutes * 60) * 1000);
  const local: LocalDateTime = {
    year: localDate.getUTCFullYear(),
    month: localDate.getUTCMonth() + 1,
    day: localDate.getUTCDate(),
    hour: localDate.getUTCHours(),
    minute: localDate.getUTCMinutes(),
    second: localDate.getUTCSeconds(),
  };

  return { ok: true, value: { epochSeconds, local } };
}
