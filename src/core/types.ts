// src/core/types.ts — Type-only module (AM-01)
// Functions declared here in the Blueprint are implemented in their own modules.

/** Success/failure without exceptions. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

/** Repo-relative, POSIX separators. No NUL/CR/LF, not absolute, no ".." segment, non-empty, <= 4096 chars. */
export type GitPath = Brand<string, "GitPath">;
/** /^[A-Za-z0-9][A-Za-z0-9._\/-]*$/, <= 255 chars. Must also exist in the repo's remote list. */
export type RemoteName = Brand<string, "RemoteName">;
/** Short branch name reported by vscode.git. Valid ref names may contain shell metacharacters: always quoted. */
export type BranchName = Brand<string, "BranchName">;
/** Strict "YYYY-MM-DD" UTC calendar day in 1970-01-02..2099-12-31. */
export type UtcDay = Brand<string, "UtcDay">;

export type ShellKind = "bash" | "zsh" | "sh" | "fish" | "pwsh" | "powershell" | "cmd";
export type ShellSetting = "auto" | ShellKind;
export type DetectedShell = ShellKind | "unsupported";

// ---- Time -----------------------------------------------------------------

/** Wall-clock components as the user typed them. No timezone semantics. */
export interface LocalDateTime {
  readonly year: number;   // 1970..2099
  readonly month: number;  // 1..12
  readonly day: number;    // 1..31, validated against month/leap year
  readonly hour: number;   // 0..23
  readonly minute: number; // 0..59
  readonly second: number; // 0..59
}

export interface GitTimestamp {
  /** "YYYY-MM-DDTHH:MM:SS±HHMM" — the only format ever written into env vars or commands. */
  readonly iso: string;
  readonly epochSeconds: number;
  /** Minutes east of UTC. Range -720..+840. */
  readonly offsetMinutes: number;
}

export type TimestampError = "INVALID_DATE" | "INVALID_TIME" | "INVALID_OFFSET" | "OUT_OF_RANGE";

export interface TimeWindow {
  readonly startMinutes: number; // minutes since 00:00
  readonly endMinutes: number;   // > startMinutes
}

// ---- Message --------------------------------------------------------------

/**
 * Every paragraph is single-line, non-empty, trimmed, and free of NUL.
 * paragraphs[0] is the subject. Each paragraph becomes one `-m`.
 * Soft wraps inside a body paragraph are collapsed to one space (same rule in every mode).
 */
export interface NormalizedMessage {
  readonly paragraphs: readonly [string, ...string[]];
}
export type MessageError = "EMPTY_SUBJECT" | "SUBJECT_MULTILINE" | "TOO_LONG" | "NUL_CHARACTER";

// ---- Plan -----------------------------------------------------------------

export interface PushSpec {
  readonly remote: RemoteName;
  readonly branch: BranchName;
  readonly setUpstream: boolean;
}

/**
 * "only":  git commit --only -- <paths>   (tracked HEAD present; other staged changes untouched)
 * "index": git add -- <paths> then git commit   (unborn HEAD; requires staged ⊆ selected)
 */
export type CommitStrategy = "only" | "index";

export interface CommitPlan {
  /** Absolute path. Used for `git -C` (Copy mode) and `cwd` (exec mode). */
  readonly repoRoot: string;
  /** Everything in the commit. Renames contribute both old and new path. */
  readonly paths: readonly GitPath[];
  /** Subset of `paths` unknown to git (needs `git add` first under strategy "only"). */
  readonly untrackedPaths: readonly GitPath[];
  readonly strategy: CommitStrategy;
  readonly message: NormalizedMessage;
  readonly timestamp: GitTimestamp;
  readonly push?: PushSpec;
}

export interface AmendPlan {
  readonly repoRoot: string;
  readonly timestamp: GitTimestamp;
}

export interface AmendPlanInput {
  readonly repoRoot: string;
  readonly head: HeadState;
  readonly blockers: readonly Blocker[];
  readonly when: { readonly local: LocalDateTime; readonly offsetMinutes: number };
  readonly isPublished: boolean;
}

// ---- Exec plan (Run Now: no shell involved) ---------------------------------

export type ExecStepId = "add" | "commit" | "verify" | "rollback";

export interface ExecStep {
  readonly id: ExecStepId;
  /** Arguments after the executable; passed as an argv array, never joined into a string. */
  readonly argv: readonly string[];
  /** NUL-separated pathspec list for --pathspec-from-file=- (UTF-8). */
  readonly stdin?: string;
  /** Merged over the sanitized base env. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface ExecPlan {
  readonly steps: readonly ExecStep[]; // add?, commit, verify
  readonly rollback?: ExecStep;        // present iff plan added files itself
  readonly expected: { readonly epochSeconds: number; readonly offsetMinutes: number };
}

// ---- Shell render (Copy / Send to Terminal) ---------------------------------

export type RenderField = "message" | "path" | "repoRoot" | "branch" | "remote";

export type RenderError =
  | {
      readonly code: "UNSAFE_CHARACTER";
      readonly shell: ShellKind;
      readonly field: RenderField;
      /** Printable form, e.g. "U+0025 '%'" or "U+001B (control)". */
      readonly character: string;
    }
  | { readonly code: "COMMAND_TOO_LONG"; readonly length: number; readonly limit: number };

