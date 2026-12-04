import type { GitHubRemote, RepoOrigin, SkipReason, UtcDay } from "../core/types";
import { escapeBre, type LocalCommitSample } from "../core/activityIndex";
import { fnv1a32 } from "../core/planHash";
import { parseGitHubRemote } from "../core/remoteUrl";
import { addDays, dayStartEpoch } from "../core/utcDay";
import { parseGitVersion } from "./gitApi";
import { readGit } from "./runner";
import type { RepoSetEntry } from "./repoSet";

const SCAN_TIMEOUT_MS = 30_000;
const SCAN_ENV = { GIT_OPTIONAL_LOCKS: "0" };
const CONCURRENCY_POOL = 4;
const MAX_AUTHOR_FLAGS = 20;

export type LocalRepoHint =
  | "NO_GITHUB_REMOTE"
  | "NO_REMOTE_DEFAULT_REF"
  | "CHECKED_OUT_NOT_DEFAULT"
  | "SHALLOW"
  | "FORK"
  | "ARCHIVED"
  | "PRIVATE";

export interface ScannedRepoSummary {
  readonly repoKey: string;
  readonly name: string;
  readonly rootPath: string;
  readonly origin: RepoOrigin;
  readonly counted: number;
  readonly pending: number;
  readonly remote?: GitHubRemote;
  readonly hints: readonly LocalRepoHint[];
  readonly skipReason?: SkipReason;
}

export interface ScanReposOptions {
  readonly repos: readonly RepoSetEntry[];
  readonly authorEmails: readonly string[];
  readonly windowStart: UtcDay;
  readonly today: UtcDay;
  readonly gitPath?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (completed: number, total: number, repoName: string) => void;
}

export interface ScanReposResult {
  readonly commits: readonly LocalCommitSample[];
  readonly repoSummaries: readonly ScannedRepoSummary[];
}

interface RepoScanCacheEntry {
  readonly cacheKey: string;
  readonly commits: readonly LocalCommitSample[];
  readonly summary: ScannedRepoSummary;
}

const repoScanCache = new Map<string, RepoScanCacheEntry>();
const gitSinceFilterSupport = new Map<string, boolean>();

export function clearActivityScannerCache(): void {
  repoScanCache.clear();
  gitSinceFilterSupport.clear();
}

export function parseAuthorLogLines(
  stdout: string,
): Array<{ sha: string; epochSeconds: number; authorEmail: string }> {
  const out: Array<{ sha: string; epochSeconds: number; authorEmail: string }> = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\x1f");
    if (parts.length < 3) continue;
    const sha = (parts[0] ?? "").trim();
    const epochStr = (parts[1] ?? "").trim();
    const email = (parts[2] ?? "").trim().toLowerCase();
    const epochSeconds = Number(epochStr);
    if (!sha || !Number.isInteger(epochSeconds) || !email) continue;
    out.push({ sha, epochSeconds, authorEmail: email });
  }
  return out;
}

async function supportsSinceAsFilter(gitPath: string, cwd: string): Promise<boolean> {
  const cached = gitSinceFilterSupport.get(gitPath);
  if (cached !== undefined) return cached;

  const verRes = await readGit(gitPath, cwd, ["--version"], {
    timeoutMs: 5_000,
    env: SCAN_ENV,
  });
  let supported = false;
  if (verRes.ok) {
    const parsed = parseGitVersion(verRes.value);
    if (parsed && (parsed.major > 2 || (parsed.major === 2 && parsed.minor >= 38))) {
      supported = true;
    }
  }
  gitSinceFilterSupport.set(gitPath, supported);
  return supported;
}

function chunkEmails(emails: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < emails.length; i += MAX_AUTHOR_FLAGS) {
    chunks.push(emails.slice(i, i + MAX_AUTHOR_FLAGS));
  }
  return chunks;
}

async function queryCommits(
  gitPath: string,
  repoRoot: string,
  repoKey: string,
  sinceFlag: string,
  emailChunks: readonly (readonly string[])[],
  emailSet: ReadonlySet<string>,
  minEpoch: number,
  maxEpoch: number,
  refArgs: readonly string[],
  state: "counted" | "pending",
): Promise<LocalCommitSample[]> {
  const results: LocalCommitSample[] = [];
  const seen = new Set<string>();

  for (const chunk of emailChunks) {
    const authorFlags = chunk.map((e) => `--author=<${escapeBre(e)}>`);
    const argv = [
      "-c",
      "core.fsmonitor=false",
      "log",
      "--no-merges",
      "--regexp-ignore-case",
      sinceFlag,
      "--format=%H%x1f%at%x1f%ae",
      ...authorFlags,
      ...refArgs,
    ];

    const res = await readGit(gitPath, repoRoot, argv, {
      timeoutMs: SCAN_TIMEOUT_MS,
      env: SCAN_ENV,
    });
    if (!res.ok) continue;

    for (const row of parseAuthorLogLines(res.value)) {
      if (!emailSet.has(row.authorEmail)) continue;
      if (row.epochSeconds < minEpoch || row.epochSeconds > maxEpoch) continue;
      if (seen.has(row.sha)) continue;
      seen.add(row.sha);
      results.push({
        sha: row.sha,
        epochSeconds: row.epochSeconds,
        repoKey,
        state,
      });
    }
  }

  return results;
}

