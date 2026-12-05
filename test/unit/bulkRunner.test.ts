import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import type * as vscode from "vscode";

vi.mock("vscode", () => ({}));

import { executeBulkPlan, undoBulkRun, readBulkRunRecords } from "../../src/host/bulkRunner";
import { StateStore } from "../../src/host/stateStore";
import { planBulk } from "../../src/core/bulkPlan";
import { parseUtcDay } from "../../src/core/utcDay";
import type { BulkItem, GitPath, UtcDay } from "../../src/core/types";
import type { Repository } from "../../src/host/vendor/git";

function mustDay(s: string): UtcDay {
  const res = parseUtcDay(s);
  if (!res.ok) throw new Error(`Invalid test day: ${s}`);
  return res.value;
}

function createMemoryMemento(): vscode.Memento {
  const map = new Map<string, unknown>();
  return {
    keys: () => Array.from(map.keys()),
    get: ((k: string) => map.get(k)) as vscode.Memento["get"],
    update: (k, v) => {
      if (v === undefined) map.delete(k);
      else map.set(k, v);
      return Promise.resolve();
    },
  };
}

function makeMockRepo(
  repoRoot: string,
  changes: ReadonlyArray<{ readonly file: string; readonly status: number }> = [],
  pushImpl?: () => Promise<void>,
): Repository {
  const rootUri = { fsPath: repoRoot, scheme: "file" } as vscode.Uri;
  return {
    rootUri,
    state: {
      HEAD: { name: "main", commit: "abc", ahead: 0, behind: 0 },
      refs: [],
      remotes: [{ name: "origin", fetchUrl: "", pushUrl: "", isReadOnly: false }],
      submodules: [],
      workingTreeChanges: changes.map((c) => ({
        uri: { fsPath: path.join(repoRoot, c.file), scheme: "file" },
        status: c.status,
      })),
      indexChanges: [],
      mergeChanges: [],
      onDidChange: () => ({ dispose: () => {} }),
    },
    status: () => Promise.resolve(),
    push: pushImpl ?? (() => Promise.resolve()),
  } as unknown as Repository;
}

function initBaseRepo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "base.txt"), "base\n");
  fs.writeFileSync(path.join(dir, "keep-staged.txt"), "s1\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });
}

