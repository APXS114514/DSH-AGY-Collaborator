# agy-dsh-collab (`v2.9.0`)

**Antigravity × DeepSeek Harness (DSH)** collaboration plugin: let **Google Antigravity** keep its full native coding, reasoning, plugin, and browser capabilities while delegating heavy multi-file coding, parallel workers, non-blocking **`/dsh-swarm`** runs, and DSH Agent Teams **on demand** to local **`dsh --profile sdk`** sessions.

Includes:

- **Antigravity MCP Server & App UI (`ui://`)**: 17 model tools + 12 app-only tools, collapsible native-style inline cards, structured tool/approval views, GFM tables & LaTeX→MathML rendering, and a 4-segment token bar.
- **Native `dsh_board` Sidecar**: `Overview` / `Sonar` / `Graph` / `Runs` / `Members` / `Models` / `Team Tasks` / `Board` tabs with zero-token `plan.json` tracking, 10+1 **Hybrid Pixel Whale Pod** avatars, live single-line activity shimmer, and hidden `0x0` polling pause.
- **DSH Web UI Board (`dsh-agy-collab-board`)**: optional Cordis plugin adding an isolated **AGY Collab** view inside `dsh web` with project-grouped members, `apply_patch` per-file diffs, resizable content width, and chronological shared board threads.

---

## Key Capabilities

- **On-Demand Hybrid Orchestration**: Supports direct `Boss → Worker` execution, parallel workers with `dsh_wait` (Wait Any), and Plan B **non-blocking `/dsh-swarm`** (`Boss → 1x Flash native dsh-supervisor → 100% DSH model-pool workers` over a shared board with Reactive Wakeup on `[NEEDS_DECISION]` / `[DONE]`).
- **Multi-Channel Model Discovery & Session Model Pool**: Read-only discovery of official `deepseek-official` and local DSH `llm-pi-ai` providers from `~/.dsh/profiles/{web,desktop}/cordis.patch.yml` (plus optional `config.json` overrides). Generates per-provider isolated patches and injects **only the single selected `apiKeyEnv`** into child process memory. Per-session model pools lock automatically (`409 Conflict` / `SESSION_LOCKED`) while tasks are active.
- **4-Tier Permission Presets & Safety Redlines**: `read-only`, `workspace-write` (default), `auto` (mounts `@deepseek-ai/dsh-experimental-auto-review` on demand), and user-gated `danger-full-access` (never self-escalated).
- **0-Token Shared Message Board & Upward Help**: Persisted at `<AGY_DSH_COLLAB_HOME>/boards/<boardId>/` with monotonic `#seq`, channels, `@mention` auto-wake via `BoardWatcher`, and `NEEDS_ASSISTANCE` escalation (DSH workers never spawn Antigravity sessions).
- **Optional Git Worktree Isolation**: Pass `workspace: "worktree"` to run edits on an isolated branch `agy-dsh/<member>-<suffix>` under `<AGY_DSH_COLLAB_HOME>/worktrees/<taskId>`, with `status` / `diff` / `merge` / `cherry_pick` / guarded `cleanup` (never auto-runs `git push`).
- **10+1 Hybrid Pixel Whale Hierarchy**: Crowned `Boss`, 10 concrete department hats (`eng`, `dispatch`, `data`, `qa`, `ops`, `perf`, `research`, `design`, `security`, `docs`) plus `general` supervisor fallback, matched direct workers wearing department hats, and subordinate/unmatched workers staying hatless candy-colored whales with clear `running` / `waiting` / `help` / `failed` anomaly signals.

---

## Prerequisites

| Dependency | Notes |
| :--- | :--- |
| **Google Antigravity** | Installed and launched at least once |
| **Node.js ≥ 18** (22+ recommended) | Runs the installer, MCP server, and sidecar |
| **DeepSeek Harness (`dsh`)** | `npm i -g @deepseek-ai/dsh` (compatible with `0.2.x` & `0.3.0-rc.x`), configured with API key(s) in `~/.dsh` |
| **pnpm** | Required for building from source or installing the DSH Web UI board plugin |

---

## Quick Install (GitHub Releases)

1. Download `agy-dsh-collab-v2.9.0.zip` from **GitHub Releases** and extract it.
2. Run the installer inside the extracted folder:
   - **Windows**: `install.cmd` (Antigravity plugin only) or `install-all.cmd` (also installs the DSH Web UI board)
   - **macOS / Linux**: `./install.sh` or `./install.sh --all`
   - **Cross-platform / dry run**: `node install.mjs --all --dry-run`
