# Changelog

All notable changes to **GitFlux** are documented in this file.

## [0.4.0] - 2026-12-04

### Added
- **Identity Check (`Identity` tab + `Committing as` status pill):** Verifies effective Git author identity (`git var GIT_AUTHOR_IDENT` / `git config --show-origin`) against your GitHub account via silent VS Code authentication, GitHub CLI (`gh --hostname github.com`), or an optional PAT stored in `SecretStorage`, with a 9-item verification checklist, manual confirmation, and optional `gitflux.identity.requireVerified` commit gate.
- **Multi-Repo Activity Map (`Activity` tab):** 53×7 Sunday-first UTC heatmap aggregating workspace repositories, `gitflux.repos.scanRoots` directories (`gitflux.repos.scanMaxDepth` 1–6), and manually pinned repos (`gitflux.repos.add`), with **Local / GitHub / Differences** views, per-repo chip filtering, dynamic streak calculation, and **Use this date** / **Plan Bulk from here** handoffs.
- **Backlog Spread + Undo (`Bulk` tab):** Deterministic multi-repo backlog planner (`planHash` verified at execution time, `gitflux.bulk.maxCommitsPerRun` cap, per-repo write consent for non-workspace repos, modal confirmation, and safe soft-reset undo for unpushed runs).
- **Webview Resilience & UX:** Instant pure-CSS tooltips on disabled action buttons, hover readout on the 12-week Commit-tab streak grid, unified VS Code button styling across all tabs, and `TabErrorBoundary`.

### Fixed
- Live streak and Activity Map refresh after commits, HEAD date amends, external Git state changes, and bulk runs/undos.
- Provider switching between VS Code GitHub sign-in, GitHub CLI, and PAT (updating the application-scoped Global setting and interactive session caching).
- Clamped GitHub GraphQL `contributionsCollection` queries to 365 days and surfaced GraphQL error details.
- Forced POSIX basic regular expressions (`-c grep.patternType=basic`) during commit scanning so GitHub noreply emails containing `+` always match.

## [0.3.1] - 2026-11-15

### Changed
- Replaced extension Marketplace icon with transparent 256×256 Liquid-Chrome Y-node icon (`resources/icon.png`) and dark gallery banner.
- Configured OIDC Trusted Publishing workflow for automated VS Code Marketplace releases.

## [0.2.2] - 2026-11-14

### Added
- Selective `--only` commits with custom author/committer timestamps, working-hours jitter, live single-line shell preview across 7 shell dialects, Send to Terminal, 12-week activity heatmap, and unpublished HEAD date amender.
