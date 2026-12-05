import * as crypto from "node:crypto";
import * as path from "node:path";
import type {
  ActivityData,
  BulkCommit,
  BulkItem,
  BulkPlan,
  BulkPlanError,
  CommitPlan,
  DayClass,
  ErrorCode,
  GitPath,
  Result,
  TimeWindow,
  UtcDay,
} from "../core/types";
import { occupiedDays } from "../core/activityIndex";
import { planBulk } from "../core/bulkPlan";
import { utcDayOf } from "../core/utcDay";
import type {
  BulkCandidateFile,
  BulkDraft,
  BulkRepoOption,
  BulkRunResult,
  UndoableBulkRunSummary,
} from "../shared/protocol";
import { buildRepoSnapshot, normalizeFsPath } from "./repoState";
import { executePlanLocked, readGit, runGit, runUnderMutex, sanitizeStderr } from "./runner";
import type { StateStore } from "./stateStore";
import type { API as GitAPI, Repository } from "./vendor/git";

export interface BulkRepoRunRecord {
  readonly repoKey: string;
  readonly repoRoot: string;
  readonly repoName: string;
  readonly baseSha: string;
  readonly commits: readonly { readonly sha: string; readonly paths: readonly string[] }[];
  readonly pushed: boolean;
  readonly undone: boolean;
}

