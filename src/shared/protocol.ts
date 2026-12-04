// src/shared/protocol.ts — §7.2 + AM-02 + AM-05
import type {
  ActivityData,
  BulkStrategy,
  DetectedShell,
  ErrorCode,
  IdentityStatusReport,
  LocalDateTime,
  RepoOrigin,
  ShellSetting,
  UtcDay,
} from "../core/types";
// AM-02: re-export shared snapshot types from core
export type {
  ActivityData,
  ActivityDayEntry,
  ActivityRepo,
  BulkStrategy,
  ChangedFile,
  FileChangeKind,
  HeadState,
  Blocker,
  ErrorCode,
  IdentityStatusReport,
  RepoOrigin,
  UtcDay,
} from "../core/types";

export const PROTOCOL_VERSION = 2;

export type Tab = "commit" | "bulk" | "identity" | "activity";

/** Opaque to the webview. Host maps it to a repository root. */
export type RepoId = string;

// ---- Snapshot (host to webview) --------------------------------------------

export interface RepoSummary {
  readonly repoId: RepoId;
  readonly name: string;
}

export interface RepoSnapshot {
  readonly repoId: RepoId;
  readonly name: string;
  /** AM-05: absolute path, needed by webview for preview. */
  readonly repoRoot: string;
  /** Monotonic per repo. Echoed back in CommitDraft.revision. */
  readonly revision: number;
  readonly head: import("../core/types").HeadState;
  readonly remotes: readonly string[];
  /** Committer date of HEAD, for the "earlier than parent" warning. Absent when unborn. */
  readonly headCommitEpochSeconds?: number;
  /** Whether HEAD commit is published to a remote. Computed only when head.kind === "branch". */
  readonly headPublished?: boolean | undefined;
  readonly blockers: readonly import("../core/types").Blocker[];
  /** Conflicted files are excluded (they raise UNMERGED_FILES). */
  readonly files: readonly import("../core/types").ChangedFile[];
}

export interface HostEnv {
  readonly platform: "win32" | "darwin" | "linux";
  readonly detectedShell: DetectedShell;
  readonly shellSetting: ShellSetting;
  /** AM-05: false only when the detected shell is WSL-style. */
  readonly includeRepoDirInCopy: boolean;
  /** AM-05: detectedShell !== "unsupported" AND effective shell === detectedShell. */
  readonly sendToTerminalAvailable: boolean;
  readonly workingHours: { readonly start: string; readonly end: string };
  readonly pushDefaultEnabled: boolean;
  readonly autoRun: boolean;
  readonly gitVersionOk: boolean;
}

// ---- Draft (webview to host; DATA ONLY) --------------------------------------

export interface CommitDraft {
  readonly repoId: RepoId;
  readonly revision: number;
  /** Repo-relative POSIX paths chosen from the latest snapshot. Re-validated by the host. */
  readonly paths: readonly string[];
  readonly message: { readonly subject: string; readonly body: string };
  /** Offset already resolved in the webview (user's clock). Host never reads local timezone. */
  readonly when: { readonly local: LocalDateTime; readonly offsetMinutes: number };
  readonly push: { readonly enabled: boolean; readonly remote: string };
  readonly shell: ShellSetting;
}

// ---- Results ------------------------------------------------------------------

export type RunStepId = "preflight" | "add" | "commit" | "verify" | "push";



export type ActionResult =
  | { readonly ok: true; readonly action: "copy" | "sendToTerminal" }
  | {
      readonly ok: true;
      readonly action: "run";
      readonly commitSha: string;
      /** false if post-commit date verification disagreed (commit exists; user is told). */
      readonly verified: boolean;
      readonly pushed: boolean;
    }
  | {
      readonly ok: true;
      readonly action: "amendHead";
      readonly commitSha: string;
      readonly verified: boolean;
    }
  | {
      readonly ok: false;
      readonly code: ErrorCode;
      readonly step?: RunStepId;
      /** ANSI-stripped, truncated to 4 KB. Rendered as text only. */
      readonly message: string;
      readonly rolledBack: boolean;
      /** Offered when Run Now cannot work but the terminal might (signing prompt, credentials). */
      readonly fallback?: "sendToTerminal";
    };

// ---- Messages -------------------------------------------------------------------

export type WebviewToHost =
  | { readonly type: "ready"; readonly protocolVersion: number }
  | { readonly type: "selectRepo"; readonly repoId: RepoId }
  | { readonly type: "initRepository" }
  | { readonly type: "copy"; readonly requestId: string; readonly draft: CommitDraft }
  | { readonly type: "sendToTerminal"; readonly requestId: string; readonly draft: CommitDraft }
  | { readonly type: "run"; readonly requestId: string; readonly draft: CommitDraft }
  | { readonly type: "amendHead"; readonly requestId: string; readonly draft: CommitDraft }
  | { readonly type: "cancel"; readonly requestId: string }
  | { readonly type: "tab"; readonly tab: Tab }
  | { readonly type: "identity.refresh" }
  | { readonly type: "identity.signIn"; readonly forceNew?: boolean }
  | { readonly type: "identity.useProvider"; readonly provider: "auto" | "vscode" | "ghcli" | "pat" | "off" }
  | { readonly type: "identity.setToken" }
  | { readonly type: "identity.clearToken" }
  | { readonly type: "identity.publicProbe" }
  | { readonly type: "identity.confirm"; readonly confirmed: boolean; readonly claimedLogin?: string }
  | { readonly type: "activity.refresh" }
  | { readonly type: "activity.checkEligibility" }
  | { readonly type: "activity.addRepo" }
  | { readonly type: "activity.removeRepo"; readonly repoKey: string }
  | { readonly type: "bulk.load" }
  | { readonly type: "bulk.preview"; readonly draft: BulkDraft }
  | { readonly type: "bulk.run"; readonly requestId: string; readonly draft: BulkDraft; readonly expectedPlanHash: string }
  | { readonly type: "bulk.undo"; readonly runId: string }
  | { readonly type: "bulk.cancel"; readonly requestId: string };