async function scanSingleRepo(
  entry: RepoSetEntry,
  gitPath: string,
  emailSet: ReadonlySet<string>,
  emailChunks: readonly (readonly string[])[],
  identitySetHash: string,
  windowStart: UtcDay,
  today: UtcDay,
  sinceFlag: string,
  signal?: AbortSignal,
): Promise<{ commits: readonly LocalCommitSample[]; summary: ScannedRepoSummary }> {
  if (entry.status === "skipped") {
    return {
      commits: [],
      summary: {
        repoKey: entry.repoKey,
        name: entry.name,
        rootPath: entry.rootPath,
        origin: entry.origin,
        counted: 0,
        pending: 0,
        hints: [],
        skipReason: entry.skipReason,
      },
    };
  }

  if (signal?.aborted) {
    return {
      commits: [],
      summary: {
        repoKey: entry.repoKey,
        name: entry.name,
        rootPath: entry.rootPath,
        origin: entry.origin,
        counted: 0,
        pending: 0,
        hints: [],
        skipReason: "CANCELLED",
      },
    };
  }

  if (emailSet.size === 0) {
    return {
      commits: [],
      summary: {
        repoKey: entry.repoKey,
        name: entry.name,
        rootPath: entry.rootPath,
        origin: entry.origin,
        counted: 0,
        pending: 0,
        hints: [],
        skipReason: "NO_EMAIL",
      },
    };
  }

  // Check unborn HEAD
  const headRes = await readGit(
    gitPath,
    entry.rootPath,
    ["-c", "core.fsmonitor=false", "rev-parse", "--verify", "HEAD"],
    { timeoutMs: SCAN_TIMEOUT_MS, env: SCAN_ENV },
  );
  if (!headRes.ok) {
    return {
      commits: [],
      summary: {
        repoKey: entry.repoKey,
        name: entry.name,
        rootPath: entry.rootPath,
        origin: entry.origin,
        counted: 0,
        pending: 0,
        hints: [],
        skipReason: headRes.error === "TIMEOUT" ? "TIMEOUT" : "UNBORN",
      },
    };
  }

  // Cache key: repoKey | sha(for-each-ref refs/heads refs/remotes) | identitySetHash | windowStart
  const refsRes = await readGit(
    gitPath,
    entry.rootPath,
    ["-c", "core.fsmonitor=false", "for-each-ref", "refs/heads", "refs/remotes"],
    { timeoutMs: SCAN_TIMEOUT_MS, env: SCAN_ENV },
  );
  const refsHash = fnv1a32(refsRes.ok ? refsRes.value : "");
  const cacheKey = `${entry.repoKey}|${refsHash}|${identitySetHash}|${windowStart}|${today}`;
  const cached = repoScanCache.get(entry.repoKey);
  if (cached && cached.cacheKey === cacheKey) {
    return { commits: cached.commits, summary: cached.summary };
  }

  const hints: LocalRepoHint[] = [];

  // Shallow check
  const shallowRes = await readGit(
    gitPath,
    entry.rootPath,
    ["-c", "core.fsmonitor=false", "rev-parse", "--is-shallow-repository"],
    { timeoutMs: SCAN_TIMEOUT_MS, env: SCAN_ENV },
  );
  if (shallowRes.ok && shallowRes.value.trim() === "true") {
    hints.push("SHALLOW");
  }

  // Remote & default ref resolution
  const remotesRes = await readGit(
    gitPath,
    entry.rootPath,
    ["-c", "core.fsmonitor=false", "remote"],
    { timeoutMs: SCAN_TIMEOUT_MS, env: SCAN_ENV },
  );
  const remotes = remotesRes.ok
    ? remotesRes.value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const primaryRemote = remotes.includes("origin") ? "origin" : remotes[0];

  let ghRemote: GitHubRemote | undefined;
  for (const rName of remotes) {
    const urlRes = await readGit(
      gitPath,
      entry.rootPath,
      ["-c", "core.fsmonitor=false", "remote", "get-url", rName],
      { timeoutMs: SCAN_TIMEOUT_MS, env: SCAN_ENV },
    );
    if (urlRes.ok) {
      const parsed = parseGitHubRemote(urlRes.value.trim());
      if (parsed) {
        ghRemote = parsed;
        break;
      }
    }
  }
  if (!ghRemote) {
    hints.push("NO_GITHUB_REMOTE");
  }

  let defaultRef: string | undefined;
  if (primaryRemote) {
    const symRes = await readGit(
      gitPath,
      entry.rootPath,
      ["-c", "core.fsmonitor=false", "symbolic-ref", "-q", "--short", `refs/remotes/${primaryRemote}/HEAD`],
      { timeoutMs: SCAN_TIMEOUT_MS, env: SCAN_ENV },
    );
    if (symRes.ok && symRes.value.trim()) {
      defaultRef = symRes.value.trim();
    }
  }

  if (!defaultRef) {
    hints.push("NO_REMOTE_DEFAULT_REF");
  } else {
    const headBranchRes = await readGit(
      gitPath,
      entry.rootPath,
      ["-c", "core.fsmonitor=false", "symbolic-ref", "--short", "HEAD"],
      { timeoutMs: SCAN_TIMEOUT_MS, env: SCAN_ENV },
    );
    const defaultShort = defaultRef.includes("/")
      ? defaultRef.slice(defaultRef.indexOf("/") + 1)
      : defaultRef;
    if (headBranchRes.ok && headBranchRes.value.trim() !== defaultShort) {
      hints.push("CHECKED_OUT_NOT_DEFAULT");
    }
  }

  const minEpoch = dayStartEpoch(windowStart);
  const maxEpoch = dayStartEpoch(today) + 86_399;

  const countedCommits = defaultRef
    ? await queryCommits(
        gitPath,
        entry.rootPath,
        entry.repoKey,
        sinceFlag,
        emailChunks,
        emailSet,
        minEpoch,
        maxEpoch,
        [defaultRef],
        "counted",
      )
    : [];

  const pendingRefArgs = defaultRef
    ? ["--branches", "HEAD", "--not", defaultRef]
    : ["--branches", "HEAD"];
  const pendingCommits = await queryCommits(
    gitPath,
    entry.rootPath,
    entry.repoKey,
    sinceFlag,
    emailChunks,
    emailSet,
    minEpoch,
    maxEpoch,
    pendingRefArgs,
    "pending",
  );

  const commits = [...countedCommits, ...pendingCommits];
  const summary: ScannedRepoSummary = {
    repoKey: entry.repoKey,
    name: entry.name,
    rootPath: entry.rootPath,
    origin: entry.origin,
    counted: countedCommits.length,
    pending: pendingCommits.length,
    ...(ghRemote !== undefined ? { remote: ghRemote } : {}),
    hints,
  };

  repoScanCache.set(entry.repoKey, { cacheKey, commits, summary });
  return { commits, summary };
}

