import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { pickInstantInUtcDay, utcMinuteIntervalsForDay } from "../../src/core/instant";
import { mulberry32 } from "../../src/core/seededRng";
import { parseUtcDay, utcDayOf } from "../../src/core/utcDay";
import type { UtcDay } from "../../src/core/types";

function mustDay(s: string): UtcDay {
  const res = parseUtcDay(s);
  if (!res.ok) throw new Error(`Invalid test day: ${s}`);
  return res.value;
}

describe("instant (pickInstantInUtcDay)", () => {
  it("reproduces the UTC-08:00 / 09:30..18:30 worked example (540 total minutes)", () => {
    const window = { startMinutes: 9 * 60 + 30, endMinutes: 18 * 60 + 30 };
    const { intervals, totalMinutes } = utcMinuteIntervalsForDay(-480, window);
    expect(totalMinutes).toBe(540);
    expect(intervals).toEqual([
      { start: 0, len: 150 },
      { start: 1050, len: 390 },
    ]);

    const day = mustDay("2026-12-04");
    const res = pickInstantInUtcDay(day, -480, window, mulberry32(42));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(utcDayOf(res.value.epochSeconds)).toBe(day);
    const localMins = res.value.local.hour * 60 + res.value.local.minute;
    expect(localMins).toBeGreaterThanOrEqual(window.startMinutes);
    expect(localMins).toBeLessThan(window.endMinutes);
  });

  it("returns NO_OVERLAP for empty or inverted windows", () => {
    const day = mustDay("2026-12-04");
    let draws = 0;
    const rng = () => {
      draws++;
      return 0.5;
    };
    const res = pickInstantInUtcDay(day, 0, { startMinutes: 600, endMinutes: 600 }, rng);
    expect(res).toEqual({ ok: false, error: "NO_OVERLAP" });
    expect(draws).toBe(0);
  });

  it("satisfies all fast-check invariants across offsets -720..840 (step 15) and random valid windows", () => {
    const offsetArb = fc.integer({ min: -48, max: 56 }).map((n) => n * 15);
    const windowArb = fc
      .tuple(fc.integer({ min: 0, max: 1438 }), fc.integer({ min: 1, max: 1440 }))
      .filter(([a, b]) => a < b)
      .map(([startMinutes, endMinutes]) => ({ startMinutes, endMinutes }));
    const seedArb = fc.integer({ min: 0, max: 0xffffffff });
    const day = mustDay("2026-06-15");

    fc.assert(
      fc.property(offsetArb, windowArb, seedArb, (offsetMinutes, window, seed) => {
        let drawCount = 0;
        const baseRng1 = mulberry32(seed);
        const countingRng = () => {
          drawCount++;
          return baseRng1();
        };

        const res1 = pickInstantInUtcDay(day, offsetMinutes, window, countingRng);
        const res2 = pickInstantInUtcDay(day, offsetMinutes, window, mulberry32(seed));

        // (c) Deterministic for a given RNG
        expect(res1).toEqual(res2);

        if (!res1.ok) {
          expect(drawCount).toBe(0);
          return;
        }

        // (d) Consumes exactly 2 draws
        expect(drawCount).toBe(2);

        // (a) utcDayOf(epochSeconds) === day
        expect(utcDayOf(res1.value.epochSeconds)).toBe(day);

        // (b) Local wall time falls inside window
        const localMinutes = res1.value.local.hour * 60 + res1.value.local.minute;
        expect(localMinutes).toBeGreaterThanOrEqual(window.startMinutes);
        expect(localMinutes).toBeLessThan(window.endMinutes);
      }),
      { numRuns: 500 },
    );
  });
});
