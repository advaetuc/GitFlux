import { lstat, readdir } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import type { RepoOrigin, Result, SkipReason } from "../core/types";
import { normalizeFsPath } from "./repoState";
import { READ_ONLY_GIT_FLAGS, runGit } from "./runner";
import type { StateStore } from "./stateStore";

const DEFAULT_MAX_DEPTH = 3;
const DEFAULT_MAX_DIRS = 5000;

const SKIP_DIRS = new Set<string>([
  "node_modules",
  ".git",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  ".venv",
  "__pycache__",
  ".cache",
]);

export interface DiscoveredRepo {
  readonly status: "ready";
  readonly repoKey: string;
  readonly name: string;
  readonly rootPath: string;
  readonly origin: RepoOrigin;
  readonly trusted: boolean;
}

export interface SkippedRepo {
  readonly status: "skipped";
  readonly repoKey: string;
  readonly name: string;
  readonly rootPath: string;
  readonly origin: RepoOrigin;
  readonly trusted: boolean;
  readonly skipReason: SkipReason;
}

export type RepoSetEntry = DiscoveredRepo | SkippedRepo;

export interface DiscoverReposOptions {
  readonly workspaceRoots: readonly string[];
  readonly scanRoots: readonly string[];
  readonly pinnedRoots: readonly string[];
  readonly scanMaxDepth?: number;
  readonly maxDirs?: number;
  readonly gitPath?: string;
  readonly signal?: AbortSignal;
  readonly trustedRepos?: ReadonlySet<string>;
}

function clampDepth(depth: number | undefined): number {
  if (depth === undefined || !Number.isFinite(depth)) return DEFAULT_MAX_DEPTH;
  return Math.min(6, Math.max(1, Math.trunc(depth)));
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function hasGitMarker(dirPath: string): Promise<boolean> {
  try {
    const st = await lstat(path.join(dirPath, ".git"));
    return !st.isSymbolicLink() && (st.isDirectory() || st.isFile());
  } catch {
    return false;
  }
}

async function scanRootBfs(
  scanRoot: string,
  maxDepth: number,
  budget: { remaining: number },
  signal?: AbortSignal,
): Promise<string[]> {
  const found: string[] = [];
  const normRoot = normalizeFsPath(scanRoot);

  try {
    const rootStat = await lstat(normRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return found;
    }
  } catch {
    return found;
  }

  const queue: Array<{ dir: string; depth: number }> = [{ dir: normRoot, depth: 0 }];

  while (queue.length > 0 && budget.remaining > 0) {
    if (signal?.aborted) break;
    const current = queue.shift();
    if (!current) break;

    budget.remaining--;
    await yieldTick();
    if (signal?.aborted) break;

    if (await hasGitMarker(current.dir)) {
      found.push(current.dir);
      continue;
    }

    if (current.depth >= maxDepth) {
      continue;
    }

    let names: string[];
    try {
      names = await readdir(current.dir);
    } catch {
      continue;
    }

    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const childPath = path.join(current.dir, name);
      try {
        const st = await lstat(childPath);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          continue;
        }
        queue.push({ dir: normalizeFsPath(childPath), depth: current.depth + 1 });
      } catch {
        // Ignore unreadable entries
      }
    }
  }

  return found;
}

async function resolveRepoEntry(
  gitPath: string,
  candidateRoot: string,
  origin: RepoOrigin,
  trustedRepos: ReadonlySet<string> | undefined,
  signal?: AbortSignal,
): Promise<RepoSetEntry | undefined> {
  const normRoot = normalizeFsPath(candidateRoot);
  const name = path.basename(normRoot) || normRoot;

  const res = await runGit(
    gitPath,
    [...READ_ONLY_GIT_FLAGS, "rev-parse", "--git-common-dir"],
    {
      cwd: normRoot,
      timeoutMs: 5_000,
      env: { GIT_OPTIONAL_LOCKS: "0" },
      signal,
    },
  );

  if (!res.ok) {
    if (signal?.aborted) {
      return {
        status: "skipped",
        repoKey: normRoot,
        name,
        rootPath: normRoot,
        origin,
        trusted: origin === "workspace" || Boolean(trustedRepos?.has(normRoot)),
        skipReason: "CANCELLED",
      };
    }
    if (/dubious ownership/i.test(res.stderr)) {
      return {
        status: "skipped",
        repoKey: normRoot,
        name,
        rootPath: normRoot,
        origin,
        trusted: origin === "workspace" || Boolean(trustedRepos?.has(normRoot)),
        skipReason: "UNSAFE_OWNERSHIP",
      };
    }
    return undefined;
  }

  const rawCommon = res.stdout.trim();
  const absCommon = path.isAbsolute(rawCommon) ? rawCommon : path.resolve(normRoot, rawCommon);
  const repoKey = normalizeFsPath(absCommon);
  const trusted =
    origin === "workspace" ||
    Boolean(trustedRepos?.has(repoKey)) ||
    Boolean(trustedRepos?.has(normRoot));

  return {
    status: "ready",
    repoKey,
    name,
    rootPath: normRoot,
    origin,
    trusted,
  };
}

