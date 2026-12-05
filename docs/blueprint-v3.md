# GitFlux v0.4.1 Hardening and Polish — Ratified Blueprint

**Status:** RATIFIED (`2026-12-05`). Amendments **AM-26 through AM-32** approved by owner.  
**Baseline:** GitFlux `0.4.0`, `PROTOCOL_VERSION = 2`. 43 test files (628 passed, 36 skipped on macOS), 99.48% line coverage in `src/core/**`, 0 type errors, 0 lint warnings across all 11 fitness rules, `dist/extension.js` = `102,383` bytes, `dist/webview/main.js` gzip = `22,287` bytes, 12-file VSIX, zero runtime dependencies.  
**Companion documents (read-only):** `docs/blueprint.md`, `docs/blueprint-v2.md`, `docs/amendments.md`, `AGENTS.md`, `docs/AGENT_CONTEXT.md`.

---

## 0. Ground Rules (Inherited, Unchanged)

1. Build only what this document specifies (YAGNI). Everything in Section 6 (Deferred) is forbidden in this release line.
2. All 11 Architecture Fitness Rules in `AGENTS.md` remain enforced. No rule is relaxed.
3. Surgical edits only: touch only the files needed for the current phase, match existing style, and remove only what your own edits made redundant.
4. Every phase ends with its gate. Do not start the next phase until the gate is green.
5. Security fixes in Phase 13 are tests-first: write the failing reproducing test before the fix.
6. Never use `--no-verify`, `--force`, `--allow-empty` (bulk), or `git reset --hard`.
7. Zero runtime dependencies (`package.json`) and strictly `12` allowlisted files in `npx vsce ls` remain hard invariants.

---

## 1. Ratified Amendments (AM-26 through AM-32)

| ID | Title | Specification |
| --- | --- | --- |
| **AM-26** | Host IPC Membership & Hardening | `isWebviewToHost` in `src/host/messages.ts` remains the single entry guard. Enforce known-set membership for `repoKey` in `activity.removeRepo` and `runId` in `bulk.undo`, and back every `WebviewToHost` variant with table-driven hostile tests. |
| **AM-27** | Settings Scope Hardening | Set `gitflux.push.defaultEnabled` and `gitflux.shell` to `"scope": "application"` in `package.json`. Assert all security-sensitive scopes in `test/unit/manifest.test.ts`. |
| **AM-28** | `gh` Child-Process Env Allowlist | `runExecutable("gh", ...)` passes only allowlisted env vars (`PATH`, `HOME`, `USERPROFILE`, `XDG_CONFIG_HOME`, `APPDATA`, `LOCALAPPDATA`, `LANG`, `LC_*`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `http_proxy`, `https_proxy`, `no_proxy`, `TMPDIR`, `TEMP`, `TMP`) plus `GIT_TERMINAL_PROMPT=0` and `LC_MESSAGES=C`. Never inherits `GH_HOST`, `GH_TOKEN`, `GITHUB_TOKEN`, or `GH_ENTERPRISE_TOKEN`. |
| **AM-29** | Untrusted-Repo Read Hardening | All scan/discovery git calls (`repoSet.ts`, `activityScanner.ts`) pass `-c core.fsmonitor=false -c core.pager=cat -c diff.external= -c core.sshCommand=false -c protocol.ext.allow=never` with `GIT_OPTIONAL_LOCKS=0`. Verified by a hostile-config fixture repo canary test. Never set `GIT_CONFIG_GLOBAL=/dev/null` (global `user.email` must remain readable). |
| **AM-30** | Atomic Undo Guard | `undoBulkRun` uses atomic compare-and-swap `git update-ref -m "GitFlux: undo bulk run" HEAD <baseSha> <lastSha>` instead of `git reset --soft <baseSha>`, preceded by remote-containment check (`branch -r --contains <oldestSha>`) and followed by literal NUL pathspec index reset. Refuses with `UNDO_HEAD_MOVED` or `UNDO_PUBLISHED` without mutating index or worktree. |
| **AM-31** | Host Bundle Budget Adjustment | Raise the host bundle cap in `test/unit/phase3Gate.test.ts` and `AGENTS.md` from `100 KB` (`102,400` B) to **`120 KB` (`122,880` B)** because `dist/extension.js` is already minified with `legalComments: "none"` at `102,383` B. Webview gzip budget stays `24 KB` (`24,576` B). |
| **AM-32** | Webview Accessibility & Visual Baseline | `TabBar` moves DOM `.focus()` on `ArrowLeft`/`ArrowRight`/`Home`/`End`, wires `aria-controls` + `role="tabpanel"` in `App.tsx`; `ActivityGrid` adds a compact legend, today marker class, and non-color marker/pattern cue in `Differences` mode — strictly CSS classes and `--vscode-*` variables (zero inline `style=`, zero `innerHTML`). |

---

## 2. Phased Execution Plan (Phases 11–15)

### Phase 11: Documentation Sync, Baseline Snapshot & S-9 Fix
1. Record clean `v0.4.0` baseline metrics (bundle sizes, `esbuild` metafile top contributors, 43 test files / 628 tests, 99.48% coverage) in `docs/baseline-v0.4.0.md`.
2. Sync `AGENTS.md` (`9 Critical Engineering Gotchas`, updated test counts, `ONBOARDING_PROMPT.md` and `CHANGELOG.md` in tree) and `docs/AGENT_CONTEXT.md` (version `0.4.0`, `AM-01..AM-25`, `S1–S14`, real test/bundle numbers).
3. Add `DEV-7` to `docs/deviations.md` documenting shipping Identity, Activity, and Backlog Spread together in `v0.4.0` instead of split `0.4/0.5/0.6` releases.
4. Fix **S-9**: `gitflux.github.provider` is `application`-scoped in `package.json`; remove the invalid `ConfigurationTarget.Workspace` write branch from `setProvider` in `src/host/panelProvider.ts`, update `test/unit/panelProvider.test.ts`, and correct the `CHANGELOG.md` line.
- **Gate 11:** Section 5 gate green; no stale `0.3.1` / `AM-18` / `622` / `6 Critical` references outside historical changelog sections.

