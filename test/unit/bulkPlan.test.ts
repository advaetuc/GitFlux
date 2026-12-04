import { describe, it, expect } from "vitest";
import {
  validateMessageTemplate,
  renderMessageTemplate,
  planBulk,
} from "../../src/core/bulkPlan";
import { parseUtcDay, dayStartEpoch } from "../../src/core/utcDay";
import type { BulkItem, BulkPlanInput, GitPath, UtcDay } from "../../src/core/types";

function mustDay(s: string): UtcDay {
  const res = parseUtcDay(s);
  if (!res.ok) throw new Error(`Invalid test day: ${s}`);
  return res.value;
}

function makeItem(idx: number, overrides: Partial<BulkItem> = {}): BulkItem {
  return {
    repoKey: "repo-a",
    repoRoot: "/workspace/repo-a",
    repoName: "repo-a",
    path: `src/file${String(idx)}.ts` as GitPath,
    untracked: false,
    ...overrides,
  };
}

function makeInput(overrides: Partial<BulkPlanInput> = {}): BulkPlanInput {
  return {
    items: [makeItem(1), makeItem(2), makeItem(3)],
    repoOrder: ["repo-a", "repo-b"],
    today: mustDay("2026-12-04"), // Friday
    lookbackDays: 10,
    maxPerDay: 2,
    maxCommits: 60,
    skipWeekends: false,
    strategy: "newest-first",
    occupied: new Set<UtcDay>(),
    offsetMinutes: 0,
    window: { startMinutes: 9 * 60 + 30, endMinutes: 18 * 60 + 30 },
    seed: 12345,
    messageTemplate: "chore({repo}): update {name} on {day} [{file}]",
    ...overrides,
  };
}