/**
 * Discovers repositories from workspace, bounded BFS over `scanRoots`, and pinned repos,
 * deduplicated by normalized `rev-parse --git-common-dir`.
 */
export async function discoverRepos(
  options: DiscoverReposOptions,
): Promise<readonly RepoSetEntry[]> {
  const gitPath = options.gitPath ?? "git";
  const maxDepth = clampDepth(options.scanMaxDepth);
  const budget = { remaining: options.maxDirs ?? DEFAULT_MAX_DIRS };

  const candidates: Array<{ rootPath: string; origin: RepoOrigin }> = [];

  for (const ws of options.workspaceRoots) {
    candidates.push({ rootPath: ws, origin: "workspace" });
  }

  for (const scanRoot of options.scanRoots) {
    if (options.signal?.aborted || budget.remaining <= 0) break;
    const discovered = await scanRootBfs(scanRoot, maxDepth, budget, options.signal);
    for (const d of discovered) {
      candidates.push({ rootPath: d, origin: "scanned" });
    }
  }

  for (const pinned of options.pinnedRoots) {
    candidates.push({ rootPath: pinned, origin: "pinned" });
  }

  const seenKeys = new Set<string>();
  const results: RepoSetEntry[] = [];

  for (const cand of candidates) {
    if (options.signal?.aborted) break;
    const entry = await resolveRepoEntry(
      gitPath,
      cand.rootPath,
      cand.origin,
      options.trustedRepos,
      options.signal,
    );
    if (!entry) continue;
    if (seenKeys.has(entry.repoKey)) continue;
    seenKeys.add(entry.repoKey);
    results.push(entry);
  }

  return results;
}

/**
 * Validates that `folderPath` is a Git repository and pins its top-level root in `StateStore`.
 */
export async function addPinnedRepo(
  gitPath: string,
  folderPath: string,
  stateStore: StateStore,
): Promise<Result<string, "NOT_A_REPO" | "UNSAFE_OWNERSHIP">> {
  const norm = normalizeFsPath(folderPath);
  const res = await runGit(
    gitPath,
    [...READ_ONLY_GIT_FLAGS, "rev-parse", "--show-toplevel"],
    {
      cwd: norm,
      timeoutMs: 5_000,
      env: { GIT_OPTIONAL_LOCKS: "0" },
    },
  );

  if (!res.ok) {
    if (/dubious ownership/i.test(res.stderr)) {
      return { ok: false, error: "UNSAFE_OWNERSHIP" };
    }
    return { ok: false, error: "NOT_A_REPO" };
  }

  const topLevel = normalizeFsPath(res.stdout.trim());
  const existing = stateStore.getPinnedRepos();
  if (!existing.includes(topLevel)) {
    await stateStore.setPinnedRepos([...existing, topLevel]);
  }
  return { ok: true, value: topLevel };
}

/**
 * Requests and persists explicit modal write consent for non-workspace repositories.
 */
export async function ensureRepoWriteConsent(
  repoKey: string,
  rootPath: string,
  origin: RepoOrigin,
  stateStore: StateStore,
  promptFn?: (message: string) => Promise<boolean>,
): Promise<boolean> {
  if (origin === "workspace") {
    return true;
  }
  const trusted = stateStore.getTrustedRepos();
  if (trusted.includes(repoKey)) {
    return true;
  }

  const msg = `GitFlux will run Git in ${rootPath}, including that repository's hooks. Opening it will also show it in Source Control.`;
  const accepted = promptFn
    ? await promptFn(msg)
    : (await vscode.window.showWarningMessage(msg, { modal: true }, "Trust Repository")) ===
      "Trust Repository";

  if (!accepted) {
    return false;
  }

  await stateStore.setTrustedRepos([...trusted, repoKey]);
  return true;
}
