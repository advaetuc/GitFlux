import { describe, it, expect, vi } from "vitest";

vi.mock("vscode", () => ({
  authentication: { getSession: vi.fn(() => Promise.resolve(undefined)) },
  window: { showInputBox: vi.fn(() => Promise.resolve(undefined)) },
}));
import { buildExecPlan, buildAmendExecPlan } from "../../src/core/execPlan";
import { renderShell } from "../../src/core/shellRender";
import type {
  AmendPlan,
  BranchName,
  CommitPlan,
  ExecPlan,
  ExecStep,
  GitPath,
  RemoteName,
  ShellKind,
} from "../../src/core/types";

const ALL_SHELLS: readonly ShellKind[] = [
  "bash",
  "zsh",
  "sh",
  "fish",
  "pwsh",
  "powershell",
  "cmd",
];

function assertStepSafety(step: ExecStep): void {
  for (const arg of step.argv) {
    expect(arg).not.toBe("--no-verify");
    expect(arg).not.toBe("-n");
    expect(arg).not.toBe("--force");
    expect(arg).not.toBe("-f");
    expect(arg).not.toBe("--force-with-lease");
    expect(arg).not.toBe(".");
    expect(arg).not.toBe("-A");

    expect(arg).not.toContain("--no-verify");
    expect(arg).not.toContain("--force");
    expect(arg).not.toContain("--force-with-lease");
  }
}

function assertExecPlanSafety(plan: ExecPlan): void {
  for (const step of plan.steps) {
    assertStepSafety(step);
  }
  if (plan.rollback) {
    assertStepSafety(plan.rollback);
  }
}

function assertRenderSafety(singleLine: string): void {
  expect(singleLine).not.toContain("--no-verify");
  expect(singleLine).not.toContain("--force");
  expect(singleLine).not.toContain("--force-with-lease");
  expect(singleLine).not.toContain("add .");
  expect(singleLine).not.toContain("add -A");

  // Flags cannot appear as standalone CLI option flags (-n or -f)
  expect(singleLine).not.toMatch(/\s-n(\s|$)/);
  expect(singleLine).not.toMatch(/\s-f(\s|$)/);
}

