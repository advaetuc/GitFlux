import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import type * as vscode from "vscode";

vi.mock("vscode", () => ({}));

import { discoverRepos, addPinnedRepo, ensureRepoWriteConsent } from "../../src/host/repoSet";
import { StateStore } from "../../src/host/stateStore";

function initCommitRepo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "file.txt"), "hello\n");
  execFileSync("git", ["add", "file.txt"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

describe("repoSet", () => {
  it("handles nested repos, symlink loops, excluded folders, depth limits, and directory caps", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-reposet-")));
    try {
      // 1. Top-level repo with nested repo inside (should stop at parent)
      const parentRepo = path.join(root, "parent-repo");
      initCommitRepo(parentRepo);
      initCommitRepo(path.join(parentRepo, "nested-repo"));

      // 2. Excluded folder containing a repo (should be skipped)
      initCommitRepo(path.join(root, "node_modules", "ignored-repo"));
      initCommitRepo(path.join(root, "dist", "ignored-dist-repo"));

      // 3. Depth 2 repo (within depth 3) vs Depth 4 repo (beyond depth 2)
      const depth2 = path.join(root, "group", "depth2-repo");
      initCommitRepo(depth2);
      const depth4 = path.join(root, "a", "b", "c", "depth4-repo");
      initCommitRepo(depth4);

      // 4. Symlink loop pointing back to root
      fs.symlinkSync(root, path.join(root, "loop-link"));

      const foundDepth2 = await discoverRepos({
        workspaceRoots: [],
        scanRoots: [root],
        pinnedRoots: [],
        scanMaxDepth: 2,
      });

      const names = foundDepth2.map((r) => r.name).sort();
      expect(names).toEqual(["depth2-repo", "parent-repo"]);
      expect(foundDepth2.every((r) => r.origin === "scanned")).toBe(true);

      // 5. Directory cap stops traversal early
      const capped = await discoverRepos({
        workspaceRoots: [],
        scanRoots: [root],
        pinnedRoots: [],
        scanMaxDepth: 6,
        maxDirs: 1,
      });
      expect(capped.length).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("deduplicates git worktrees by common-dir and recognizes submodules (.git file)", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-wt-")));
    try {
      const mainRepo = path.join(root, "main-repo");
      initCommitRepo(mainRepo);

      const worktreeDir = path.join(root, "wt-branch");
      execFileSync("git", ["worktree", "add", "-b", "feat/wt", worktreeDir], { cwd: mainRepo });

      // Submodule-like repo with .git file (worktree already uses a .git file!)
      expect(fs.lstatSync(path.join(worktreeDir, ".git")).isFile()).toBe(true);

      const entries = await discoverRepos({
        workspaceRoots: [mainRepo],
        scanRoots: [root],
        pinnedRoots: [worktreeDir],
        scanMaxDepth: 2,
      });

      // mainRepo (workspace) and worktreeDir share the same --git-common-dir -> deduplicated to 1
      expect(entries).toHaveLength(1);
      expect(entries[0]?.origin).toBe("workspace");
      expect(entries[0]?.trusted).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("pins valid repositories and rejects non-repositories via addPinnedRepo", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-pin-")));
    try {
      const repo = path.join(root, "my-repo");
      const sub = path.join(repo, "sub");
      initCommitRepo(repo);
      fs.mkdirSync(sub);

      const nonRepo = path.join(root, "plain-dir");
      fs.mkdirSync(nonRepo);

      const map = new Map<string, unknown>();
      const memento: vscode.Memento = {
        keys: () => Array.from(map.keys()),
        get: ((k: string) => map.get(k)) as vscode.Memento["get"],
        update: (k, v) => {
          map.set(k, v);
          return Promise.resolve();
        },
      };
      const store = new StateStore(memento);

      const bad = await addPinnedRepo("git", nonRepo, store);
      expect(bad).toEqual({ ok: false, error: "NOT_A_REPO" });

      const good = await addPinnedRepo("git", sub, store);
      expect(good.ok).toBe(true);
      expect(store.getPinnedRepos()).toHaveLength(1);

      // Write consent: workspace skips prompt; scanned/pinned prompts once and persists
      expect(await ensureRepoWriteConsent("k1", repo, "workspace", store)).toBe(true);
      expect(
        await ensureRepoWriteConsent("k2", repo, "scanned", store, () => Promise.resolve(false)),
      ).toBe(false);
      expect(
        await ensureRepoWriteConsent("k2", repo, "scanned", store, (msg) => {
          expect(msg).toContain("including that repository's hooks");
          return Promise.resolve(true);
        }),
      ).toBe(true);
      expect(
        await ensureRepoWriteConsent("k2", repo, "scanned", store, () => {
          throw new Error("should not re-prompt");
        }),
      ).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