describe("bulkRunner (real git fixtures)", () => {
  it("executes a 2-repo bulk plan with --date=raw verification and performs byte-identical undo", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-bulk-")));
    try {
      const r1 = path.join(root, "repo1");
      const r2 = path.join(root, "repo2");
      initBaseRepo(r1);
      initBaseRepo(r2);

      // Repo1: modified + untracked + unrelated pre-staged
      fs.writeFileSync(path.join(r1, "base.txt"), "base-mod\n");
      fs.writeFileSync(path.join(r1, "new1.txt"), "untracked-1\n");
      fs.writeFileSync(path.join(r1, "keep-staged.txt"), "s2-keep\n");
      execFileSync("git", ["add", "keep-staged.txt"], { cwd: r1 });

      // Repo2: modified
      fs.writeFileSync(path.join(r2, "base.txt"), "r2-mod\n");

      const statusBeforeR1 = execFileSync("git", ["status", "--porcelain"], { cwd: r1, encoding: "utf8" });
      const stagedContentBeforeR1 = fs.readFileSync(path.join(r1, "keep-staged.txt"), "utf8");

      const items: BulkItem[] = [
        { repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "base.txt" as GitPath, untracked: false },
        { repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "new1.txt" as GitPath, untracked: true },
        { repoKey: "r2", repoRoot: r2, repoName: "repo2", path: "base.txt" as GitPath, untracked: false },
      ];

      const planRes = planBulk({
        items,
        repoOrder: ["r1", "r2"],
        today: mustDay("2026-12-04"),
        lookbackDays: 10,
        maxPerDay: 1,
        maxCommits: 60,
        skipWeekends: false,
        strategy: "newest-first",
        occupied: new Set(),
        offsetMinutes: 0,
        window: { startMinutes: 570, endMinutes: 1110 },
        seed: 99,
        messageTemplate: "chore({repo}): {name}",
      });
      expect(planRes.ok).toBe(true);
      if (!planRes.ok) return;

      const store = new StateStore(createMemoryMemento());
      const r1Mock = makeMockRepo(r1, [
        { file: "base.txt", status: 5 },
        { file: "new1.txt", status: 7 },
      ]);
      const r2Mock = makeMockRepo(r2, [{ file: "base.txt", status: 5 }]);
      const repoMap = new Map([
        ["r1", { repo: r1Mock, name: "repo1" }],
        ["r2", { repo: r2Mock, name: "repo2" }],
      ]);

      const runRes = await executeBulkPlan({
        gitPath: "git",
        plan: planRes.value,
        repoMap,
        pushAfter: false,
        stateStore: store,
      });

      expect(runRes.ok).toBe(true);
      expect(runRes.completed).toBe(3);

      // Verify --date=raw matches plan timestamps and keep-staged.txt stayed staged
      const r1Log = execFileSync("git", ["log", "-2", "--format=%ad|%cd", "--date=raw"], {
        cwd: r1,
        encoding: "utf8",
      }).trim().split("\n");
      expect(r1Log).toHaveLength(2);
      const r1Commits = planRes.value.commits.filter((c) => c.repoKey === "r1");
      expect(r1Log[0]).toBe(`${String(r1Commits[1]?.timestamp.epochSeconds)} +0000|${String(r1Commits[1]?.timestamp.epochSeconds)} +0000`);
      expect(r1Log[1]).toBe(`${String(r1Commits[0]?.timestamp.epochSeconds)} +0000|${String(r1Commits[0]?.timestamp.epochSeconds)} +0000`);

      const r1PostStatus = execFileSync("git", ["status", "--porcelain"], { cwd: r1, encoding: "utf8" });
      expect(r1PostStatus.trim()).toBe("M  keep-staged.txt");

      // Undo and verify byte-identical restoration
      const undoMap = new Map<string, Repository>([
        ["r1", makeMockRepo(r1)],
        ["r2", makeMockRepo(r2)],
      ]);
      const undoRes = await undoBulkRun("git", undoMap, runRes.runId, store);
      expect(undoRes).toEqual({ ok: true, runId: runRes.runId, undoneRepos: 2 });

      expect(execFileSync("git", ["status", "--porcelain"], { cwd: r1, encoding: "utf8" })).toBe(statusBeforeR1);
      expect(fs.readFileSync(path.join(r1, "keep-staged.txt"), "utf8")).toBe(stagedContentBeforeR1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops on mid-run hook failure while preserving earlier commits and manifest for recovery", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-hook-")));
    try {
      const r1 = path.join(root, "repo1");
      initBaseRepo(r1);
      fs.writeFileSync(path.join(r1, "a.txt"), "1\n");
      fs.writeFileSync(path.join(r1, "b.txt"), "2\n");

      // Pre-commit hook succeeds on first bulk commit, fails on second bulk commit
      const hookPath = path.join(r1, ".git", "hooks", "pre-commit");
      fs.writeFileSync(
        hookPath,
        '#!/bin/sh\nif [ "$(git rev-list --count HEAD)" -ge 2 ]; then echo "pre-commit hook failed" >&2; exit 1; fi\n',
      );
      fs.chmodSync(hookPath, 0o755);

      const planRes = planBulk({
        items: [
          { repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "a.txt" as GitPath, untracked: true },
          { repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "b.txt" as GitPath, untracked: true },
        ],
        repoOrder: ["r1"],
        today: mustDay("2026-12-04"),
        lookbackDays: 5,
        maxPerDay: 1,
        maxCommits: 60,
        skipWeekends: false,
        strategy: "newest-first",
        occupied: new Set(),
        offsetMinutes: 0,
        window: { startMinutes: 570, endMinutes: 1110 },
        seed: 7,
        messageTemplate: "feat: {name}",
      });
      expect(planRes.ok).toBe(true);
      if (!planRes.ok) return;

      const store = new StateStore(createMemoryMemento());
      const res = await executeBulkPlan({
        gitPath: "git",
        plan: planRes.value,
        repoMap: new Map([
          [
            "r1",
            {
              repo: makeMockRepo(r1, [
                { file: "a.txt", status: 7 },
                { file: "b.txt", status: 7 },
              ]),
              name: "repo1",
            },
          ],
        ]),
        pushAfter: false,
        stateStore: store,
      });

      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.code).toBe("HOOK_REJECTED");
      expect(res.completed).toBe(1);
      expect(res.remaining).toBe(1);

      // Interrupted run manifest recorded 1st commit and is undoable
      const records = readBulkRunRecords(store);
      expect(records).toHaveLength(1);
      expect(records[0]?.repos[0]?.commits).toHaveLength(1);

      const undoRes = await undoBulkRun(
        "git",
        new Map([["r1", makeMockRepo(r1)]]),
        res.runId,
        store,
      );
      expect(undoRes.ok).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses stale selection and refuses undo after extra commit (UNDO_HEAD_MOVED) or push (UNDO_PUBLISHED)", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-undo-refuse-")));
    try {
      const bare = path.join(root, "origin.git");
      execFileSync("git", ["init", "--bare", "-q", bare]);
      const r1 = path.join(root, "repo1");
      initBaseRepo(r1);
      execFileSync("git", ["remote", "add", "origin", bare], { cwd: r1 });
      execFileSync("git", ["push", "-q", "-u", "origin", "main"], { cwd: r1 });

      // Stale check: file not modified in working tree
      const stalePlan = planBulk({
        items: [
          { repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "nonexistent.txt" as GitPath, untracked: true },
        ],
        repoOrder: ["r1"],
        today: mustDay("2026-12-04"),
        lookbackDays: 5,
        maxPerDay: 1,
        maxCommits: 60,
        skipWeekends: false,
        strategy: "newest-first",
        occupied: new Set(),
        offsetMinutes: 0,
        window: { startMinutes: 570, endMinutes: 1110 },
        seed: 1,
        messageTemplate: "feat: {name}",
      });
      expect(stalePlan.ok).toBe(true);
      if (!stalePlan.ok) return;

      const store = new StateStore(createMemoryMemento());
      const staleRes = await executeBulkPlan({
        gitPath: "git",
        plan: stalePlan.value,
        repoMap: new Map([["r1", { repo: makeMockRepo(r1), name: "repo1" }]]),
        pushAfter: false,
        stateStore: store,
      });
      expect(staleRes.ok).toBe(false);
      if (!staleRes.ok) expect(staleRes.code).toBe("STALE_SELECTION");

      // Valid commit + push -> undo refused with UNDO_PUBLISHED, or extra commit -> UNDO_HEAD_MOVED
      fs.writeFileSync(path.join(r1, "x.txt"), "x\n");
      const validPlan = planBulk({
        items: [
          { repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "x.txt" as GitPath, untracked: true },
        ],
        repoOrder: ["r1"],
        today: mustDay("2026-12-04"),
        lookbackDays: 5,
        maxPerDay: 1,
        maxCommits: 60,
        skipWeekends: false,
        strategy: "newest-first",
        occupied: new Set(),
        offsetMinutes: 0,
        window: { startMinutes: 570, endMinutes: 1110 },
        seed: 2,
        messageTemplate: "feat: {name}",
      });
      expect(validPlan.ok).toBe(true);
      if (!validPlan.ok) return;

      const runRes = await executeBulkPlan({
        gitPath: "git",
        plan: validPlan.value,
        repoMap: new Map([
          [
            "r1",
            {
              repo: makeMockRepo(r1, [{ file: "x.txt", status: 7 }], () => {
                execFileSync("git", ["push", "-q", "origin", "main"], { cwd: r1 });
                return Promise.resolve();
              }),
              name: "repo1",
            },
          ],
        ]),
        pushAfter: true,
        stateStore: store,
      });
      expect(runRes.ok).toBe(true);

      const undoPub = await undoBulkRun(
        "git",
        new Map([["r1", makeMockRepo(r1)]]),
        runRes.runId,
        store,
      );
      expect(undoPub).toMatchObject({ ok: false, code: "UNDO_PUBLISHED" });

      // Extra local commit -> UNDO_HEAD_MOVED
      fs.writeFileSync(path.join(r1, "extra.txt"), "e\n");
      execFileSync("git", ["add", "extra.txt"], { cwd: r1 });
      execFileSync("git", ["commit", "-q", "-m", "extra"], { cwd: r1 });
      const undoMoved = await undoBulkRun(
        "git",
        new Map([["r1", makeMockRepo(r1)]]),
        runRes.runId,
        store,
      );
      expect(undoMoved).toMatchObject({ ok: false, code: "UNDO_HEAD_MOVED" });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("aborts atomic undo with UNDO_HEAD_MOVED if HEAD moves after preflight without touching index or worktree (AM-30 / S-4)", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-undo-race-")));
    try {
      const r1 = path.join(root, "repo1");
      initBaseRepo(r1);
      fs.writeFileSync(path.join(r1, "a.txt"), "changed-a\n");

      const planRes = planBulk({
        items: [{ repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "a.txt" as GitPath, untracked: true }],
        repoOrder: ["r1"],
        today: mustDay("2026-12-04"),
        lookbackDays: 3,
        maxPerDay: 1,
        maxCommits: 60,
        skipWeekends: false,
        strategy: "newest-first",
        occupied: new Set(),
        offsetMinutes: 0,
        window: { startMinutes: 570, endMinutes: 1110 },
        seed: 7,
        messageTemplate: "feat: {name}",
      });
      expect(planRes.ok).toBe(true);
      if (!planRes.ok) return;

      const store = new StateStore(createMemoryMemento());
      const runRes = await executeBulkPlan({
        gitPath: "git",
        plan: planRes.value,
        repoMap: new Map([["r1", { repo: makeMockRepo(r1, [{ file: "a.txt", status: 7 }]), name: "repo1" }]]),
        pushAfter: false,
        stateStore: store,
      });
      expect(runRes.ok).toBe(true);

      // Wrapper git script that advances HEAD right when `branch -r --contains` runs (simulating a concurrent commit between preflight and update-ref)
      const wrapper = path.join(root, "race-git.sh");
      const marker = path.join(root, "raced");
      fs.writeFileSync(
        wrapper,
        `#!/bin/sh
if [ "$1" = "branch" ] && [ ! -f "${marker}" ]; then
  touch "${marker}"
  git -C "${r1}" commit --allow-empty -q -m "concurrent commit"
fi
exec git "$@"
`,
        "utf8",
      );
      fs.chmodSync(wrapper, 0o755);

      const stagedBefore = execFileSync("git", ["diff", "--cached"], { cwd: r1, encoding: "utf8" });
      const worktreeBefore = fs.readFileSync(path.join(r1, "a.txt"), "utf8");

      const undoRes = await undoBulkRun(wrapper, new Map([["r1", makeMockRepo(r1)]]), runRes.runId, store);
      expect(undoRes).toMatchObject({ ok: false, code: "UNDO_HEAD_MOVED" });

      expect(execFileSync("git", ["diff", "--cached"], { cwd: r1, encoding: "utf8" })).toBe(stagedBefore);
      expect(fs.readFileSync(path.join(r1, "a.txt"), "utf8")).toBe(worktreeBefore);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("times out a hanging repo.push and releases the repository mutex cleanly (S-10)", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-push-timeout-")));
    try {
      const bare = path.join(root, "origin.git");
      execFileSync("git", ["init", "--bare", "-q", bare]);
      const r1 = path.join(root, "repo1");
      initBaseRepo(r1);
      execFileSync("git", ["remote", "add", "origin", bare], { cwd: r1 });
      execFileSync("git", ["push", "-q", "-u", "origin", "main"], { cwd: r1 });

      fs.writeFileSync(path.join(r1, "a.txt"), "changed\n");
      const planRes = planBulk({
        items: [{ repoKey: "r1", repoRoot: r1, repoName: "repo1", path: "a.txt" as GitPath, untracked: true }],
        repoOrder: ["r1"],
        today: mustDay("2026-12-04"),
        lookbackDays: 3,
        maxPerDay: 1,
        maxCommits: 60,
        skipWeekends: false,
        strategy: "newest-first",
        occupied: new Set(),
        offsetMinutes: 0,
        window: { startMinutes: 570, endMinutes: 1110 },
        seed: 7,
        messageTemplate: "feat: {name}",
      });
      expect(planRes.ok).toBe(true);
      if (!planRes.ok) return;

      const store = new StateStore(createMemoryMemento());
      const hangingRepo = makeMockRepo(r1, [{ file: "a.txt", status: 7 }], () => new Promise<void>(() => {}));
      const res = await executeBulkPlan({
        gitPath: "git",
        plan: planRes.value,
        repoMap: new Map([["r1", { repo: hangingRepo, name: "repo1" }]]),
        pushAfter: true,
        pushTimeoutMs: 50,
        stateStore: store,
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.pushErrors).toHaveLength(1);
      expect(res.pushErrors[0]?.message).toContain("timed out");

      // Mutex must be released so subsequent work runs immediately
      const { runUnderMutex } = await import("../../src/host/runner");
      const next = await runUnderMutex("r1", () => Promise.resolve("unlocked"));
      expect(next).toBe("unlocked");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