export interface BulkRunRecord {
  readonly runId: string;
  readonly createdAtEpoch: number;
  readonly planHash: string;
  readonly repos: readonly BulkRepoRunRecord[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function readBulkRunRecords(stateStore: StateStore): BulkRunRecord[] {
  const out: BulkRunRecord[] = [];
  for (const item of stateStore.getBulkRuns()) {
    if (!isRecord(item) || typeof item["runId"] !== "string" || typeof item["createdAtEpoch"] !== "number" || typeof item["planHash"] !== "string" || !Array.isArray(item["repos"])) continue;
    const repos: BulkRepoRunRecord[] = [];
    for (const r of item["repos"]) {
      if (!isRecord(r) || typeof r["repoKey"] !== "string" || typeof r["repoRoot"] !== "string" || typeof r["repoName"] !== "string" || typeof r["baseSha"] !== "string" || !Array.isArray(r["commits"]) || typeof r["pushed"] !== "boolean" || typeof r["undone"] !== "boolean") continue;
      const commits = r["commits"]
        .filter((c): c is Record<string, unknown> => isRecord(c) && typeof c["sha"] === "string" && Array.isArray(c["paths"]))
        .map((c) => ({ sha: c["sha"] as string, paths: (c["paths"] as unknown[]).filter((p): p is string => typeof p === "string") }));
      repos.push({ repoKey: r["repoKey"], repoRoot: r["repoRoot"], repoName: r["repoName"], baseSha: r["baseSha"], commits, pushed: r["pushed"], undone: r["undone"] });
    }
    out.push({ runId: item["runId"], createdAtEpoch: item["createdAtEpoch"], planHash: item["planHash"], repos });
  }
  return out;
}

async function saveRunRecord(stateStore: StateStore, record: BulkRunRecord): Promise<void> {
  const existing = readBulkRunRecords(stateStore).filter((r) => r.runId !== record.runId);
  const next = [record, ...existing].slice(0, 5);
  await stateStore.setBulkRuns(next);
}

export interface ExecuteBulkPlanOptions {
  readonly gitPath: string;
  readonly plan: BulkPlan;
  readonly repoMap: ReadonlyMap<string, { readonly repo: Repository; readonly name: string }>;
  readonly pushAfter: boolean;
  readonly stateStore: StateStore;
  readonly signal?: AbortSignal;
  readonly pushTimeoutMs?: number;
  readonly onProgress?: (done: number, total: number, repoName: string, file: string) => void;
}

const DEFAULT_PUSH_TIMEOUT_MS = 60_000;

function pushWithTimeout(
  repo: Repository,
  remote: string,
  branch: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Push cancelled."));
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("Push cancelled."));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      reject(new Error(`Push timed out after ${String(timeoutMs)} ms.`));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });

    Promise.resolve(repo.push(remote, branch, false)).then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export async function executeBulkPlan(
  options: ExecuteBulkPlanOptions,
): Promise<BulkRunResult> {
  const {
    gitPath,
    plan,
    repoMap,
    pushAfter,
    stateStore,
    signal,
    pushTimeoutMs = DEFAULT_PUSH_TIMEOUT_MS,
    onProgress,
  } = options;
  const runId = crypto.randomUUID();
  const total = plan.commits.length;
  let completed = 0;

  // Group commits by repoKey in execution order
  const batches: Array<{ repoKey: string; commits: BulkCommit[] }> = [];
  for (const commit of plan.commits) {
    const last = batches[batches.length - 1];
    if (last && last.repoKey === commit.repoKey) {
      last.commits.push(commit);
    } else {
      batches.push({ repoKey: commit.repoKey, commits: [commit] });
    }
  }

  const recordRepos: BulkRepoRunRecord[] = [];
  const pushErrors: Array<{ repoKey: string; message: string }> = [];
  const failRun = (
    code: ErrorCode,
    message: string,
    failedAt?: { readonly repoKey: string; readonly path: string },
  ): BulkRunResult => ({
    ok: false,
    runId,
    code,
    message,
    completed,
    total,
    remaining: total - completed,
    ...(failedAt ? { failedAt } : {}),
    pushErrors,
  });

  for (const batch of batches) {
    if (signal?.aborted) {
      return failRun("CANCELLED", "Bulk run cancelled.");
    }

    const entry = repoMap.get(batch.repoKey);
    if (!entry) {
      return failRun("INTERNAL", `Repository ${batch.repoKey} is not open.`, {
        repoKey: batch.repoKey,
        path: batch.commits[0]?.paths[0] ?? "",
      });
    }

    const { repo, name: repoName } = entry;
    const repoRoot = batch.commits[0]?.repoRoot ?? repo.rootUri.fsPath;

    const failBatch = (
      code: ErrorCode,
      message: string,
      failedPath = batch.commits[0]?.paths[0] ?? "",
    ) => ({ ok: false as const, code, message, failedPath });

    const batchOutcome = await runUnderMutex(
      batch.repoKey,
      async (): Promise<
        | { ok: true; repoRecord: BulkRepoRunRecord }
        | { ok: false; code: ErrorCode; message: string; failedPath: string }
      > => {
        await repo.status();
        const freshSnapshot = await buildRepoSnapshot(repo, batch.repoKey, undefined, gitPath);

        if (freshSnapshot.blockers.length > 0) {
          return failBatch(
            "BLOCKED",
            `Repository ${repoName} has blockers: ${freshSnapshot.blockers.join(", ")}.`,
          );
        }

        const changedSet = new Set(freshSnapshot.files.map((f) => f.path));
        for (const c of batch.commits) {
          const targetPath = c.paths[c.paths.length - 1] ?? "";
          if (!changedSet.has(targetPath)) {
            return failBatch("STALE_SELECTION", `File ${targetPath} in ${repoName} is no longer changed.`, targetPath);
          }
        }

        const headRes = await readGit(gitPath, repoRoot, ["rev-parse", "HEAD"]);
        if (!headRes.ok || !headRes.value.trim()) {
          return failBatch("BLOCKED", `Repository ${repoName} has an unborn HEAD (make an initial commit first).`);
        }
        const baseSha = headRes.value.trim();

        const repoCommits: Array<{ sha: string; paths: readonly string[] }> = [];
        let repoRecord: BulkRepoRunRecord = {
          repoKey: batch.repoKey,
          repoRoot,
          repoName,
          baseSha,
          commits: repoCommits,
          pushed: false,
          undone: false,
        };

        // Manifest-first persistence BEFORE first commit
        const createdAtEpoch = Math.floor(Date.now() / 1000);
        const persist = () =>
          saveRunRecord(stateStore, {
            runId,
            createdAtEpoch,
            planHash: plan.planHash,
            repos: [...recordRepos, repoRecord],
          });
        await persist();

        for (const commit of batch.commits) {
          if (signal?.aborted) {
            return {
              ok: false,
              code: "CANCELLED",
              message: "Bulk run cancelled.",
              failedPath: commit.paths[commit.paths.length - 1] ?? "",
            };
          }

          const targetPath = commit.paths[commit.paths.length - 1] ?? "";
          onProgress?.(completed, total, repoName, targetPath);

          const singlePlan: CommitPlan = {
            repoRoot,
            paths: commit.paths,
            untrackedPaths: commit.untrackedPaths,
            strategy: "only",
            message: commit.message,
            timestamp: commit.timestamp,
          };

          const stepRes = await executePlanLocked(gitPath, repo, singlePlan, () => {}, signal);
          if (!stepRes.ok) {
            return {
              ok: false,
              code: stepRes.code,
              message: stepRes.message,
              failedPath: targetPath,
            };
          }

          if (stepRes.action === "run") {
            repoCommits.push({ sha: stepRes.commitSha, paths: commit.paths });
            repoRecord = { ...repoRecord, commits: [...repoCommits] };
            await persist();
            completed++;
            if (!stepRes.verified) {
              return {
                ok: false,
                code: "GIT_FAILED",
                message: `Commit date verification failed for ${targetPath} in ${repoName}.`,
                failedPath: targetPath,
              };
            }
            onProgress?.(completed, total, repoName, targetPath);
          }
        }

        if (pushAfter && freshSnapshot.head.kind === "branch" && freshSnapshot.remotes.length > 0) {
          const remote = freshSnapshot.remotes.includes("origin")
            ? "origin"
            : freshSnapshot.remotes[0];
          if (remote) {
            try {
              await pushWithTimeout(repo, remote, freshSnapshot.head.name, pushTimeoutMs, signal);
              repoRecord = { ...repoRecord, pushed: true };
              await persist();
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              pushErrors.push({ repoKey: batch.repoKey, message: sanitizeStderr(msg) });
            }
          }
        }

        return { ok: true, repoRecord };
      },
    );

    if (!batchOutcome.ok) {
      return failRun(batchOutcome.code, batchOutcome.message, {
        repoKey: batch.repoKey,
        path: batchOutcome.failedPath,
      });
    }

    recordRepos.push(batchOutcome.repoRecord);
  }

  return {
    ok: true,
    runId,
    completed,
    total,
    pushErrors,
  };
}

