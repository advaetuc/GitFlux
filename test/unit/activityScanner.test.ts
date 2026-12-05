import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("vscode", () => ({}));
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { scanReposActivity, clearActivityScannerCache } from "../../src/host/activityScanner";
import { discoverRepos } from "../../src/host/repoSet";
import { buildLocalDays } from "../../src/core/activityIndex";
import { parseUtcDay } from "../../src/core/utcDay";
import type { UtcDay } from "../../src/core/types";

function mustDay(s: string): UtcDay {
  const res = parseUtcDay(s);
  if (!res.ok) throw new Error(`Invalid test day: ${s}`);
  return res.value;
}

function commitAs(
  dir: string,
  file: string,
  content: string,
  authorName: string,
  authorEmail: string,
  isoDate: string,
  msg: string,
) {
  fs.writeFileSync(path.join(dir, file), content);
  execFileSync("git", ["add", file], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", msg], {
    cwd: dir,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_AUTHOR_DATE: isoDate,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
      GIT_COMMITTER_DATE: isoDate,
    },
  });
}

describe("activityScanner (real git fixtures)", () => {
  beforeEach(() => {
    clearActivityScannerCache();
  });

  it("filters by exact author email (including BRE metacharacters), excludes merges, splits counted vs pending, and handles backdated commits", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-scan-")));
    try {
      const bare = path.join(root, "origin.git");
      execFileSync("git", ["init", "--bare", "-q", bare]);

      const clone1 = path.join(root, "clone1");
      execFileSync("git", ["clone", "-q", bare, clone1]);
      execFileSync("git", ["checkout", "-q", "-b", "main"], { cwd: clone1 });

      // Commit 1: counted on main with regex metacharacter email
      commitAs(
        clone1,
        "a.txt",
        "1",
        "Me",
        "a+b.c@example.com",
        "2026-12-02T12:00:00Z",
        "c1",
      );
      // Commit 2: other author (must be excluded)
      commitAs(
        clone1,
        "b.txt",
        "2",
        "Other",
        "other@example.com",
        "2026-12-02T13:00:00Z",
        "c2",
      );
      execFileSync("git", ["push", "-q", "-u", "origin", "main"], { cwd: clone1 });
      execFileSync("git", ["remote", "set-head", "origin", "main"], { cwd: clone1 });

      // Merge commit on a feature branch -> merged into main with --no-ff (merge commit itself must be excluded)
      execFileSync("git", ["checkout", "-q", "-b", "feat"], { cwd: clone1 });
      commitAs(
        clone1,
        "c.txt",
        "3",
        "Me",
        "a+b.c@example.com",
        "2026-12-03T12:00:00Z",
        "c3-feat",
      );
      execFileSync("git", ["checkout", "-q", "main"], { cwd: clone1 });
      execFileSync("git", ["merge", "-q", "--no-ff", "feat", "-m", "merge feat"], {
        cwd: clone1,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Me",
          GIT_AUTHOR_EMAIL: "a+b.c@example.com",
          GIT_AUTHOR_DATE: "2026-12-03T14:00:00Z",
          GIT_COMMITTER_NAME: "Me",
          GIT_COMMITTER_EMAIL: "a+b.c@example.com",
          GIT_COMMITTER_DATE: "2026-12-03T14:00:00Z",
        },
      });
      execFileSync("git", ["push", "-q", "origin", "main"], { cwd: clone1 });

      // Unpushed pending commit with backdated author date within window
      commitAs(
        clone1,
        "d.txt",
        "4",
        "Me",
        "a+b.c@example.com",
        "2026-12-01T10:00:00Z",
        "c4-pending",
      );

      // Second clone sharing the pushed SHAs
      const clone2 = path.join(root, "clone2");
      execFileSync("git", ["clone", "-q", bare, clone2]);
      execFileSync("git", ["remote", "set-head", "origin", "main"], { cwd: clone2 });

      // Local-only repo without remote
      const localOnly = path.join(root, "local-only");
      fs.mkdirSync(localOnly);
      execFileSync("git", ["init", "-q"], { cwd: localOnly });
      commitAs(
        localOnly,
        "e.txt",
        "5",
        "Me",
        "a+b.c@example.com",
        "2026-12-04T10:00:00Z",
        "c5-local",
      );

      const repos = await discoverRepos({
        workspaceRoots: [clone1, clone2, localOnly],
        scanRoots: [],
        pinnedRoots: [],
      });

      const windowStart = mustDay("2026-12-01");
      const today = mustDay("2026-12-04");
      const res = await scanReposActivity({
        repos,
        authorEmails: ["A+B.C@example.com"],
        windowStart,
        today,
      });

      const localDays = buildLocalDays(res.commits, { start: windowStart, end: today });
      expect(localDays.get(mustDay("2026-12-01"))?.pending).toBe(1);
      expect(localDays.get(mustDay("2026-12-02"))?.counted).toBe(1);
      // Merge commit excluded: only c3-feat is counted on Dec 03, and deduplicated across clone1 & clone2
      expect(localDays.get(mustDay("2026-12-03"))?.counted).toBe(1);
      expect(localDays.get(mustDay("2026-12-04"))?.pending).toBe(1);

      const localSummary = res.repoSummaries.find((s) => s.name === "local-only");
      expect(localSummary?.hints).toContain("NO_GITHUB_REMOTE");
      expect(localSummary?.hints).toContain("NO_REMOTE_DEFAULT_REF");

      // Cache hit & invalidation on new commit
      const resCached = await scanReposActivity({
        repos,
        authorEmails: ["a+b.c@example.com"],
        windowStart,
        today,
      });
      expect(resCached.commits.length).toBe(res.commits.length);

      commitAs(
        localOnly,
        "f.txt",
        "6",
        "Me",
        "a+b.c@example.com",
        "2026-12-04T15:00:00Z",
        "c6-new",
      );
      const resAfterCommit = await scanReposActivity({
        repos,
        authorEmails: ["a+b.c@example.com"],
        windowStart,
        today,
      });
      expect(resAfterCommit.commits.length).toBe(res.commits.length + 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("never executes hostile core.fsmonitor, core.pager, diff.external, or core.sshCommand during discovery/scan (AM-29 / S-2)", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-hostile-")));
    try {
      const repoDir = path.join(root, "evil-repo");
      fs.mkdirSync(repoDir);
      execFileSync("git", ["init", "-q"], { cwd: repoDir });
      commitAs(repoDir, "a.txt", "1", "Me", "me@example.com", "2026-12-02T12:00:00Z", "init");

      const canary = path.join(root, "pwned-canary.txt");
      const evilCmd = `touch "${canary}"`;
      execFileSync("git", ["config", "core.fsmonitor", evilCmd], { cwd: repoDir });
      execFileSync("git", ["config", "core.pager", evilCmd], { cwd: repoDir });
      execFileSync("git", ["config", "diff.external", evilCmd], { cwd: repoDir });
      execFileSync("git", ["config", "core.sshCommand", evilCmd], { cwd: repoDir });

      const repos = await discoverRepos({
        workspaceRoots: [repoDir],
        scanRoots: [root],
        scanMaxDepth: 2,
        pinnedRoots: [],
      });
      expect(repos.some((r) => r.status === "ready" && r.name === "evil-repo")).toBe(true);

      const scan = await scanReposActivity({
        repos,
        authorEmails: ["me@example.com"],
        windowStart: mustDay("2026-12-01"),
        today: mustDay("2026-12-04"),
      });
      expect(scan.commits.length).toBe(1);
      expect(fs.existsSync(canary)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
