<p align="center">
  <img src="packages/agy-plugin/assets/logo.svg" alt="DSH-AGY-Collaborator" width="120" height="120" />
</p>

<h1 align="center">DSH-AGY-Collaborator</h1>

<p align="center">
  <strong>Antigravity × DeepSeek Harness — On-demand multi-agent coding collaboration.</strong>
</p>

<p align="center">
  <a href="https://github.com/Saknutella/DSH-AGY-Collaborator/actions/workflows/ci.yml"><img src="https://github.com/Saknutella/DSH-AGY-Collaborator/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/Saknutella/DSH-AGY-Collaborator/releases"><img src="https://img.shields.io/github/v/release/Saknutella/DSH-AGY-Collaborator" alt="Latest Release" /></a>
</p>

<p align="center">
  English | <a href="README.zh.md">中文</a>
</p>

**DSH-AGY-Collaborator** (`agy-dsh-collab`) bridges **Google Antigravity** with your local **[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`)** runtime.

Keep Antigravity in the driver's seat for architecture, reasoning, browser workflows, and final review, while delegating heavy multi-file implementation, parallel workers, and background `/dsh-swarm` runs to local DSH sessions on demand — with live timelines, inline diffs, interactive topology, and an optional DSH Web UI board.

> [!NOTE]
> Compatible with DeepSeek Harness `0.2.x` & `0.3.0-rc.x`. All collaboration state lives under `~/.dsh-agy-collab` and never writes to `~/.dsh/sessions` or pollutes your project repositories.

## Highlights

- **On-Demand Delegation & Swarm** — Hand off focused coding tasks with `/dsh-collab`, or launch non-blocking parallel teams with `/dsh-swarm` that coordinate over a shared board and notify the main session when decisions or final review are needed.
- **Multi-Channel Model Pool** — Automatically discovers your configured DSH providers and models (read-only), letting you curate each session's available models and reasoning effort directly from the sidecar.
- **Live Visual Workspace** — Follow runs, file diffs, token usage, members, and interactive **Sonar** / **Lineage** / **Board** views inside Antigravity's native **DSH Collab** sidecar, plus an optional **AGY Collab** view in `dsh web`.
- **Isolated & User-Gated** — Read-only credential loading, optional Git worktree isolation for parallel edits, and explicit user approval before high-risk actions.

<p align="center">
  <img src="assets/whale-pod.svg" alt="Pixel Whale Pod — Boss, 10+1 Department Supervisors, and Worker States" width="840" />
</p>

## Quick Start

Install Google Antigravity and Node.js ≥ 18 (22+ recommended for the installer and MCP server). Configure your models and API keys in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Only source builds and the optional DSH Web UI board require `pnpm`.

- **Windows Desktop** users can install the plugin directly. It finds Desktop via its default locations, launcher on PATH or registered installation and runs the SDK with the bundled runtime. No global CLI installation, PATH change or MCP configuration is required.
- **CLI** users can keep their existing npm installation and must meet its Node.js requirements. On macOS the plugin also checks the system and user Applications folders for the Desktop launcher. Linux supports `dsh` on PATH.

### Install from Releases

Download the latest archive from [GitHub Releases](https://github.com/Saknutella/DSH-AGY-Collaborator/releases) (see [CHANGELOG.md](CHANGELOG.md) for release notes), extract it, and run:

- **Windows**: `install.cmd` (Antigravity plugin) or `install-all.cmd` (also installs the DSH Web UI board)
- **macOS / Linux**: `./install.sh` or `./install.sh --all`

Restart Antigravity (and `dsh web` if installed with `--all`). To uninstall later, run `node install.mjs --uninstall` (add `--all` to also remove the Web UI board).

### Install from Source

```bash
git clone https://github.com/Saknutella/DSH-AGY-Collaborator.git
cd DSH-AGY-Collaborator
pnpm install
pnpm run build
node scripts/install-agy-plugin.mjs
```

## Usage

Open **DSH Collab → Models → Check SDK** to see the runtime, DSH version when available, SDK handshake result and credential status. The installer and sidecar run the handshake in a temporary directory without sending model requests. A successful handshake confirms SDK startup. Provider access and billing are separate.

An explicit `AGY_DSH_SDK_COMMAND` takes priority and must include `--profile sdk`. Next come the npm package directory specified by `AGY_DSH_ROOT` and the installed npm CLI. Windows tries Desktop when the CLI is missing or its Node version requirement is known to be incompatible. Upgrades preserve custom MCP environment variables. The sidecar checks its own environment, so overrides set solely in `mcp_config.json` apply only to MCP.

- **`/dsh-collab <task>`** — Delegate a task to DSH using the current session's model pool (supports one-shot `model=...` and `effort=...` overrides).
- **`/dsh-swarm <goal>`** — Run parallel DSH workers asynchronously in the background while keeping the main Antigravity session free.
- **DSH Collab Sidecar** — Open from Antigravity's plugin panel to monitor live progress, inspect diffs, switch session models, and browse shared board threads.

`dsh_list_models` shows where the default model came from. New sessions inherit the global default until a session policy is saved. On Windows, read-only workers are prompted to use native file tools for Unicode paths to avoid encoding errors in constrained PowerShell sessions.

Use `report` for board updates. Citing a peer in a report leaves them idle. To request action, use `post` or `handoff` with `@name`. Busy workers receive unread directives after their current turn. Waking a worker can start a billable model turn.

## Development

```bash
pnpm run build        # Build all workspace packages
pnpm run typecheck    # Typecheck TypeScript packages
pnpm test             # Run unit & integration tests
pnpm run smoke:mock   # Offline protocol & isolation smoke test
pnpm run package      # Build a distributable zip under release/
```

Set `AGY_DSH_COLLAB_HOME` if you want to override the default `~/.dsh-agy-collab` data directory.