export type UndoBulkResult =
  | { readonly ok: true; readonly runId: string; readonly undoneRepos: number }
  | { readonly ok: false; readonly code: ErrorCode; readonly message: string };

export async function undoBulkRun(
  gitPath: string,
  repoMap: ReadonlyMap<string, Repository>,
  runId: string,
  stateStore: StateStore,
): Promise<UndoBulkResult> {
  const runs = readBulkRunRecords(stateStore);
  const target = runs.find((r) => r.runId === runId);
  if (!target) {
    return { ok: false, code: "INTERNAL", message: "Bulk run record not found." };
  }

  let undoneRepos = 0;

  for (const repoRec of target.repos) {
    if (repoRec.undone || repoRec.commits.length === 0) continue;
    const repo = repoMap.get(repoRec.repoKey);
    if (!repo) {
      return {
        ok: false,
        code: "INTERNAL",
        message: `Repository ${repoRec.repoName} is not open for undo.`,
      };
    }

    const res = await runUnderMutex(
      repoRec.repoKey,
      async (): Promise<{ ok: true } | { ok: false; code: ErrorCode; message: string }> => {
        const snap = await buildRepoSnapshot(repo, repoRec.repoKey, undefined, gitPath);
        if (snap.blockers.length > 0) {
          return {
            ok: false,
            code: "BLOCKED",
            message: `Cannot undo ${repoRec.repoName}: active ${snap.blockers.join(", ")}.`,
          };
        }

        const headRes = await readGit(gitPath, repoRec.repoRoot, ["rev-parse", "HEAD"]);
        const lastSha = repoRec.commits[repoRec.commits.length - 1]?.sha;
        if (!headRes.ok || headRes.value.trim() !== lastSha) {
          return {
            ok: false,
            code: "UNDO_HEAD_MOVED",
            message: `Cannot undo ${repoRec.repoName}: HEAD has moved since the bulk run.`,
          };
        }

        const oldestSha = repoRec.commits[0]?.sha ?? "";
        const remoteContains = await readGit(gitPath, repoRec.repoRoot, [
          "branch",
          "-r",
          "--contains",
          oldestSha,
        ]);
        if (remoteContains.ok && remoteContains.value.trim().length > 0) {
          return {
            ok: false,
            code: "UNDO_PUBLISHED",
            message: `Cannot undo ${repoRec.repoName}: commits are already published to a remote.`,
          };
        }

        const updateRefRes = await runGit(
          gitPath,
          ["update-ref", "-m", "GitFlux: undo bulk run", "HEAD", repoRec.baseSha, lastSha],
          { cwd: repoRec.repoRoot },
        );
        if (!updateRefRes.ok) {
          return {
            ok: false,
            code: "UNDO_HEAD_MOVED",
            message: `Cannot undo ${repoRec.repoName}: HEAD moved concurrently (${sanitizeStderr(updateRefRes.stderr) || "ref mismatch"}).`,
          };
        }

        const allPaths = Array.from(new Set(repoRec.commits.flatMap((c) => c.paths)));
        if (allPaths.length > 0) {
          const resetRes = await runGit(
            gitPath,
            ["--literal-pathspecs", "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
            { cwd: repoRec.repoRoot, stdin: `${allPaths.join("\0")}\0` },
          );
          if (!resetRes.ok) {
            return {
              ok: false,
              code: "GIT_FAILED",
              message: sanitizeStderr(resetRes.stderr) || "git reset pathspec failed.",
            };
          }
        }

        await repo.status();
        return { ok: true };
      },
    );

    if (!res.ok) {
      return res;
    }
    undoneRepos++;
  }

  const updated: BulkRunRecord = {
    ...target,
    repos: target.repos.map((r) => ({ ...r, undone: true })),
  };
  await saveRunRecord(stateStore, updated);

  return { ok: true, runId, undoneRepos };
}

export function parseWorkingWindow(startStr: string, endStr: string): TimeWindow {
  const parseHHMM = (s: string, fallback: number): number => {
    const m = /^(\d{2}):(\d{2})$/.exec(s);
    if (!m) return fallback;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  return {
    startMinutes: parseHHMM(startStr, 9 * 60 + 30),
    endMinutes: parseHHMM(endStr, 18 * 60 + 30),
  };
}

export async function listBulkRepoOptions(
  gitPath: string,
  gitApi: GitAPI | undefined,
  discovered: readonly {
    readonly status: string;
    readonly repoKey: string;
    readonly name: string;
    readonly rootPath: string;
    readonly origin: "workspace" | "scanned" | "pinned";
    readonly trusted: boolean;
  }[],
): Promise<readonly BulkRepoOption[]> {
  const openByRoot = new Map<string, Repository>();
  for (const r of gitApi?.repositories ?? []) {
    openByRoot.set(normalizeFsPath(r.rootUri.fsPath), r);
  }

  const options: BulkRepoOption[] = [];
  for (const entry of discovered) {
    if (entry.status !== "ready") continue;
    const openRepo = openByRoot.get(normalizeFsPath(entry.rootPath));
    const files: BulkCandidateFile[] = [];

    if (openRepo) {
      const snap = await buildRepoSnapshot(openRepo, entry.repoKey, undefined, gitPath);
      if (snap.blockers.length === 0) {
        for (const f of snap.files) {
          files.push({
            path: f.path,
            ...(f.oldPath !== undefined ? { oldPath: f.oldPath } : {}),
            untracked: f.kind === "untracked",
          });
        }
      }
    } else {
      const stRes = await readGit(
        gitPath,
        entry.rootPath,
        ["-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z"],
        { timeoutMs: 5_000, env: { GIT_OPTIONAL_LOCKS: "0" } },
      );
      if (stRes.ok) {
        const tokens = stRes.value.split("\0");
        for (let i = 0; i < tokens.length; i++) {
          const rec = tokens[i];
          if (!rec || rec.length < 4) continue;
          const xy = rec.slice(0, 2);
          if (xy.includes("U")) continue;
          const filePath = rec.slice(3).replace(/\\/g, "/");
          if (xy[0] === "R" || xy[1] === "R") {
            const oldPath = tokens[++i]?.replace(/\\/g, "/");
            files.push({
              path: filePath,
              ...(oldPath ? { oldPath } : {}),
              untracked: false,
            });
          } else {
            files.push({ path: filePath, untracked: xy === "??" });
          }
        }
      }
    }

    if (files.length > 0) {
      options.push({
        repoKey: entry.repoKey,
        name: entry.name,
        rootPath: entry.rootPath,
        origin: entry.origin,
        trusted: entry.trusted,
        files,
      });
    }
  }
  return options;
}

export function getUndoableRuns(stateStore: StateStore): readonly UndoableBulkRunSummary[] {
  return readBulkRunRecords(stateStore)
    .filter((r) => r.repos.some((repo) => !repo.undone && repo.commits.length > 0))
    .map((r) => ({
      runId: r.runId,
      createdAtEpoch: r.createdAtEpoch,
      totalCommits: r.repos.reduce((acc, repo) => acc + repo.commits.length, 0),
      repoNames: r.repos.map((repo) => path.basename(repo.repoRoot) || repo.repoName),
    }));
}

export function planBulkFromDraft(args: {
  readonly draft: BulkDraft;
  readonly repoOptions: readonly BulkRepoOption[];
  readonly activityData: ActivityData | undefined;
  readonly maxCommits: number;
  readonly window: TimeWindow;
  readonly nowEpochSeconds?: number;
}): Result<BulkPlan, BulkPlanError> {
  const { draft, repoOptions, activityData, maxCommits, window } = args;
  const repoByKey = new Map(repoOptions.map((r) => [r.repoKey, r]));

  const items: BulkItem[] = [];
  const repoOrder: string[] = [];

  for (const sel of draft.selections) {
    const repoOpt = repoByKey.get(sel.repoKey);
    if (!repoOpt) continue;
    repoOrder.push(sel.repoKey);
    const fileMap = new Map(repoOpt.files.map((f) => [f.path, f]));
    for (const p of sel.paths) {
      const f = fileMap.get(p);
      if (!f) continue;
      items.push({
        repoKey: repoOpt.repoKey,
        repoRoot: repoOpt.rootPath,
        repoName: repoOpt.name,
        path: f.path as GitPath,
        ...(f.oldPath !== undefined ? { oldPath: f.oldPath as GitPath } : {}),
        untracked: f.untracked,
        ...(f.mtimeEpochSeconds !== undefined ? { mtimeEpochSeconds: f.mtimeEpochSeconds } : {}),
      });
    }
  }

  const dayClassMap = new Map<UtcDay, DayClass>();
  if (activityData) {
    for (const d of activityData.days) {
      dayClassMap.set(d.day, d.dayClass);
    }
  }

  const today =
    activityData?.today ?? utcDayOf(args.nowEpochSeconds ?? Math.floor(Date.now() / 1000));

  return planBulk({
    items,
    repoOrder,
    today,
    lookbackDays: draft.lookbackDays,
    maxPerDay: draft.maxPerDay,
    maxCommits,
    skipWeekends: draft.skipWeekends,
    strategy: draft.strategy,
    occupied: occupiedDays(dayClassMap, draft.gapSource),
    offsetMinutes: draft.fixedOffsetMinutes,
    window,
    seed: draft.seed,
    messageTemplate: draft.messageTemplate,
  });
}