describe("Behavioral Safety Claims", () => {
  const baseCommitPlan: CommitPlan = {
    repoRoot: "/workspace/repo",
    paths: ["src/file1.ts" as GitPath, "src/file2.ts" as GitPath],
    untrackedPaths: [],
    strategy: "only",
    message: { paragraphs: ["feat: add safe commit feature", "Closes #123."] },
    timestamp: {
      iso: "2026-03-02T10:41:07+0530",
      epochSeconds: 1772428267,
      offsetMinutes: 330,
    },
  };

  const baseAmendPlan: AmendPlan = {
    repoRoot: "/workspace/repo",
    timestamp: {
      iso: "2026-03-02T10:41:07+0530",
      epochSeconds: 1772428267,
      offsetMinutes: 330,
    },
  };

  describe("buildExecPlan safety invariants", () => {
    it("never includes forbidden flags in strategy 'only' without untrackedPaths", () => {
      const plan = buildExecPlan({ ...baseCommitPlan, strategy: "only", untrackedPaths: [] });
      assertExecPlanSafety(plan);
    });

    it("never includes forbidden flags in strategy 'only' with untrackedPaths (including rollback)", () => {
      const plan = buildExecPlan({
        ...baseCommitPlan,
        strategy: "only",
        paths: ["src/file1.ts" as GitPath, "untracked.txt" as GitPath],
        untrackedPaths: ["untracked.txt" as GitPath],
      });
      expect(plan.rollback).toBeDefined();
      assertExecPlanSafety(plan);
    });

    it("never includes forbidden flags in strategy 'index' without untrackedPaths", () => {
      const plan = buildExecPlan({ ...baseCommitPlan, strategy: "index", untrackedPaths: [] });
      assertExecPlanSafety(plan);
    });

    it("never includes forbidden flags in strategy 'index' with untrackedPaths", () => {
      const plan = buildExecPlan({
        ...baseCommitPlan,
        strategy: "index",
        paths: ["src/file1.ts" as GitPath, "untracked.txt" as GitPath],
        untrackedPaths: ["untracked.txt" as GitPath],
      });
      assertExecPlanSafety(plan);
    });
  });

  describe("buildAmendExecPlan safety invariants", () => {
    it("never includes forbidden flags when amending HEAD", () => {
      const plan = buildAmendExecPlan(baseAmendPlan);
      assertExecPlanSafety(plan);
      expect(plan.rollback).toBeUndefined();
    });
  });

  describe("renderShell safety invariants across all 7 shells and execution options", () => {
    const strategies = ["only", "index"] as const;
    const untrackedOptions = [
      [],
      ["untracked.txt" as GitPath],
    ];
    const pushOptions = [
      undefined,
      { remote: "origin" as RemoteName, branch: "main" as BranchName, setUpstream: false },
      { remote: "origin" as RemoteName, branch: "feature" as BranchName, setUpstream: true },
    ];
    const repoDirOptions = [true, false];

    for (const shell of ALL_SHELLS) {
      for (const strategy of strategies) {
        for (const untracked of untrackedOptions) {
          for (const push of pushOptions) {
            for (const includeRepoDir of repoDirOptions) {
              const testTitle =
                `shell=${shell} strategy=${strategy} untracked=${String(untracked.length)} ` +
                `push=${push ? (push.setUpstream ? "upstream" : "normal") : "none"} ` +
                `repoDir=${String(includeRepoDir)}`;

              it(`guarantees safety for ${testTitle}`, () => {
                const plan: CommitPlan = {
                  ...baseCommitPlan,
                  strategy,
                  paths: [
                    "src/file1.ts" as GitPath,
                    ...(untracked.length > 0 ? untracked : []),
                  ],
                  untrackedPaths: untracked,
                  ...(push ? { push } : {}),
                };

                const res = renderShell(plan, shell, { includeRepoDir });
                expect(res.ok).toBe(true);
                if (res.ok) {
                  assertRenderSafety(res.value.singleLine);
                }
              });
            }
          }
        }
      }
    }
  });

  describe("Phase 7 (v2 Identity Check) Safety Claims", () => {
    it("provider = off makes zero fetch calls", async () => {
      const { inspectIdentity } = await import("../../src/host/identityService");
      const { GitHubAuthService } = await import("../../src/host/githubAuth");
      const { StateStore } = await import("../../src/host/stateStore");
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");
      const cp = await import("node:child_process");

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-sc-off-"));
      let fetchCalled = false;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (() => {
        fetchCalled = true;
        return Promise.reject(new Error("unexpected fetch"));
      }) as typeof fetch;
      try {
        cp.execFileSync("git", ["init"], { cwd: dir });
        const mockMemento = {
          keys: () => [],
          get: () => undefined,
          update: () => Promise.resolve(),
        };
        const mockSecrets = {
          get: () => Promise.resolve(undefined),
          store: () => Promise.resolve(),
          delete: () => Promise.resolve(),
          onDidChange: () => ({ dispose: () => {} }),
        };
        const auth = new GitHubAuthService(dir, mockSecrets as never);
        const store = new StateStore(mockMemento as never);

        const report = await inspectIdentity({
          gitPath: "git",
          repoRoot: dir,
          remoteUrls: ["https://github.com/advaetuc/GitFlux.git"],
          providerSetting: "off",
          authService: auth,
          stateStore: store,
          globalStoragePath: dir,
        });

        expect(report.account).toBeUndefined();
        expect(fetchCalled).toBe(false);
      } finally {
        globalThis.fetch = origFetch;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("tokens never appear in logs or errors via redactSecrets", async () => {
      const { redactSecrets } = await import("../../src/host/githubClient");
      const samples = [
        "ghp_1234567890abcdefghij1234",
        "github_pat_1234567890_abcdefghij1234",
        "gho_1234567890abcdefghij",
        "ghu_1234567890abcdefghij",
      ];
      for (const tok of samples) {
        const out = redactSecrets(`Authorization: Bearer ${tok} failed (${tok})`);
        expect(out).not.toContain(tok);
      }
    });

    it("no WebviewToHost message ever accepts a token field", async () => {
      const { isWebviewToHost } = await import("../../src/host/messages");
      const types = [
        { type: "tab", tab: "identity" },
        { type: "identity.refresh" },
        { type: "identity.signIn" },
        { type: "identity.useProvider", provider: "pat" },
        { type: "identity.setToken" },
        { type: "identity.clearToken" },
        { type: "identity.publicProbe" },
        { type: "identity.confirm", confirmed: true },
      ];
      for (const msg of types) {
        expect(isWebviewToHost({ ...msg, token: "ghp_1234567890abcdefghij" })).toBe(false);
      }
    });
  });

  describe("Phase 8 (v2 Activity Map) Safety Claims", () => {
    it("activityScanner never writes to repos, never runs git fetch, and provider = off makes zero network calls", async () => {
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");
      const cp = await import("node:child_process");
      const { buildActivityData } = await import("../../src/host/activityService");
      const { GitHubAuthService } = await import("../../src/host/githubAuth");
      const { StateStore } = await import("../../src/host/stateStore");

      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-sc-act-")));
      let fetchCalled = false;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (() => {
        fetchCalled = true;
        return Promise.reject(new Error("unexpected fetch"));
      }) as typeof fetch;

      try {
        cp.execFileSync("git", ["init", "-q"], { cwd: dir });
        cp.execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
        cp.execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
        fs.writeFileSync(path.join(dir, "a.txt"), "1");
        cp.execFileSync("git", ["add", "a.txt"], { cwd: dir });
        cp.execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
        // Dirty working tree file that must remain untouched
        fs.writeFileSync(path.join(dir, "dirty.txt"), "unsaved");

        const headBefore = cp.execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
        const statusBefore = cp.execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });

        const mockMemento = {
          keys: () => [],
          get: () => undefined,
          update: () => Promise.resolve(),
        };
        const mockSecrets = {
          get: () => Promise.resolve(undefined),
          store: () => Promise.resolve(),
          delete: () => Promise.resolve(),
          onDidChange: () => ({ dispose: () => {} }),
        };

        const data = await buildActivityData({
          workspaceRoots: [dir],
          scanRoots: [],
          pinnedRoots: [],
          extraEmails: [],
          providerSetting: "off",
          authService: new GitHubAuthService(dir, mockSecrets as never),
          stateStore: new StateStore(mockMemento as never),
          globalStoragePath: dir,
        });

        const headAfter = cp.execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
        const statusAfter = cp.execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });

        expect(headAfter).toBe(headBefore);
        expect(statusAfter).toBe(statusBefore);
        expect(data.githubAvailable).toBe(false);
        expect(fetchCalled).toBe(false);
      } finally {
        globalThis.fetch = origFetch;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("Phase 9 (v2 Backlog Spread §7.9) Safety Claims", () => {
    it("package.json has zero runtime dependencies", async () => {
      const fs = await import("node:fs");
      const path = await import("node:path");
      const pkg = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"),
      ) as { dependencies?: Record<string, string> };
      expect(pkg.dependencies ?? {}).toEqual({});
    });

    it("bulkRunner.ts never emits --allow-empty, --hard, --no-verify, or --force and never writes file contents", async () => {
      const fs = await import("node:fs");
      const path = await import("node:path");
      const src = fs.readFileSync(path.resolve(__dirname, "../../src/host/bulkRunner.ts"), "utf8");

      expect(src).not.toContain("--allow-empty");
      expect(src).not.toContain("--hard");
      expect(src).not.toContain("--no-verify");
      expect(src).not.toContain("--force");
      expect(src).not.toMatch(/\b(?:writeFile|writeFileSync|appendFile|createWriteStream)\b/);
    });

    it("planBulk enforces maxCommits cap without silent truncation", async () => {
      const { planBulk } = await import("../../src/core/bulkPlan");
      const { parseUtcDay } = await import("../../src/core/utcDay");
      const todayRes = parseUtcDay("2026-12-04");
      if (!todayRes.ok) throw new Error("bad day");

      const items = Array.from({ length: 5 }, (_, i) => ({
        repoKey: "r1",
        repoRoot: "/repo",
        repoName: "repo",
        path: `f${String(i)}.ts` as GitPath,
        untracked: true,
      }));

      const res = planBulk({
        items,
        repoOrder: ["r1"],
        today: todayRes.value,
        lookbackDays: 10,
        maxPerDay: 1,
        maxCommits: 4,
        skipWeekends: false,
        strategy: "newest-first",
        occupied: new Set(),
        offsetMinutes: 0,
        window: { startMinutes: 570, endMinutes: 1110 },
        seed: 1,
        messageTemplate: "chore: {name}",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("TOO_MANY_COMMITS");
      }
    });
  });
});
