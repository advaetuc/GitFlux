# GitFlux v0.3.x Baseline Snapshot

**Captured:** 2026-12-04  
**Package Version:** `0.3.1` (`package.json`)  
**Protocol Version:** `1`  

## Verification Results

| Check | Result |
|---|---|
| `npm run typecheck` | Passed (0 errors across `tsconfig.json` and `tsconfig.webview.json`) |
| `npm run lint` | Passed (0 errors, 0 warnings) |
| `CI=true npm run test:coverage` | 26 test files passed (537 passed, 36 skipped, 573 total) |
| `src/core/**` coverage | 99.40% Stmts / 96.85% Branch / 100% Funcs / 99.40% Lines |
| `npm run build` | Passed |
| `npm run package` | `gitflux-0.3.1.vsix` (251,648 bytes / 245.75 KB, 14 VSIX entries) |
| `npx vsce ls` | 12 files |

## Bundle Sizes

- `dist/extension.js`: **43,468 bytes** (42.45 KB)
- `dist/webview/main.js`: **45,296 bytes** (44.23 KB)
- `dist/webview/main.js` (gzip): **15,790 bytes** (15.42 KiB)

## `src/core/**` Coverage Breakdown

| File | % Stmts | % Branch | % Funcs | % Lines | Uncovered Lines |
|---|---:|---:|---:|---:|---|
| `execPlan.ts` | 100 | 100 | 100 | 100 | — |
| `heatmap.ts` | 100 | 100 | 100 | 100 | — |
| `jitter.ts` | 100 | 100 | 100 | 100 | — |
| `message.ts` | 100 | 100 | 100 | 100 | — |
| `path.ts` | 100 | 100 | 100 | 100 | — |
| `plan.ts` | 99.06 | 95.16 | 100 | 99.06 | 147–148 |
| `quote.ts` | 100 | 88.23 | 100 | 100 | 17, 25 |
| `shellRender.ts` | 98.68 | 94.87 | 100 | 98.68 | 162–163 |
| `timestamp.ts` | 98.88 | 98.18 | 100 | 98.88 | 25 |
| `warnings.ts` | 100 | 100 | 100 | 100 | — |
| **All files** | **99.40** | **96.85** | **100** | **99.40** | — |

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