/**
 * Scans multiple repositories in parallel (pool of 4) for local counted and pending commits.
 */
export async function scanReposActivity(options: ScanReposOptions): Promise<ScanReposResult> {
  const gitPath = options.gitPath ?? "git";
  const normalizedEmails = Array.from(
    new Set(
      options.authorEmails
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.length > 0),
    ),
  ).sort();
  const emailSet = new Set<string>(normalizedEmails);
  const emailChunks = chunkEmails(normalizedEmails);
  const identitySetHash = fnv1a32(normalizedEmails.join(","));

  const firstReady = options.repos.find((r) => r.status === "ready");
  const useSinceAsFilter = firstReady
    ? await supportsSinceAsFilter(gitPath, firstReady.rootPath)
    : true;
  const sinceDate = `${addDays(options.windowStart, -31)}T00:00:00Z`;
  const sinceFlag = useSinceAsFilter
    ? `--since-as-filter=${sinceDate}`
    : `--since=${sinceDate}`;

  const allCommits: LocalCommitSample[] = [];
  const repoSummaries: ScannedRepoSummary[] = new Array<ScannedRepoSummary>(options.repos.length);
  let nextIdx = 0;
  let completed = 0;
  const total = options.repos.length;

  async function worker(): Promise<void> {
    while (nextIdx < options.repos.length) {
      if (options.signal?.aborted) break;
      const idx = nextIdx++;
      const entry = options.repos[idx];
      if (!entry) continue;

      const res = await scanSingleRepo(
        entry,
        gitPath,
        emailSet,
        emailChunks,
        identitySetHash,
        options.windowStart,
        options.today,
        sinceFlag,
        options.signal,
      );
      repoSummaries[idx] = res.summary;
      allCommits.push(...res.commits);
      completed++;
      options.onProgress?.(completed, total, entry.name);
    }
  }

  const workerCount = Math.min(CONCURRENCY_POOL, Math.max(1, options.repos.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    commits: allCommits,
    repoSummaries: repoSummaries.filter(Boolean),
  };
}
