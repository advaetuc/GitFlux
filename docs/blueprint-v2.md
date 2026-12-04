# GitFlux v2 Feature Blueprint: Identity Check, Activity Map, Backlog Spread

**Status:** VALIDATED: 2026-12-04 (ready for Phase 6 execution).
**Baseline:** GitFlux `main` at the current version in `package.json` (`0.3.x`, 12-file VSIX allowlist including `resources/icon.png`). The agent must re-measure the baseline (§16 step 22) and record it in `docs/baseline-v0.3.x.md`.
**Companion documents (read-only, already in the repo):** `docs/blueprint.md`, `docs/amendments.md` (AM-01..AM-18), `AGENTS.md`, `docs/AGENT_CONTEXT.md`.
**This document is stored as:** `docs/blueprint-v2.md` (read-only now that it is validated). New amendments go to `docs/amendments.md` starting at **AM-19**.

---

## 0. Validation Summary & Locked Mitigations (Applied 2026-12-04)

All 18 claims (C1–C18) were validated against primary GitHub, VS Code, Git, and Node.js documentation and audited against the live repository. The following production mitigations are locked into this specification:

1. **`gh api` Host Pinning (Risk 1 — High):** Every `gh api` call MUST pass `--hostname github.com` so an inherited `GH_HOST` environment variable cannot redirect traffic away from `api.github.com`.
2. **Webview Gzip Budget Test Sync (Risk 2 — Medium):** In Phase 7 Step 36, update `test/unit/phase3Gate.test.ts` from `WEBVIEW_GZIP_BASELINE_BYTES + 4096` (`18.1 KB`) to `24 * 1024` (`24 KB`, matching §17).
3. **`readGit` Options Parameter (Risk 3 — Low):** Extend `src/host/runner.ts#readGit` with an optional 4th parameter `options?: { timeoutMs?: number; env?: Record<string, string> }` (backward-compatible) so `activityScanner.ts` uses `timeoutMs: 30_000` and `GIT_OPTIONAL_LOCKS=0`.
4. **Git `--since-as-filter` Traversal Protection (C11):** In `activityScanner.ts` (§6.1), use `--since-as-filter=<windowStart-31d>` when Git ≥ 2.38 (via `parseGitVersion`), falling back to `--since=<windowStart-31d>` on Git 2.26–2.37 so a single deeply backdated commit cannot stop `git log` traversal prematurely.
5. **Fine-Grained PAT Calendar Caveat (C3):** Document in Identity/Activity UI that fine-grained PATs may only return public calendar counts (verified empirically in S10).
6. **Undo Partial-Staging Note (C9):** In §7.8, if a file in a bulk run was already partially staged before the run, undo resets that file's index entry to `<baseSha>` (making all its edits unstaged), while unrelated pre-staged files remain staged.
7. **Owner Decisions Locked (§2.3):** D-1 through D-7 are locked at their recommended defaults (Backlog Spread guardrails, 60 default / 400 hard cap, 3-release split `v0.4.0` / `v0.5.0` / `v0.6.0`, `api.github.com` only, UTC grace for today's streak, `requireVerified: false`, pending commits occupy days in `both` mode).

### 0.3 Ground Rules for the Implementer (inherited, unchanged)

1. Build only what this document specifies (YAGNI). Anything in §18 is forbidden in this release line.
2. The six architecture fitness rules in `AGENTS.md` stay in force. This document adds rules 7 to 11 (§8.3).
3. Surgical edits: change existing files only where this document says so; match their style.
4. Every phase ends with its gate. Do not start the next phase until it is green or the owner has accepted a documented UNVERIFIED item.
5. Never claim a test passed unless it ran and passed. Mark what could not run as UNVERIFIED.
6. When reality contradicts this document, choose the more restrictive, safer option, record it in `docs/deviations.md`, and continue. If no safer option exists, stop and ask.

---

## 1. Context and What Changes

### 1.1 Existing system (summary of what the new work builds on)

- Zero runtime dependencies; host bundle ≈ 42 KB; webview bundle ≈ 15.8 KB gzip (Preact); 12-file VSIX allowlist including `resources/icon.png`.
- Pure `src/core/**` (no `vscode`, no Node built-ins), host in `src/host/**`, webview in `src/webview/**`, IPC in `src/shared/protocol.ts`.
- Existing modules this work reuses: `core/plan.ts`, `core/execPlan.ts`, `core/timestamp.ts`, `core/jitter.ts`, `core/warnings.ts`, `core/heatmap.ts`, `host/runner.ts`, `host/activity.ts`, `host/repoState.ts`, `host/gitApi.ts`, `host/panelProvider.ts`, webview `StreakGrid.tsx`, `ReadinessChecklist.tsx`.
- Existing safety claims enforced by `test/unit/safetyClaims.test.ts` must stay true, and new claims are added in §13.

### 1.2 Rules that must change (and why)

| Existing rule | Change | Reason |
|---|---|---|
| "No network at runtime" (de facto) | Network allowed **only** in `src/host/githubClient.ts`, only to `https://api.github.com`, only when a provider is active (§5.2) | Identity verification and the GitHub calendar need the API |
| `child_process` only in `runner.ts` | Unchanged location; `runner.ts` gains a generic `runExecutable` for an allowlist `["git","gh"]` (AM-21) | `gh` CLI provider |
| Panel is single-repo | Commit and Identity tabs stay single-repo; **Activity and Bulk tabs are multi-repo** | Streaks span repos |
| Core reads no clock | Unchanged. `today` and `now` are always injected | Determinism and tests |

### 1.3 Release plan (locked per D-3)

| Release | Content | Risk |
|---|---|---|
| **v0.4.0** | Phase 6 Foundations + Phase 7 **Identity Check** (F2) | Low (read-only, one new network surface) |
| **v0.5.0** | Phase 8 **Repo Set + Activity Map** (F3) | Medium (filesystem scan, performance) |
| **v0.6.0** | Phase 9 **Backlog Spread** (F1, bulk) + Phase 10 Hardening | High (writes many commits across repos) |

---

## 2. Locked Product Decisions

| ID | Decision | Locked Value |
|---|---|---|
| D-1 | Positioning of Backlog Spread | Name "Backlog Spread", real uncommitted files only, honesty paragraph in README, hard guardrails in §7.9 |
| D-2 | Default `gitflux.bulk.maxCommitsPerRun` | `60` (hard cap `400`) |
| D-3 | Release split | Three releases (`v0.4.0`, `v0.5.0`, `v0.6.0`) |
| D-4 | GitHub Enterprise Server | Deferred; host allowlist is `api.github.com` only |
| D-5 | Streak semantics for empty today | Grace until end of UTC day (count back from yesterday if today is empty) |
| D-6 | `gitflux.identity.requireVerified` default | `false` |
| D-7 | Unpushed/unmerged local commits in gap detection | Occupy day in `both` mode; ignored in `github`-only mode |

---

## 4. Shared Foundations

### 4.1 UTC day arithmetic (`src/core/utcDay.ts`, pure)

```ts
export type UtcDay = Brand<string, "UtcDay">;
export function parseUtcDay(s: string): Result<UtcDay, "INVALID_DAY">;     // strict format, real calendar date, 1970-01-02..2099-12-31
export function utcDayOf(epochSeconds: number): UtcDay;
export function dayStartEpoch(day: UtcDay): number;                          // 00:00:00Z
export function addDays(day: UtcDay, delta: number): UtcDay;                 // negative = past
export function dayDiff(later: UtcDay, earlier: UtcDay): number;             // integer days
export function weekdayUtc(day: UtcDay): 0 | 1 | 2 | 3 | 4 | 5 | 6;          // 0 = Sunday
```

### 4.2 Seeded randomness and plan hash (pure)

- `src/core/seededRng.ts`: `mulberry32(seed: number): () => number`
- `src/core/planHash.ts`: `fnv1a32(input: string): string` returning 8 lowercase hex digits. Required vectors: `""` → `811c9dc5`, `"a"` → `e40c292c`, `"foobar"` → `bf9cf968`.

### 4.3 Repo Set (`src/host/repoSet.ts`, the only module using `node:fs` for discovery)

Sources: (1) `vscode.git` `api.repositories`; (2) `gitflux.repos.scanRoots` (`machine` scope); (3) pinned repos (`globalState` key `gitflux.repos.pinned` via `gitflux.repos.add`).
Bounded BFS: max depth `gitflux.repos.scanMaxDepth` (default 3, range 1..6), max 5 000 dirs, cancellable, async `fs/promises`, never follow symlinks (`lstat`), skip `node_modules`, `.git`, `vendor`, `dist`, `build`, `out`, `target`, `.venv`, `__pycache__`, `.cache`. Deduplicate by `rev-parse --git-common-dir` normalized with `normalizeFsPath`. Never add `safe.directory`. Per-repo write consent in `globalState` key `gitflux.repos.trusted`. Read-only calls always use `GIT_OPTIONAL_LOCKS=0` and `-c core.fsmonitor=false`.

### 4.4 Activity index (`src/core/activityIndex.ts`, pure)

- `buildLocalDays(commits, window): Map<UtcDay, LocalDay>` (deduplicated by commit SHA across repos; counted beats pending).
- `mergeSources(local, github, today)` → `BOTH | LOCAL_COUNTED_ONLY | LOCAL_PENDING_ONLY | GITHUB_ONLY | NONE`.
- `computeStreaks(activeDays, today)` → `{ current, longest, longestEnd?, activeDays }` (D-5 grace).
- `occupiedDays(sources, policy)` → `ReadonlySet<UtcDay>`.

---

## 5. F2 Identity Check

### 5.1 What the tab shows (active repo)
1. Commit identity via `git var GIT_AUTHOR_IDENT` (sanitized env) + source via `git config --show-origin --get user.email` and `--get-regexp '^(author|user)\.email$'`.
2. GitHub account (provider, login, numeric id; no remote avatar).
3. Verdict (`VERIFIED | LIKELY | UNVERIFIED | MISMATCH`) and 9-item checklist (`EMAIL_PRESENT`, `EMAIL_LINKED`, `EMAIL_PRIVACY`, `ACCOUNT_SIGNED_IN`, `REMOTE_GITHUB`, `REPO_PUSH_ACCESS`, `REPO_IS_FORK`, `REPO_ARCHIVED`, `BRANCH_IS_DEFAULT`).
4. Actions: `Verify with GitHub`, `Switch account`, `Use GitHub CLI`, `Use a token…`, `Check public attribution`, `Copy suggested fix`, `Mark as confirmed`.

### 5.2 Providers & Selection
Order in `auto`: silent `vscode.authentication.getSession("github", ["read:user", "user:email"], { silent: true })` → `gh auth status --hostname github.com` (via `resolveExecutable("gh")` with `cwd = globalStorage`) → PAT in `SecretStorage` (`gitflux.github.pat`) → offline/public tier 4 (`none`). Never prompt automatically. Always redact tokens via `redactSecrets()`.

### 5.3 GitHub Client (`src/host/githubClient.ts`, ONLY file allowed to call `fetch`)
- Origin hard-coded to `https://api.github.com` (test-only constructor override).
- `AbortSignal.timeout(10_000)`, 2 MB response cap, `redirect: "manual"` (follow once ONLY if `Location` origin is `https://api.github.com`).
- Hand-written type guards for all responses; no `as` casts on network data.
- `ghcli` provider implements the same `GitHubClient` interface via `gh api --hostname github.com ...` (always pinning `--hostname github.com`).
- Note: fine-grained PATs may return public-only calendar counts (verify in S10).

### 5.4 Verdict Engine (`src/core/identity.ts`, pure)
Includes `parseNoreply(email)` and pure verdict + 9-item checklist computation.

---

## 6. F3 Activity Map

### 6.1 Local Scan (`src/host/activityScanner.ts`)
- Uses `runner.readGit(gitPath, repoRoot, argv, { timeoutMs: 30_000, env: { GIT_OPTIONAL_LOCKS: "0" } })`.
- Uses `--since-as-filter=<windowStart-31d>` when Git ≥ 2.38 (via `parseGitVersion`), falling back to `--since=<windowStart-31d>` on Git 2.26–2.37.
- Counted: `git -c core.fsmonitor=false log --no-merges --regexp-ignore-case <sinceFlag> --format=%H%x1f%at%x1f%ae --author=<re>... <defaultRef>`.
- Pending: same with `--branches HEAD --not <defaultRef>` (omit `--not` if no default ref).
- `escapeBre(email)` escapes `. [ ] * ^ $ \`; max 20 `--author` flags per call; JS post-filter on exact lowercased `%ae` and `%at` window.
- Pool of 4 repos in parallel, cancellable, cached by `repoKey | sha(for-each-ref) | identitySetHash | windowStart`.

### 6.2 Views
53×7 UTC grid, Sunday-first, `Local | GitHub | Differences` toggle, repo chips (up to 12 + other), day detail card with `Use this date` and `Plan Bulk from here`.

---

## 7. F1 Backlog Spread

### 7.2 Planning (`src/core/bulkPlan.ts`, pure) & Instant Picker (`src/core/instant.ts`, pure)
- Deterministic slots (`today` backwards `lookbackDays`, pass-based `maxPerDay` 1..3, optional `skipWeekends`).
- Strategies: `newest-first` (default) and `mtime-nearest`.
- `pickInstantInUtcDay(day, offsetMinutes, window, rng)` intersects local working window across `diff ∈ {-1, 0, 1}` with `[0, 1440)` so every commit lands strictly on `day` (UTC) inside local working hours, consuming exactly 2 draws from `mulberry32(seed)`.
- Execution order: grouped by `repoOrder`, ascending by `epochSeconds` per repo.
- `planHash = fnv1a32(...)` verified on `bulk.run` (`BULK_PLAN_CHANGED` on mismatch).

### 7.4 Execution (`src/host/bulkRunner.ts`) & 7.8 Undo
- Split `runner.ts#executePlan` into `executePlanLocked` + `executePlan` (AM-24); `bulkRunner` acquires the repo mutex once per repo batch.
- Stop on first failure (including `verified === false`). Write manifest entry before first commit and append after each commit (`globalState` key `gitflux.bulk.runs`, last 5 runs).
- Undo (unpushed runs only, `HEAD` unchanged, no blockers): `git reset --soft <baseSha>` then `git --literal-pathspecs reset -q --pathspec-from-file=- --pathspec-file-nul` with stdin = all run `path` + `oldPath`. Note: if a run file was already partially staged before the run, undo resets that file's index entry to `<baseSha>`, while unrelated pre-staged files remain staged.

### 7.9 Hard Guardrails
No `--allow-empty`, no file content writes, `maxCommitsPerRun` (default 60, hard cap 400), preview + modal confirmation + `planHash` match, never rewrite pushed history, hooks run normally, per-repo consent for non-workspace repos.

---

## 8. Architecture Fitness Rules (1–11)

Rules 1–6 from `AGENTS.md` remain unchanged. New rules enforced in `eslint.config.mjs` and `test/unit/lint-fitness.test.ts`:
7. `fetch` and Node HTTP modules allowed **only** in `src/host/githubClient.ts`.
8. `vscode.authentication` and `ExtensionContext.secrets` allowed **only** in `src/host/githubAuth.ts`.
9. `node:fs` directory walking for repo discovery allowed **only** in `src/host/repoSet.ts`.
10. `runExecutable(name, argv, opts)` in `src/host/runner.ts` with allowlist `["git", "gh"]`, `resolveExecutable`, `shell: false`.
11. New `src/core/**` modules (`utcDay`, `seededRng`, `planHash`, `instant`, `remoteUrl`, `activityIndex`, `identity`, `bulkPlan`) remain 100% pure.

---

## 9–17. Manifest, Protocol v2, Budgets & Phased Plan

- `PROTOCOL_VERSION = 2` (in Phase 7).
- Webview bundle budget: `≤ 24 KB` gzip (update `phase3Gate.test.ts` in Phase 7 Step 36); `dist/extension.js ≤ 100 KB`; 0 runtime dependencies; `src/core/**` ≥ 95% line coverage; 12-file VSIX allowlist preserved.
- **Phase 6:** Baseline (`docs/baseline-v0.3.x.md`) + pure core modules (`utcDay`, `seededRng`, `planHash`, `remoteUrl`, `instant`, `activityIndex`, `identity`, `bulkPlan`, `types`, `warnings`) + ESLint fitness rules 7–11 + unit tests.
- **Phase 7 (`v0.4.0`):** Identity Check (`runner.ts` `resolveExecutable`/`runExecutable`/`readGit` options, `githubClient.ts`, `githubAuth.ts`, `stateStore.ts`, `identityService.ts`, Protocol v2, `TabBar`/`IdentityTab`/`ConfirmPill`, `phase3Gate.test.ts` 24 KB budget).
- **Phase 8 (`v0.5.0`):** Repo Set (`repoSet.ts`) + Activity Map (`activityScanner.ts`, `activityService.ts`, `ActivityTab`/`ActivityGrid`).
- **Phase 9 (`v0.6.0`):** Backlog Spread (`executePlanLocked`, `bulkRunner.ts`, `BulkTab`/`BulkPreview`, undo, `safetyClaims.test.ts`).
- **Phase 10:** Multi-OS CI hardening, `AGENTS.md` & `AGENT_CONTEXT.md` sync, release notes.

---

## 18. Deferred (Do Not Implement)
Manual per-row day editing in Bulk preview; editor-area pop-out panel; SSH identity probe; GitHub Enterprise Server; persisted activity DB; automatic `git fetch` of scanned repos; Copy/Send-to-Terminal for bulk; multiple GitHub accounts side by side; commit signing checks; contribution export/sharing images.