export interface RenderOptions {
  /** true for Copy (embed `git -C <root>`); false for Send (terminal cwd is the repo root). */
  readonly includeRepoDir: boolean;
}

export interface ShellRender {
  readonly shell: ShellKind;
  /** Exactly what is copied or sent. One line. Contains no control characters. */
  readonly singleLine: string;
}

// ---- Quoting ----------------------------------------------------------------

export interface QuoteRule {
  /** Characters rejected outright for this shell (checked on every user-derived value). */
  readonly forbidden: RegExp;
  readonly quote: (value: string) => string;
}

// ---- AM-02: Shared snapshot types defined in core ---------------------------

export type FileChangeKind =
  | "modified" | "added" | "deleted" | "renamed" | "untracked" | "typechange" | "submodule";

export interface ChangedFile {
  /** POSIX, repo-relative. */
  readonly path: string;
  /** Present for renames. Host adds it to the pathspec automatically. */
  readonly oldPath?: string;
  readonly kind: FileChangeKind;
  readonly staged: boolean;
  readonly unstaged: boolean;
}

export type HeadState =
  | { readonly kind: "branch"; readonly name: string; readonly upstream?: string; readonly ahead: number; readonly behind: number }
  | { readonly kind: "detached"; readonly shortSha: string }
  | { readonly kind: "unborn"; readonly branch: string };

export type Blocker = "MERGE" | "REBASE" | "CHERRY_PICK" | "REVERT" | "UNMERGED_FILES";

export type ErrorCode =
  | "MALFORMED_REQUEST" | "STALE_SELECTION" | "BLOCKED" | "GIT_TOO_OLD"
  | "PATH_REJECTED" | "MESSAGE_REJECTED" | "DATE_REJECTED"
  | "UNSAFE_CHARACTER" | "COMMAND_TOO_LONG" | "UNSUPPORTED_SHELL"
  | "NOTHING_TO_COMMIT" | "IDENTITY_MISSING" | "INDEX_LOCKED"
  | "HOOK_REJECTED" | "SIGNING_FAILED" | "GIT_FAILED"
  | "PUSH_REJECTED" | "AUTH_FAILED" | "NETWORK" | "CANCELLED" | "TIMEOUT" | "INTERNAL"
  | "IDENTITY_NOT_VERIFIED" | "GITHUB_UNAVAILABLE"
  | "BULK_PLAN_CHANGED" | "BULK_TOO_LARGE" | "REPO_NOT_TRUSTED" | "UNDO_HEAD_MOVED" | "UNDO_PUBLISHED";

// ---- v2: GitHub Remote ----------------------------------------------------

export interface GitHubRemote {
  readonly owner: string;
  readonly name: string;
  readonly protocol: "https" | "ssh";
}

// ---- v2: Multi-Repo Activity Index ----------------------------------------

export interface LocalDay {
  readonly day: UtcDay;
  readonly counted: number;
  readonly pending: number;
  readonly total: number;
  readonly byRepo: Readonly<Record<string, { readonly counted: number; readonly pending: number }>>;
}

export type DayClass =
  | "BOTH"
  | "LOCAL_COUNTED_ONLY"
  | "LOCAL_PENDING_ONLY"
  | "GITHUB_ONLY"
  | "NONE";

export interface Streaks {
  readonly current: number;
  readonly longest: number;
  readonly longestEnd?: UtcDay;
  readonly activeDays: number;
}

export type SkipReason =
  | "UNBORN"
  | "NO_EMAIL"
  | "NO_COMMITS"
  | "TIMEOUT"
  | "CANCELLED"
  | "UNSAFE_OWNERSHIP"
  | "ERROR";

export type RepoOrigin = "workspace" | "scanned" | "pinned";

export interface RepoHint {
  readonly repoKey: string;
  readonly name: string;
  readonly rootPath: string;
  readonly origin: RepoOrigin;
  readonly trusted: boolean;
  readonly remote?: GitHubRemote;
  readonly skipReason?: SkipReason;
}

// ---- v2: Identity Check ---------------------------------------------------

export type ProviderId = "vscode" | "ghcli" | "pat" | "none";

export interface GhAccount {
  readonly login: string;
  readonly id: number;
  readonly name?: string;
  readonly provider: ProviderId;
}

export interface GhEmail {
  readonly email: string;
  readonly primary: boolean;
  readonly verified: boolean;
  readonly visibility?: "public" | "private" | null;
}

export interface GhRepoFacts {
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly pushAccess: boolean;
  readonly isFork: boolean;
  readonly archived: boolean;
  readonly isPrivate?: boolean;
}