export type HostToWebview =
  | {
      readonly type: "init";
      readonly protocolVersion: typeof PROTOCOL_VERSION;
      readonly env: HostEnv;
      readonly repos: readonly RepoSummary[];
      readonly activeRepoId?: RepoId;
      readonly snapshot?: RepoSnapshot;
    }
  | { readonly type: "snapshot"; readonly snapshot: RepoSnapshot }
  | {
      readonly type: "preselect";
      readonly repoId: RepoId;
      readonly paths: readonly string[];
      /** Selected resources that belonged to other repos or had no changes. */
      readonly droppedCount: number;
    }
  | {
      readonly type: "progress";
      readonly requestId: string;
      readonly step: RunStepId;
      readonly status: "start" | "ok" | "fail";
    }
  | { readonly type: "result"; readonly requestId: string; readonly result: ActionResult }
  | {
      readonly type: "activity";
      readonly repoId: RepoId;
      readonly email?: string;
      readonly dayCounts?: Readonly<Record<string, number>>;
    }
  | {
      readonly type: "identity.report";
      readonly repoId: RepoId;
      readonly report: IdentityStatusReport;
    }
  | {
      readonly type: "activity.progress";
      readonly completed: number;
      readonly total: number;
      readonly repoName: string;
    }
  | { readonly type: "activity.data"; readonly data: ActivityData }
  | { readonly type: "activity.error"; readonly message: string }
  | {
      readonly type: "bulk.options";
      readonly repos: readonly BulkRepoOption[];
      readonly maxCommits: number;
      readonly undoableRuns: readonly UndoableBulkRunSummary[];
    }
  | { readonly type: "bulk.previewResult"; readonly result: BulkPreviewResult }
  | {
      readonly type: "bulk.progress";
      readonly requestId: string;
      readonly done: number;
      readonly total: number;
      readonly repoName: string;
      readonly file: string;
    }
  | { readonly type: "bulk.result"; readonly requestId: string; readonly result: BulkRunResult }
  | { readonly type: "bulk.undoResult"; readonly ok: boolean; readonly runId: string; readonly message: string };

// ---- v2: Bulk Spread Types ------------------------------------------------

export interface BulkCandidateFile {
  readonly path: string;
  readonly oldPath?: string;
  readonly untracked: boolean;
  readonly mtimeEpochSeconds?: number;
}

export interface BulkRepoOption {
  readonly repoKey: string;
  readonly name: string;
  readonly rootPath: string;
  readonly origin: RepoOrigin;
  readonly trusted: boolean;
  readonly files: readonly BulkCandidateFile[];
}

export interface BulkDraft {
  readonly selections: readonly {
    readonly repoKey: string;
    readonly paths: readonly string[];
  }[];
  readonly lookbackDays: number;
  readonly maxPerDay: number;
  readonly skipWeekends: boolean;
  readonly strategy: BulkStrategy;
  readonly gapSource: "both" | "github" | "local";
  readonly messageTemplate: string;
  readonly offsetMode: "local" | "fixed";
  readonly fixedOffsetMinutes: number;
  readonly offsetMinutesByUtcDay: Readonly<Record<string, number>>;
  readonly seed: number;
  readonly pushAfter: boolean;
}

export interface BulkPreviewRow {
  readonly repoKey: string;
  readonly repoName: string;
  readonly path: string;
  readonly day: UtcDay;
  readonly iso: string;
  readonly subject: string;
}

export type BulkPreviewResult =
  | {
      readonly ok: true;
      readonly planHash: string;
      readonly totalCommits: number;
      readonly usedDays: number;
      readonly rows: readonly BulkPreviewRow[];
      readonly warnings: readonly string[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface UndoableBulkRunSummary {
  readonly runId: string;
  readonly createdAtEpoch: number;
  readonly totalCommits: number;
  readonly repoNames: readonly string[];
}

export type BulkRunResult =
  | {
      readonly ok: true;
      readonly runId: string;
      readonly completed: number;
      readonly total: number;
      readonly pushErrors: readonly { readonly repoKey: string; readonly message: string }[];
    }
  | {
      readonly ok: false;
      readonly runId: string;
      readonly code: ErrorCode;
      readonly message: string;
      readonly completed: number;
      readonly total: number;
      readonly remaining: number;
      readonly failedAt?: { readonly repoKey: string; readonly path: string };
      readonly pushErrors: readonly { readonly repoKey: string; readonly message: string }[];
    };

export function assertNever(x: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(x)}`);
}