3. Restart Antigravity (or refresh Customizations) to load **DSH Collab Executor**. If you installed the DSH Web UI board, restart `dsh web` and hard-reload.
4. Uninstall with `node install.mjs --uninstall` (add `--all` to also remove the DSH Web UI board). Collaboration data under `~/.dsh-agy-collab` is preserved.

---

## Local Development, Build & Test

```bash
# Install dependencies
pnpm install

# Full build (shared -> app-ui -> mcp -> agy-plugin -> dsh-collab-board)
pnpm run build

# Typecheck all TypeScript packages
pnpm run typecheck

# Run full unit & integration test suite
pnpm test

# Offline protocol & isolation smoke test (mock DSH SDK)
pnpm run smoke:mock

# Optional live smoke test against local `dsh --profile sdk`
pnpm run smoke:live

# Install/update the local Antigravity plugin (~/.gemini/config/plugins/agy-dsh-collab)
node scripts/install-agy-plugin.mjs

# Build a distributable release archive under release/
pnpm run package
```

To verify the DSH Web UI plugin profile resolves with zero warnings:

```bash
dsh --profile web --dump-config
```

To bump the workspace SemVer across all manifests:

```bash
node scripts/bump-version.mjs <patch|minor|major|X.Y.Z>
```

---

## Repository Structure

```text
DSH-AGY-Collaborator/
├── package.json                  # pnpm workspace scripts & metadata
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── scripts/
│   ├── mock-dsh-sdk-server.mjs   # Offline NDJSON JSON-RPC 2.0 mock DSH SDK
│   ├── smoke-dsh-sdk.mjs         # Protocol & isolation smoke test
│   ├── bump-version.mjs          # Lockstep SemVer updater
│   ├── install-agy-plugin.mjs    # Local installer for ~/.gemini/config/plugins/agy-dsh-collab
│   ├── package-release.mjs       # Release packager with secret scan & SHA-256 manifest
│   └── release/                  # Cross-platform install.{mjs,cmd,sh} & README template
└── packages/
    ├── shared/                   # Paths, dsh locator, schemas, patch parser, model catalog, UI logic, stores, ChangeBus
    ├── agy-dsh-mcp/              # MCP server, SDK client, WorktreeManager, BoardWatcher, Sidecar API handlers
    ├── agy-dsh-app-ui/           # Vanilla TS singlefile MCP App frontend (< 600 KiB)
    ├── agy-plugin/               # Antigravity plugin manifest, skills (/dsh-collab, /dsh-swarm, /dsh-executor), dsh-supervisor agent, rules, dsh_board sidecar
    └── dsh-collab-board/         # DSH Web UI Cordis plugin (Host API, React client, zh/en locales)
```

---

## Data Isolation & Environment Variables

All collaborative runtime artifacts (`dsh-home/`, `patches/`, `sessions/`, `runs/`, `boards/`, `worktrees/`, `backups/`) live under an isolated directory and **never** write into `~/.dsh/sessions` or pollute target project repositories.

| Variable | Default | Description |
| :--- | :--- | :--- |
| `AGY_DSH_COLLAB_HOME` | `~/.dsh-agy-collab` | Override the isolated collaboration data root |
| `AGY_DSH_ROOT` | Auto-detected from `PATH` / npm globals | Override the `@deepseek-ai/dsh` package directory |
| `AGY_DSH_SDK_COMMAND` | Auto-detected `dsh --profile sdk` | Override the SDK launch command (string or JSON array) |
| `AGY_DSH_DEFAULT_MODEL` | `deepseek-flash` | Override the fallback default model |
| `AGY_DSH_APP_HTML` | `${PLUGIN_ROOT}/dist/app.html` | Override the bundled MCP App HTML path |

---

## Security Guardrails

- **Credential isolation**: `~/.dsh/.credentials.yaml` and `~/.dsh/.env` are read strictly read-only; secrets are never copied to isolated directories, written to patches/logs, or returned over MCP/HTTP. Only the single `apiKeyEnv` required by the chosen provider is injected into the child process environment in memory.
- **No self-escalation**: `danger-full-access` requires explicit user approval (`confirmDangerFullAccess: true`).
- **No unsolicited overrides**: `allowUnlistedOverride: true` is restricted to one-shot runs where the user explicitly named an unlisted model.
- **No automatic `git push`**: Worktree cleanup refuses unmerged/dirty branches unless explicitly forced with user confirmation.