### Phase 12: Ratify AM-31 Host Bundle Budget & Amendments Register
1. Append **AM-26 through AM-32** to `docs/amendments.md`.
2. Update `test/unit/phase3Gate.test.ts` and `AGENTS.md` host bundle cap from `100 * 1024` to `120 * 1024` (`122,880` bytes).
- **Gate 12:** Section 5 gate green; `dist/extension.js` has ~20 KB headroom; `npx vsce ls` = 12 files.

### Phase 13: Security Hardening (Tests First)
1. **AM-26 / S-1:** Add table-driven hostile IPC tests for every `WebviewToHost` variant; tighten known-set membership checks in `activity.removeRepo` and `bulk.undo`.
2. **AM-27 / S-8:** Set `gitflux.push.defaultEnabled` and `gitflux.shell` to `"scope": "application"` in `package.json`; assert security-sensitive scopes in `test/unit/manifest.test.ts`.
3. **AM-28 / S-5 / S-6 / S-7:**
   - Implement minimal env allowlist for `runExecutable("gh", ...)` in `src/host/runner.ts`.
   - Extend `redactSecrets` in `src/host/githubClient.ts` to redact `Authorization: token ...` and URL-embedded credentials (`https://user:pass@host`); add stderr & GraphQL error redaction tests.
   - Replace `response.arrayBuffer()` in `readBodyWithCap` with streaming `response.body.getReader()` + incremental byte cap + `reader.cancel()` on overflow; add chunked-overflow test.
4. **AM-29 / S-2:** Add read-only `-c` overrides to `repoSet.ts` and `activityScanner.ts` + hostile-config fixture repo canary test.
5. **S-3:** Filter `.cmd`/`.bat` out of `resolveExecutable` in `src/host/runner.ts` + explicit unit test.
6. **AM-30 / S-4:** Switch `undoBulkRun` in `src/host/bulkRunner.ts` to atomic `git update-ref -m "GitFlux: undo bulk run" HEAD <baseSha> <lastSha>` + race test verifying `UNDO_HEAD_MOVED` leaves index and worktree untouched.
7. **S-10:** Add a 60 s timeout + `AbortSignal` race around `repo.push` in `src/host/bulkRunner.ts` + non-responding stub test verifying mutex release.
8. **S-11:** Pin all GitHub Actions in `.github/workflows/ci.yml` and `.github/workflows/publish.yml` to full commit SHAs (with `# v4` comments).
9. **S-12:** Confirm `README.md` honesty framing and `safetyClaims.test.ts` remain intact.
- **Gate 13:** All new tests pass; `dist/extension.js <= 122,880` B; zero lint/type errors; 12-file VSIX.

### Phase 14: Webview Accessibility & Visual Polish (CSS-Class Only)
1. **AM-32 (`TabBar` & `App`):** Add button refs in `TabBar.tsx` to move DOM `.focus()` on `ArrowLeft`/`ArrowRight`/`Home`/`End`, wire `aria-controls` + `role="tabpanel"` in `App.tsx`, and add a unit test.
2. **Heatmap Polish (`ActivityGrid`, `ActivityTab`, `styles.css`):** Add compact color legend, today cell marker class, and non-color pattern/marker cue in `Differences` mode, preserving every cell's `aria-label`.
3. **Loading/Empty States:** Polish Activity and Bulk loading/empty states using existing progress messages (no new protocol messages); extend `test/unit/activityTab.test.ts`.
- **Gate 14:** `dist/webview/main.js` gzip `<= 24,576` B; zero `React.createElement`; zero inline `style=` / `innerHTML`; all 11 fitness rules green.

### Phase 15: Release v0.4.1
1. Bump `package.json` and `package-lock.json` to `0.4.1`, update `CHANGELOG.md` (mapping each item to a merged test) and `README.md` VSIX example.
2. Run the full Section 5 verification gate locally and verify 3-OS CI green after push to `main`.
3. Tag `v0.4.1` only after owner sign-off.

---

## 3. Verification Gate (End of Every Phase)

1. `npm run build` (host `<= 122,880` B after Phase 12, webview gzip `<= 24,576` B).
2. `npm run typecheck` (0 errors).
3. `npm run lint` (0 errors, 0 warnings; all 11 fitness rules).
4. `CI=true npm run test:coverage` (all test files green, `src/core/**` line coverage `>= 95%`).
5. `REQUIRE_SHELLS=bash,zsh,sh,fish,pwsh npm run test:shell` (when quoting/shell files are touched).
6. `npm run package && npx vsce ls` (strictly `12` allowlisted files; remove temporary `.vsix` after verifying).

---

## 4. Deferred (Do Not Implement in v0.4.1)

Status-bar streak-at-risk (AM-33), per-repo commit message history (AM-34), author vs committer date toggle, manual per-row day editing in Bulk preview, editor-area pop-out panel, SSH identity probe, GitHub Enterprise Server, persisted activity database, automatic `git fetch`, Copy/Send-to-Terminal for bulk, multi-account side by side, commit signing checks, contribution export images, and multi-file host bundles.
