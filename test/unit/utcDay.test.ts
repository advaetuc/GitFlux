import { describe, it, expect } from "vitest";
import {
  parseUtcDay,
  utcDayOf,
  dayStartEpoch,
  addDays,
  dayDiff,
  weekdayUtc,
} from "../../src/core/utcDay";

describe("utcDay", () => {
  describe("parseUtcDay", () => {
    it("accepts valid boundary and leap year dates", () => {
      expect(parseUtcDay("1970-01-02")).toEqual({ ok: true, value: "1970-01-02" });
      expect(parseUtcDay("2099-12-31")).toEqual({ ok: true, value: "2099-12-31" });
      expect(parseUtcDay("2024-02-29")).toEqual({ ok: true, value: "2024-02-29" });
      expect(parseUtcDay("2000-02-29")).toEqual({ ok: true, value: "2000-02-29" });
      expect(parseUtcDay("2026-04-30")).toEqual({ ok: true, value: "2026-04-30" });
    });

    it("rejects 1970-01-01 and out-of-range years", () => {
      expect(parseUtcDay("1970-01-01")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("1969-12-31")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("2100-01-01")).toEqual({ ok: false, error: "INVALID_DAY" });
    });

    it("rejects non-leap Feb 29, invalid months/days, and malformed strings", () => {
      expect(parseUtcDay("2023-02-29")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("1900-02-29")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("2026-04-31")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("2026-00-10")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("2026-13-01")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("2026-01-00")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("2026-1-1")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay(" 2026-01-01")).toEqual({ ok: false, error: "INVALID_DAY" });
      expect(parseUtcDay("not-a-date")).toEqual({ ok: false, error: "INVALID_DAY" });
    });
  });

  describe("utcDayOf & dayStartEpoch", () => {
    it("round-trips epoch seconds and UTC day", () => {
      const parsed = parseUtcDay("2026-12-04");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const start = dayStartEpoch(parsed.value);
      expect(start).toBe(Date.UTC(2026, 11, 4, 0, 0, 0) / 1000);
      expect(utcDayOf(start)).toBe("2026-12-04");
      expect(utcDayOf(start + 86399)).toBe("2026-12-04");
      expect(utcDayOf(start + 86400)).toBe("2026-12-05");
    });
  });

  describe("addDays, dayDiff, weekdayUtc", () => {
    it("adds positive, negative, and zero days across month/year boundaries", () => {
      const d = parseUtcDay("2024-02-28");
      expect(d.ok).toBe(true);
      if (!d.ok) return;
      expect(addDays(d.value, 1)).toBe("2024-02-29");
      expect(addDays(d.value, 2)).toBe("2024-03-01");
      expect(addDays(d.value, -28)).toBe("2024-01-31");
      expect(addDays(d.value, 0)).toBe("2024-02-28");
    });

    it("computes integer day differences", () => {
      const a = parseUtcDay("2026-12-04");
      const b = parseUtcDay("2026-11-27");
      expect(a.ok && b.ok).toBe(true);
      if (!a.ok || !b.ok) return;
      expect(dayDiff(a.value, b.value)).toBe(7);
      expect(dayDiff(b.value, a.value)).toBe(-7);
      expect(dayDiff(a.value, a.value)).toBe(0);
    });

    it("returns UTC weekday with 0 = Sunday", () => {
      const sun = parseUtcDay("2026-12-06");
      const fri = parseUtcDay("2026-12-04");
      const sat = parseUtcDay("2026-12-05");
      expect(sun.ok && fri.ok && sat.ok).toBe(true);
      if (!sun.ok || !fri.ok || !sat.ok) return;
      expect(weekdayUtc(sun.value)).toBe(0);
      expect(weekdayUtc(fri.value)).toBe(5);
      expect(weekdayUtc(sat.value)).toBe(6);
    });
  });
});