describe("bulkPlan", () => {
  describe("template validation and rendering", () => {
    it("accepts valid placeholders and renders them", () => {
      const tpl = "chore({repo}): {name} ({file}) @ {day}";
      expect(validateMessageTemplate(tpl)).toEqual({ ok: true, value: tpl });
      expect(
        renderMessageTemplate(tpl, {
          file: "src/a.ts",
          name: "a.ts",
          repo: "gitflux",
          day: mustDay("2026-12-04"),
        }),
      ).toEqual({
        ok: true,
        value: "chore(gitflux): a.ts (src/a.ts) @ 2026-12-04",
      });
    });

    it("rejects unknown tokens, stray braces, and blank templates", () => {
      expect(validateMessageTemplate("")).toEqual({ ok: false, error: "TEMPLATE_INVALID" });
      expect(validateMessageTemplate("   ")).toEqual({ ok: false, error: "TEMPLATE_INVALID" });
      expect(validateMessageTemplate("feat: {unknown}")).toEqual({
        ok: false,
        error: "TEMPLATE_INVALID",
      });
      expect(validateMessageTemplate("feat: {file")).toEqual({
        ok: false,
        error: "TEMPLATE_INVALID",
      });
      expect(validateMessageTemplate("feat: file}")).toEqual({
        ok: false,
        error: "TEMPLATE_INVALID",
      });
      expect(
        renderMessageTemplate("bad {x}", {
          file: "a",
          name: "a",
          repo: "r",
          day: mustDay("2026-12-04"),
        }),
      ).toEqual({ ok: false, error: "TEMPLATE_INVALID" });
    });
  });

  describe("planBulk", () => {
    it("is deterministic for the same seed and assigns pass-based newest-first slots", () => {
      const input = makeInput({
        items: [makeItem(1), makeItem(2), makeItem(3), makeItem(4)],
        lookbackDays: 2, // 2026-12-04, 2026-12-03
        maxPerDay: 2,
      });
      const r1 = planBulk(input);
      const r2 = planBulk(input);
      expect(r1).toEqual(r2);
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;

      expect(r1.value.planHash).toMatch(/^[0-9a-f]{8}$/);
      expect(r1.value.totalCommits).toBe(4);
      expect(r1.value.usedDays).toBe(2);

      // Execution order is ascending epochSeconds within repo-a
      const epochs = r1.value.commits.map((c) => c.timestamp.epochSeconds);
      expect([...epochs].sort((a, b) => a - b)).toEqual(epochs);
    });

    it("skips occupied days and UTC weekends when skipWeekends is true", () => {
      // 2026-12-07 is Monday; 2026-12-06 Sun, 2026-12-05 Sat, 2026-12-04 Fri
      const res = planBulk(
        makeInput({
          today: mustDay("2026-12-07"),
          lookbackDays: 5,
          maxPerDay: 1,
          skipWeekends: true,
          occupied: new Set([mustDay("2026-12-07")]),
          items: [makeItem(1), makeItem(2)],
        }),
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.commits.map((c) => c.day).sort()).toEqual(["2026-12-03", "2026-12-04"]);
    });

    it("supports mtime-nearest strategy with clamping and tie-breaking", () => {
      const dTarget = mustDay("2026-12-02");
      const dAncient = mustDay("2020-01-01");
      const res = planBulk(
        makeInput({
          today: mustDay("2026-12-04"),
          lookbackDays: 4, // Dec 01..04
          maxPerDay: 2,
          strategy: "mtime-nearest",
          items: [
            makeItem(1, { mtimeEpochSeconds: dayStartEpoch(dTarget) + 3600 }),
            makeItem(2, { mtimeEpochSeconds: dayStartEpoch(dAncient) }), // clamped to Dec 01
            makeItem(3), // undefined mtime -> today (Dec 04)
          ],
        }),
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const byItem = new Map(res.value.commits.map((c) => [c.itemIndex, c.day]));
      expect(byItem.get(0)).toBe("2026-12-02");
      expect(byItem.get(1)).toBe("2026-12-01");
      expect(byItem.get(2)).toBe("2026-12-04");
    });

    it("groups execution order by repoOrder and ascending epochSeconds per repo", () => {
      const res = planBulk(
        makeInput({
          repoOrder: ["repo-b", "repo-a"],
          items: [
            makeItem(1, { repoKey: "repo-a", repoName: "repo-a", untracked: true }),
            makeItem(2, {
              repoKey: "repo-b",
              repoName: "repo-b",
              oldPath: "src/old.ts" as GitPath,
            }),
            makeItem(3, { repoKey: "repo-a", repoName: "repo-a" }),
          ],
        }),
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.commits.map((c) => c.repoKey)).toEqual(["repo-b", "repo-a", "repo-a"]);
      expect(res.value.commits[0]?.paths).toEqual(["src/old.ts", "src/file2.ts"]);
      expect(res.value.commits[1]?.untrackedPaths.length).toBeLessThanOrEqual(1);
    });

    it("enforces hard cap (TOO_MANY_COMMITS) and never truncates", () => {
      const items = Array.from({ length: 61 }, (_, i) => makeItem(i));
      const res = planBulk(makeInput({ items, maxCommits: 60 }));
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.code).toBe("TOO_MANY_COMMITS");
    });

    it("rejects empty items, invalid config, insufficient slots, invalid template, no overlap, and rejected messages", () => {
      expect(planBulk(makeInput({ items: [] }))).toMatchObject({
        ok: false,
        error: { code: "EMPTY_ITEMS" },
      });
      expect(planBulk(makeInput({ maxCommits: 401 }))).toMatchObject({
        ok: false,
        error: { code: "INVALID_CONFIG" },
      });
      expect(planBulk(makeInput({ maxPerDay: 4 }))).toMatchObject({
        ok: false,
        error: { code: "INVALID_CONFIG" },
      });
      expect(planBulk(makeInput({ lookbackDays: 0 }))).toMatchObject({
        ok: false,
        error: { code: "INVALID_CONFIG" },
      });
      expect(planBulk(makeInput({ messageTemplate: "{bad}" }))).toMatchObject({
        ok: false,
        error: { code: "TEMPLATE_INVALID" },
      });
      expect(
        planBulk(
          makeInput({
            lookbackDays: 1,
            maxPerDay: 1,
            items: [makeItem(1), makeItem(2)],
          }),
        ),
      ).toMatchObject({
        ok: false,
        error: { code: "INSUFFICIENT_SLOTS" },
      });
      expect(
        planBulk(
          makeInput({
            window: { startMinutes: 600, endMinutes: 600 },
          }),
        ),
      ).toMatchObject({
        ok: false,
        error: { code: "NO_OVERLAP" },
      });
      expect(
        planBulk(
          makeInput({
            offsetMinutes: 999,
          }),
        ),
      ).toMatchObject({
        ok: false,
        error: { code: "INVALID_CONFIG" },
      });
      expect(
        planBulk(
          makeInput({
            items: [makeItem(1, { repoName: "\n" })],
            messageTemplate: "{repo}",
          }),
        ),
      ).toMatchObject({
        ok: false,
        error: { code: "MESSAGE_REJECTED" },
      });
    });
  });
});
