# Changelog

All notable changes to **DSH-AGY-Collaborator** (`agy-dsh-collab`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.9.7] - 2026-12-27

### Added
- Include MCP startup instructions and show the effective model policy source and timestamp in `dsh_list_models`. Legacy policies without timestamps use the configuration file's modification time.
- Detect DeepSeek Harness Desktop on Windows and the bundled launcher in standard macOS Applications folders.
- Check the SDK handshake from the installer or the sidecar Models tab without a model request. The sidecar reports the runtime, DSH version when available and credential readiness.

### Fixed
- Inherit MCP tools in the bundled swarm supervisor without registering the host's deferred MCP dispatcher as a native tool.
- Defer board prompts until workers finish their current turn. Skip directives already read by the worker and keep report citations from waking peers.
- Guide Windows read-only workers toward native file tools for Unicode paths and constrained PowerShell sessions.
- Recognize the Desktop ASAR both as a file under Node.js and as a virtual directory in Antigravity's Electron sidecar. Report missing files, launch errors and failed SDK handshakes separately in the sidecar's language.
- Launch the Windows Desktop executable with its bundled CLI and isolated child environment, avoiding direct execution of `dsh.cmd`.
- Keep explicit SDK commands and compatible npm CLI installations first. Preserve custom MCP environment variables on plugin upgrades.

## [2.9.6] - 2026-12-26

### Added
- **Floating resizable Graph Inspector** inside both `Sonar` and `Lineage` canvases with a top drag-resize handle (min `116px`, default `248px` / ~4 rows, capped at `54%` stage height) and double-click expand toggle.
- **Responsive horizontal Lineage swimlane layouts** (`1–4` pods single-column, `5–10` bilateral around centered Boss, `11+` top-centered Boss with 3 balanced columns and zero edge crossings).
- **Aggregated `/dsh-swarm` inline MCP App card** attached to `dsh_plan_swarm` (`mode: 'swarm'`), featuring wave scoping, member deduplication, attention prioritization, inline drill-down with `Back to Swarm`, and auto-stop polling when terminal.
- Scoped `dsh_app_list_runs` with optional `rootConversationId` / `boardId` returning `scopedRuns` and `plan`.

### Changed
- Bounded `Sonar` and `Lineage` stage heights to the viewport with uniform world-per-pixel panning, isolated inspector scroll/pointer handling, and canvas click-to-dismiss.
- Prioritized `@memberName` flex width over summary text in single-task inline cards to prevent aggressive name truncation.

### Fixed
- Removed duplicate inline MCP App UI metadata from `dsh_wait` so workers no longer render twice alongside `dsh_dispatch`.
- Enriched `dsh_app_get_timeline` with resolved `lineageRole` so subordinate whale avatars match `dsh_board`.

## [2.9.5] - 2026-12-26

### Added
- **Redesigned Graph `Lineage` swimlanes** with grouped pod cards, worktree badges, and structured status lanes.
- **Redesigned Graph `Board` circular orbit** communication diagram with unique-`#seq` pill deduplication and non-overlap relaxation.
- Unified wheel zoom, left/middle drag pan, floating zoom control bar, and `prefers-reduced-motion`-aware SMIL packet animations across `Sonar`, `Lineage`, and `Board` canvases.

### Fixed
- Hoisted `Lineage` and `Board` legend CSS tokens so legend lines and markers render consistently across light and dark themes.
- Isolated Graph-to-Board jump filters from the standalone `Board` tab state so returning to the `Board` tab restores its own filters.

## [2.9.4] - 2026-12-23

### Changed
- Added optimistic debounced in-place saves (`350ms`) with scroll anchoring and echo suppression in both the `dsh_board` sidecar and `agy-dsh-app-ui`, eliminating full-list refresh flashes when toggling models.

### Fixed
- Pinned `Models` provider ordering for the active session so checking or unchecking models no longer jumps provider groups around mid-edit.

## [2.9.3] - 2026-12-23

### Added
- **Hierarchical `Project -> Session -> Board` browser** for global shared boards with workspace filtering, breadcrumbs, and back navigation in both `dsh_board` and `agy-dsh-app-ui`.
- Enriched `BoardSummary` metadata with `project`, `session`, and `cwd` resolved from runs, `plan.json`, and registered board members.

### Changed
- Normalized `#channel` handling consistently across board storage, MCP responses, sidecar views, and the inline MCP App UI.

## [2.9.2] - 2026-12-22

### Added
- Streamlined bilingual documentation (`README.md` and `README.zh.md`) with project logo and `assets/whale-pod.svg` showcase.

### Fixed
- Prevented CJK and long-label text overflow in `Board Flow` and `Sonar` Graph SVG nodes using pixel-aware width budgeting and `<clipPath>` clamping.

## [2.9.1] - 2026-12-22

### Added
- **Interactive central Sonar Boss hub**: clicking the Boss hub opens a session overview Inspector with direct `Overview`, `Board`, and `Fit` shortcuts.

### Changed
- Classified Windows Sandbox ACL repair scripts (`diagnose-windows-sandbox-acl.ps1` / `SetNamedSecurityInfoW failed (Win32 5)`) as Tier-3 mandatory user escalation in the approval gate, supervisor prompt, and rules.

### Fixed
- Resolved `/dsh-swarm` `[need-help]` / `board_request_help` race conditions: prioritized `NEEDS_ASSISTANCE` over `COMPLETED` in `waitForAnyBoundary`, woke waiting workers only on direct Boss/Supervisor `@mention` replies, and prevented stale help re-triggers.

## [2.9.0] - 2026-12-21

### Added
- Initial public open-source release of **DSH-AGY-Collaborator** (`agy-dsh-collab`).
- **Multi-channel DSH `0.2.x` & `0.3.0-rc.x` runtime bridge** with read-only provider/model discovery, per-session checked model pool with active-run locking, isolated provider patches, and single-key in-memory credential injection.
- **Non-blocking `/dsh-swarm` 3-tier orchestration** (`Boss -> Flash Supervisor -> DSH Workers`) backed by `plan.json`, a 0-token Shared Message Board, optional Git worktree isolation, and 4 permission presets (`read-only`, `workspace-write`, `auto`, `danger-full-access`).
- **Native Antigravity `dsh_board` sidecar** (`Overview`, `Runs`, `Members`, `Graph`, `Models`, `Board`), slim single-file inline MCP App UI (`< 600 KiB`) with GFM tables and LaTeX-to-MathML rendering, optional `dsh web` plugin (`dsh-agy-collab-board`), and procedural `22x18` Pixel Whale Pod avatars (Boss + 10+1 department hats + worker states).
- Portable cross-platform defaults (`~/.dsh-agy-collab`), dynamic `dsh` binary resolution, release packager (`scripts/package-release.mjs`), and automated unit/integration test + mock smoke suite.

[Unreleased]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.7...HEAD
[2.9.7]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.6...v2.9.7
[2.9.6]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.5...v2.9.6
[2.9.5]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.4...v2.9.5
[2.9.4]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.3...v2.9.4
[2.9.3]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.2...v2.9.3
[2.9.2]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.1...v2.9.2
[2.9.1]: https://github.com/Saknutella/DSH-AGY-Collaborator/compare/v2.9.0...v2.9.1
[2.9.0]: https://github.com/Saknutella/DSH-AGY-Collaborator/releases/tag/v2.9.0
