import { describe, it, expect } from "vitest";
import {
  buildLocalDays,
  mergeSources,
  computeStreaks,
  occupiedDays,
  escapeBre,
} from "../../src/core/activityIndex";
import { parseUtcDay, dayStartEpoch } from "../../src/core/utcDay";
import type { DayClass, UtcDay } from "../../src/core/types";

function mustDay(s: string): UtcDay {
  const res = parseUtcDay(s);
  if (!res.ok) throw new Error(`Invalid test day: ${s}`);
  return res.value;
}

describe("activityIndex", () => {
  describe("buildLocalDays", () => {
    it("deduplicates by SHA across repos and prefers counted over pending", () => {
      const d1 = mustDay("2026-12-01");
      const d2 = mustDay("2026-12-02");
      const d3 = mustDay("2026-12-03");
      const outOfWindow = mustDay("2026-11-30");

      const map = buildLocalDays(
        [
          { sha: "aaa", epochSeconds: dayStartEpoch(d1) + 100, repoKey: "r1", state: "pending" },
          { sha: "aaa", epochSeconds: dayStartEpoch(d1) + 100, repoKey: "r2", state: "counted" },
          { sha: "bbb", epochSeconds: dayStartEpoch(d1) + 200, repoKey: "r1", state: "counted" },
          { sha: "bbb", epochSeconds: dayStartEpoch(d1) + 200, repoKey: "r2", state: "pending" },
          { sha: "ccc", epochSeconds: dayStartEpoch(d2) + 300, repoKey: "r1", state: "pending" },
          { sha: "ddd", epochSeconds: dayStartEpoch(outOfWindow) + 10, repoKey: "r1", state: "counted" },
        ],
        { start: d1, end: d3 },
      );

      expect(map.size).toBe(2);
      expect(map.get(d1)).toEqual({
        day: d1,
        counted: 2,
        pending: 0,
        total: 2,
        byRepo: {
          r1: { counted: 1, pending: 0 },
          r2: { counted: 1, pending: 0 },
        },
      });
      expect(map.get(d2)).toEqual({
        day: d2,
        counted: 0,
        pending: 1,
        total: 1,
        byRepo: {
          r1: { counted: 0, pending: 1 },
        },
      });
    });
  });

  describe("mergeSources & occupiedDays", () => {
    it("classifies all 5 DayClass variants and filters future days", () => {
      const d1 = mustDay("2026-12-01");
      const d2 = mustDay("2026-12-02");
      const d3 = mustDay("2026-12-03");
      const d4 = mustDay("2026-12-04");
      const d5 = mustDay("2026-12-05");
      const future = mustDay("2026-12-06");

      const local = buildLocalDays(
        [
          { sha: "1", epochSeconds: dayStartEpoch(d1) + 1, repoKey: "r", state: "counted" },
          { sha: "2", epochSeconds: dayStartEpoch(d2) + 1, repoKey: "r", state: "counted" },
          { sha: "3", epochSeconds: dayStartEpoch(d3) + 1, repoKey: "r", state: "pending" },
          { sha: "4", epochSeconds: dayStartEpoch(future) + 1, repoKey: "r", state: "counted" },
        ],
        { start: d1, end: future },
      );

      const github = new Map<UtcDay, number>([
        [d1, 2],
        [d4, 1],
        [d5, 0],
        [future, 5],
      ]);

      const merged = mergeSources(local, github, d5);
      expect(merged.get(d1)).toBe("BOTH");
      expect(merged.get(d2)).toBe("LOCAL_COUNTED_ONLY");
      expect(merged.get(d3)).toBe("LOCAL_PENDING_ONLY");
      expect(merged.get(d4)).toBe("GITHUB_ONLY");
      expect(merged.get(d5)).toBe("NONE");
      expect(merged.has(future)).toBe(false);

      expect(occupiedDays(merged, "both")).toEqual(new Set<UtcDay>([d1, d2, d3, d4]));
      expect(occupiedDays(merged, "github")).toEqual(new Set<UtcDay>([d1, d4]));
      expect(occupiedDays(merged, "local")).toEqual(new Set<UtcDay>([d1, d2, d3]));
    });

    it("handles empty DayClass map in occupiedDays", () => {
      const empty = new Map<UtcDay, DayClass>();
      expect(occupiedDays(empty, "both").size).toBe(0);
    });
  });

  describe("computeStreaks", () => {
    it("applies D-5 UTC grace when today is empty and computes longest streak", () => {
      const today = mustDay("2026-12-04");
      const active = new Set<UtcDay>([
        mustDay("2026-11-20"),
        mustDay("2026-11-21"),
        mustDay("2026-11-22"),
        mustDay("2026-12-02"),
        mustDay("2026-12-03"),
        mustDay("2026-12-05"), // future day ignored
      ]);

      expect(computeStreaks(active, today)).toEqual({
        current: 2,
        longest: 3,
        longestEnd: mustDay("2026-11-22"),
        activeDays: 5,
      });
    });

    it("counts today when today is active and returns 0 when both today and yesterday are empty", () => {
      const today = mustDay("2026-12-04");
      expect(computeStreaks(new Set([today]), today)).toEqual({
        current: 1,
        longest: 1,
        longestEnd: today,
        activeDays: 1,
      });

      expect(computeStreaks(new Set(), today)).toEqual({
        current: 0,
        longest: 0,
        activeDays: 0,
      });

      expect(computeStreaks(new Set([mustDay("2026-12-01")]), today)).toEqual({
        current: 0,
        longest: 1,
        longestEnd: mustDay("2026-12-01"),
        activeDays: 1,
      });
    });
  });

  describe("escapeBre", () => {
    it("escapes POSIX BRE metacharacters", () => {
      expect(escapeBre("a.b+c[1]*^$\\@example.com")).toBe(
        "a\\.b+c\\[1\\]\\*\\^\\$\\\\@example\\.com",
      );
    });
  });
});
