# GitFlux v0.4.0 Baseline Snapshot

**Captured:** 2026-12-05  
**Package Version:** `0.4.0` (`package.json`)  
**Protocol Version:** `2`

## Verification Results

| Check | Result |
|---|---|
| `npm run typecheck` | Passed (0 errors across `tsconfig.json` and `tsconfig.webview.json`) |
| `npm run lint` | Passed (0 errors, 0 warnings across all 11 fitness rules) |
| `CI=true npm run test:coverage` | 43 test files passed (628 passed, 36 skipped, 664 total) |
| `src/core/**` coverage | 99.48% Stmts / 97.24% Branch / 100% Funcs / 99.48% Lines |
| `npm run build` | Passed |
| `npx vsce ls` | 12 files |

## Bundle Sizes

- `dist/extension.js`: **102,282 bytes** (99.88 KB)
- `dist/webview/main.js`: **68,870 bytes** (67.26 KB)
- `dist/webview/main.js` (gzip): **22,287 bytes** (21.76 KiB)

## Top 10 Host Bundle Module Contributors (`dist/extension.js`)

Measured via `esbuild` `metafile` (`minify: true`, `legalComments: "none"`, `external: ["vscode"]`):

| Rank | Module | `bytesInOutput` |
|---:|---|---:|
| 1 | `src/host/panelProvider.ts` | 21,232 |
| 2 | `src/host/githubClient.ts` | 8,170 |
| 3 | `src/host/bulkRunner.ts` | 7,553 |
| 4 | `src/host/runner.ts` | 6,732 |
| 5 | `src/host/activityScanner.ts` | 4,163 |
| 6 | `src/host/repoState.ts` | 4,120 |
| 7 | `src/core/identity.ts` | 4,012 |
| 8 | `src/core/bulkPlan.ts` | 3,536 |
| 9 | `src/host/messages.ts` | 3,415 |
| 10 | `src/host/activityService.ts` | 3,235 |

## `src/core/**` Coverage Breakdown

| File | % Stmts | % Branch | % Funcs | % Lines | Uncovered Lines |
|---|---:|---:|---:|---:|---|
| `activityIndex.ts` | 100 | 100 | 100 | 100 | — |
| `bulkPlan.ts` | 99.6 | 93.4 | 100 | 99.6 | 302 |
| `execPlan.ts` | 100 | 100 | 100 | 100 | — |
| `heatmap.ts` | 100 | 100 | 100 | 100 | — |
| `identity.ts` | 100 | 100 | 100 | 100 | — |
| `instant.ts` | 100 | 100 | 100 | 100 | — |
| `jitter.ts` | 100 | 100 | 100 | 100 | — |
| `message.ts` | 100 | 100 | 100 | 100 | — |
| `path.ts` | 100 | 100 | 100 | 100 | — |
| `plan.ts` | 99.06 | 95.16 | 100 | 99.06 | 147–148 |
| `planHash.ts` | 100 | 100 | 100 | 100 | — |
| `quote.ts` | 100 | 88.23 | 100 | 100 | 17, 25 |
| `remoteUrl.ts` | 97.46 | 95.74 | 100 | 97.46 | 16–17 |
| `seededRng.ts` | 100 | 100 | 100 | 100 | — |
| `shellRender.ts` | 98.68 | 94.87 | 100 | 98.68 | 162–163 |
| `timestamp.ts` | 98.88 | 98.18 | 100 | 98.88 | 25 |
| `utcDay.ts` | 98.68 | 97.77 | 100 | 98.68 | 28 |
| `warnings.ts` | 100 | 100 | 100 | 100 | — |
| **All files** | **99.48** | **97.24** | **100** | **99.48** | — |

## `npx vsce ls` Allowlist (12 files)

1. `package.json`
2. `README.md`
3. `LICENSE`
4. `resources/icon.png`
5. `dist/extension.js.map`
6. `dist/extension.js`
7. `dist/webview/main.js.map`
8. `dist/webview/main.js`
9. `dist/webview/main.css.map`
10. `dist/webview/main.css`
11. `dist/webview/codicon.ttf`
12. `dist/webview/codicon.css`