export interface GhCalendar {
  readonly totalContributions: number;
  readonly days: Readonly<Record<string, number>>;
}

export type GhErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "NETWORK"
  | "TIMEOUT"
  | "INVALID_RESPONSE";

export interface GhError {
  readonly code: GhErrorCode;
  readonly message: string;
  readonly status?: number;
}

export type IdentitySource = "env" | "local" | "global" | "system" | "default" | "unknown";

export interface CommitIdentity {
  readonly name: string;
  readonly email: string;
  readonly source: IdentitySource;
  readonly origin?: string;
}

export type IdentityVerdict = "VERIFIED" | "LIKELY" | "UNVERIFIED" | "MISMATCH";

export type IdentityCheckId =
  | "EMAIL_PRESENT"
  | "EMAIL_LINKED"
  | "EMAIL_PRIVACY"
  | "ACCOUNT_SIGNED_IN"
  | "REMOTE_GITHUB"
  | "REPO_PUSH_ACCESS"
  | "REPO_IS_FORK"
  | "REPO_ARCHIVED"
  | "BRANCH_IS_DEFAULT";

export interface IdentityCheck {
  readonly id: IdentityCheckId;
  readonly status: "pass" | "warn" | "fail" | "info";
  readonly label: string;
  readonly detail?: string;
}

export interface IdentityReport {
  readonly verdict: IdentityVerdict;
  readonly checks: readonly IdentityCheck[];
  readonly suggestedFix?: string;
}

export interface IdentityStatusReport extends IdentityReport {
  readonly commitIdentity: CommitIdentity;
  readonly account?: GhAccount;
  readonly remote?: GitHubRemote;
  readonly currentBranch?: string;
  readonly confirmed: boolean;
  readonly providerError?: string;
  readonly hasStoredToken: boolean;
}

// ---- v2: Multi-Repo Activity Map ------------------------------------------

export interface ActivityRepo {
  readonly repoKey: string;
  readonly name: string;
  readonly rootPath: string;
  readonly origin: RepoOrigin;
  readonly counted: number;
  readonly pending: number;
  readonly remote?: GitHubRemote;
  readonly hints: readonly string[];
  readonly skipReason?: SkipReason;
}

export interface ActivityDayEntry {
  readonly day: UtcDay;
  readonly counted: number;
  readonly pending: number;
  readonly github: number;
  readonly dayClass: DayClass;
  readonly byRepo: Readonly<Record<string, { readonly counted: number; readonly pending: number }>>;
}

export interface ActivityData {
  readonly windowStart: UtcDay;
  readonly today: UtcDay;
  readonly authorEmails: readonly string[];
  readonly repos: readonly ActivityRepo[];
  readonly days: readonly ActivityDayEntry[];
  readonly streaks: Streaks;
  readonly githubAvailable: boolean;
  readonly githubLogin?: string;
  readonly githubError?: string;
}

// ---- v2: Bulk Planner (Backlog Spread) ------------------------------------

export interface BulkItem {
  readonly repoKey: string;
  readonly repoRoot: string;
  readonly repoName: string;
  readonly path: GitPath;
  readonly oldPath?: GitPath;
  readonly untracked: boolean;
  readonly mtimeEpochSeconds?: number;
}

export type BulkStrategy = "newest-first" | "mtime-nearest";

export interface BulkCommit {
  readonly repoKey: string;
  readonly repoRoot: string;
  readonly paths: readonly GitPath[];
  readonly untrackedPaths: readonly GitPath[];
  readonly day: UtcDay;
  readonly timestamp: GitTimestamp;
  readonly message: NormalizedMessage;
  readonly itemIndex: number;
}

export interface BulkPlan {
  readonly commits: readonly BulkCommit[];
  readonly planHash: string;
  readonly seed: number;
  readonly strategy: BulkStrategy;
  readonly totalCommits: number;
  readonly usedDays: number;
}

export type BulkPlanErrorCode =
  | "EMPTY_ITEMS"
  | "TOO_MANY_COMMITS"
  | "TEMPLATE_INVALID"
  | "MESSAGE_REJECTED"
  | "INVALID_CONFIG"
  | "INSUFFICIENT_SLOTS"
  | "NO_OVERLAP";

export interface BulkPlanError {
  readonly code: BulkPlanErrorCode;
  readonly message: string;
}

export interface BulkPlanInput {
  readonly items: readonly BulkItem[];
  readonly repoOrder: readonly string[];
  readonly today: UtcDay;
  readonly lookbackDays: number;
  readonly maxPerDay: number;
  readonly maxCommits: number;
  readonly skipWeekends: boolean;
  readonly strategy: BulkStrategy;
  readonly occupied: ReadonlySet<UtcDay>;
  readonly offsetMinutes: number;
  readonly window: TimeWindow;
  readonly seed: number;
  readonly messageTemplate: string;
}
