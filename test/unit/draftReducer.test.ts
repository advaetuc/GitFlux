import { describe, it, expect } from "vitest";
import {
  draftReducer,
  initialState,
} from "../../src/webview/draftReducer";
import type { HostEnv, RepoSnapshot } from "../../src/shared/protocol";

describe("draftReducer (Phase 3)", () => {
  const sampleEnv: HostEnv = {
    platform: "darwin",
    detectedShell: "zsh",
    shellSetting: "auto",
    includeRepoDirInCopy: true,
    sendToTerminalAvailable: true,
    workingHours: { start: "09:30", end: "18:30" },
    pushDefaultEnabled: true,
    autoRun: false,
    gitVersionOk: true,
  };

  const sampleSnapshot: RepoSnapshot = {
    repoId: "/workspace/repo",
    name: "repo",
    repoRoot: "/workspace/repo",
    revision: 1,
    head: { kind: "branch", name: "main", upstream: "origin/main", ahead: 0, behind: 0 },
    remotes: ["origin"],
    blockers: [],
    files: [
      { path: "src/a.ts", kind: "modified", staged: true, unstaged: false },
      { path: "src/b.ts", kind: "modified", staged: false, unstaged: true },
    ],
  };

  it("initializes state from INIT action", () => {
    const state = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    expect(state.activeRepoId).toBe("/workspace/repo");
    expect(state.snapshot).toEqual(sampleSnapshot);
    expect(state.draft.push.enabled).toBe(true);
    expect(state.draft.push.remote).toBe("origin");
  });

  it("clears selected paths when repo is switched", () => {
    const s1 = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [
        { repoId: "/workspace/repo1", name: "repo1" },
        { repoId: "/workspace/repo2", name: "repo2" },
      ],
      activeRepoId: "/workspace/repo1",
      snapshot: sampleSnapshot,
    });

    const s2 = draftReducer(s1, {
      type: "TOGGLE_PATH",
      path: "src/a.ts",
    });
    expect(s2.draft.paths).toContain("src/a.ts");

    const s3 = draftReducer(s2, {
      type: "SET_REPO",
      repoId: "/workspace/repo2",
    });
    expect(s3.activeRepoId).toBe("/workspace/repo2");
    expect(s3.draft.paths).toEqual([]);
  });

  it("drops selected paths no longer present when a new snapshot arrives and sets notice", () => {
    const s1 = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    const s2 = draftReducer(s1, {
      type: "TOGGLE_PATH",
      path: "src/a.ts",
    });
    expect(s2.draft.paths).toEqual(["src/a.ts"]);

    // New snapshot where src/a.ts is no longer changed
    const newSnapshot: RepoSnapshot = {
      ...sampleSnapshot,
      revision: 2,
      files: [{ path: "src/b.ts", kind: "modified", staged: false, unstaged: true }],
    };

    const s3 = draftReducer(s2, {
      type: "SNAPSHOT",
      snapshot: newSnapshot,
    });

    expect(s3.draft.paths).toEqual([]);
    expect(s3.stalePathsNotice).toMatch(/1 file no longer changed/i);
  });

  it("handles prefix chips: replaces recognized prefix or prepends", () => {
    let s = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    // Empty subject -> prepends
    s = draftReducer(s, { type: "APPLY_PREFIX_CHIP", prefix: "feat:" });
    expect(s.draft.message.subject).toBe("feat: ");

    // Type description
    s = draftReducer(s, { type: "SET_SUBJECT", subject: "feat: add user authentication" });

    // Switch to fix: -> replaces prefix
    s = draftReducer(s, { type: "APPLY_PREFIX_CHIP", prefix: "fix:" });
    expect(s.draft.message.subject).toBe("fix: add user authentication");

    // Switch to docs: -> replaces prefix
    s = draftReducer(s, { type: "APPLY_PREFIX_CHIP", prefix: "docs:" });
    expect(s.draft.message.subject).toBe("docs: add user authentication");
  });

  it("selects all paths and deselects all paths", () => {
    let s = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    s = draftReducer(s, { type: "SELECT_ALL_PATHS", select: true });
    expect(s.draft.paths).toEqual(["src/a.ts", "src/b.ts"]);

    s = draftReducer(s, { type: "SELECT_ALL_PATHS", select: false });
    expect(s.draft.paths).toEqual([]);
  });

  it("recomputes local offset when date changes in local mode", () => {
    let s = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    // Default is local mode
    expect(s.offsetMode).toBe("local");

    // Change date to Jan 15
    s = draftReducer(s, { type: "SET_DATE", year: 2024, month: 1, day: 15 });
    expect(s.draft.when.local.month).toBe(1);
    expect(typeof s.draft.when.offsetMinutes).toBe("number");
  });

  it("picks random time within working hours", () => {
    let s = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    s = draftReducer(s, { type: "RANDOM_WORKING_HOURS" });
    const { hour, minute } = s.draft.when.local;
    const totalMinutes = hour * 60 + minute;
    // Working hours: 09:30 (570 min) to 18:30 (1110 min)
    expect(totalMinutes).toBeGreaterThanOrEqual(570);
    expect(totalMinutes).toBeLessThanOrEqual(1110);
  });

  it("accepts SNAPSHOT when activeRepoId is empty and populates repos", () => {
    expect(initialState.activeRepoId).toBe("");

    const s = draftReducer(initialState, {
      type: "SNAPSHOT",
      snapshot: sampleSnapshot,
    });

    expect(s.activeRepoId).toBe(sampleSnapshot.repoId);
    expect(s.snapshot).toEqual(sampleSnapshot);
    expect(s.repos).toEqual([{ repoId: sampleSnapshot.repoId, name: sampleSnapshot.name }]);
    expect(s.draft.repoId).toBe(sampleSnapshot.repoId);
  });

  it("preserves valid preselected paths when SNAPSHOT arrives", () => {
    // Suppose PRESELECT arrived first
    const preselectedState = draftReducer(initialState, {
      type: "PRESELECT",
      repoId: sampleSnapshot.repoId,
      paths: ["src/a.ts"],
      droppedCount: 0,
    });
    expect(preselectedState.activeRepoId).toBe(sampleSnapshot.repoId);
    expect(preselectedState.draft.paths).toEqual(["src/a.ts"]);

    // Now SNAPSHOT arrives
    const s = draftReducer(preselectedState, {
      type: "SNAPSHOT",
      snapshot: sampleSnapshot,
    });
    expect(s.draft.paths).toEqual(["src/a.ts"]);
  });

  it("switches activeRepoId on cross-repo PRESELECT", () => {
    const s1 = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [
        { repoId: "/workspace/repo1", name: "repo1" },
        { repoId: "/workspace/repo2", name: "repo2" },
      ],
      activeRepoId: "/workspace/repo1",
      snapshot: sampleSnapshot,
    });

    const s2 = draftReducer(s1, {
      type: "PRESELECT",
      repoId: "/workspace/repo2",
      paths: ["other/file.ts"],
      droppedCount: 1,
    });

    expect(s2.activeRepoId).toBe("/workspace/repo2");
    expect(s2.draft.repoId).toBe("/workspace/repo2");
    expect(s2.draft.paths).toEqual(["other/file.ts"]);
    expect(s2.stalePathsNotice).toMatch(/1 file was dropped/i);
  });

  it("drops ACTIVITY for a non-active repoId and accepts for active repoId", () => {
    const s1 = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    // Activity for different repo -> dropped
    const s2 = draftReducer(s1, {
      type: "ACTIVITY",
      repoId: "/workspace/other-repo",
      email: "other@example.com",
      dayCounts: { "2026-03-04": 2 },
    });
    expect(s2.activity).toBeUndefined();

    // Activity for active repo -> stored
    const s3 = draftReducer(s1, {
      type: "ACTIVITY",
      repoId: "/workspace/repo",
      email: "me@example.com",
      dayCounts: { "2026-03-04": 5 },
    });
    expect(s3.activity).toEqual({
      email: "me@example.com",
      dayCounts: { "2026-03-04": 5 },
    });
  });

  it("clears activity when switching repositories via SET_REPO", () => {
    const s1 = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [
        { repoId: "/workspace/repo1", name: "repo1" },
        { repoId: "/workspace/repo2", name: "repo2" },
      ],
      activeRepoId: "/workspace/repo1",
      snapshot: sampleSnapshot,
    });

    const s2 = draftReducer(s1, {
      type: "ACTIVITY",
      repoId: "/workspace/repo1",
      email: "me@example.com",
      dayCounts: { "2026-03-04": 1 },
    });
    expect(s2.activity).toBeDefined();

    const s3 = draftReducer(s2, {
      type: "SET_REPO",
      repoId: "/workspace/repo2",
    });
    expect(s3.activity).toBeUndefined();
  });

  it("SET_DATE_FROM_HEAT updates only year/month/day, preserves hour/minute/second, and recomputes offsetMinutes in local mode", () => {
    const s1 = draftReducer(initialState, {
      type: "INIT",
      env: sampleEnv,
      repos: [{ repoId: "/workspace/repo", name: "repo" }],
      activeRepoId: "/workspace/repo",
      snapshot: sampleSnapshot,
    });

    // Set specific time first
    const s2 = draftReducer(s1, {
      type: "SET_TIME",
      hour: 14,
      minute: 25,
      second: 36,
    });
    expect(s2.draft.when.local.hour).toBe(14);
    expect(s2.draft.when.local.minute).toBe(25);
    expect(s2.draft.when.local.second).toBe(36);
    expect(s2.offsetMode).toBe("local");

    // Dispatch SET_DATE_FROM_HEAT
    const s3 = draftReducer(s2, {
      type: "SET_DATE_FROM_HEAT",
      date: "2026-11-20",
    });

    expect(s3.draft.when.local.year).toBe(2026);
    expect(s3.draft.when.local.month).toBe(11);
    expect(s3.draft.when.local.day).toBe(20);
    // Preserves hour, minute, second
    expect(s3.draft.when.local.hour).toBe(14);
    expect(s3.draft.when.local.minute).toBe(25);
    expect(s3.draft.when.local.second).toBe(36);
    // Recomputes offsetMinutes
    expect(typeof s3.draft.when.offsetMinutes).toBe("number");
  });

  it("handles SET_TAB, ACTIVITY_PROGRESS, ACTIVITY_DATA, ACTIVITY_ERROR, and ActivityGrid keyboard navigation", async () => {
    const { moveGridIndex } = await import("../../src/webview/draftReducer");
    expect(moveGridIndex(10, "ArrowRight", 370)).toBe(17);
    expect(moveGridIndex(10, "ArrowLeft", 370)).toBe(3);
    expect(moveGridIndex(10, "ArrowDown", 370)).toBe(11);
    expect(moveGridIndex(10, "ArrowUp", 370)).toBe(9);
    expect(moveGridIndex(10, "Home", 370)).toBe(0);
    expect(moveGridIndex(10, "End", 370)).toBe(370);
    expect(moveGridIndex(0, "ArrowLeft", 370)).toBe(0);
    expect(moveGridIndex(370, "ArrowRight", 370)).toBe(370);

    let s = draftReducer(initialState, { type: "SET_TAB", tab: "activity" });
    expect(s.activeTab).toBe("activity");

    s = draftReducer(s, {
      type: "ACTIVITY_PROGRESS",
      completed: 1,
      total: 4,
      repoName: "GitFlux",
    });
    expect(s.activityProgress).toEqual({ completed: 1, total: 4, repoName: "GitFlux" });

    s = draftReducer(s, { type: "ACTIVITY_ERROR", message: "scan failed" });
    expect(s.activityProgress).toBeUndefined();
    expect(s.activityError).toBe("scan failed");
  });
});
