---
name: dsh-collab
description: Run tasks through DSH Collab using the current Session's dynamic multi-channel model pool, optional one-shot model/effort overrides, and interactive in-chat model selection.
---

# `/dsh-collab` Command Workflow

Use `/dsh-collab` to orchestrate coding, refactoring, parallel workers, or DSH Agent Teams via `agy-dsh-collab` while keeping native Antigravity Boss and Supervisor autonomy intact (never force trivial edits, browser automation, or Antigravity-plugin work through DSH).

For full 4-tier permissions, FIFO approvals/questions, Shared Message Board (`dsh_board_*`), Git worktrees (`dsh_worktree`), Wait Any (`dsh_wait`), and `INTERRUPTED` recovery (`dsh_send_message`), follow `dsh-executor`.

## Plan B Non-Blocking Swarms (`/dsh-swarm`)

For multi-worker, non-blocking orchestration, use `/dsh-swarm` (`skills/dsh-swarm/SKILL.md`): the Boss writes a zero-token `plan.json` via `dsh_plan_swarm`, launches **1** lightweight Flash native supervisor (`dsh-supervisor`) that drives **100% DSH model-pool workers** (+ optional DSH verifier) over a shared `boardId`, and ends the turn immediately. On first dispatch, include the clickable side-pane pill `[Open DSH Collab](sidecar://agy-dsh-collab/dsh_board/)`.

## Mode 1: Default Zero-Parameter Dispatch (`/dsh-collab <task>`)

When the user invokes `/dsh-collab <task>` without explicit model or effort parameters:

1. Always pass `conversationId` (the active Antigravity conversation ID) so DSH Collab resolves the root session lineage and applies `<AGY_DSH_COLLAB_HOME>/sessions/<rootConversationId>/model-policy.json`.
2. Call `dsh_list_models({ conversationId })` when inspecting the enabled pool (or omit `provider`/`model`/`reasoningEffort` on `dsh_dispatch` to automatically use the Session's starred default model and configured `reasoningEffort`).
3. If selecting among multiple enabled models in the pool (for cost, multimodal `text+image`, or reasoning strength), choose strictly from the enabled ready models returned by `dsh_list_models({ conversationId })` — do **not** pass `allowUnlistedOverride: true`.

## Mode 2: One-Shot Per-Call Overrides

When the user specifies overrides alongside `/dsh-collab` (e.g. `model=openrouter/anthropic/claude-opus-4-6`, `model=deepseek-v4-pro`, `effort=max`, `perm=read-only`, `worktree`, or natural language such as "use model X with max effort"):

1. **Apply once, never mutate state**: Pass `provider` (if separated or `<provider>/<model>`), `model`, `reasoningEffort` (`off | minimal | low | medium | high | xhigh | max`), `permissionMode`, or `workspace: "worktree"` on that single `dsh_dispatch` call only. Do **not** call `dsh_set_session_models` unless the user asks to change the Session's model pool.
2. **Hard Whitelist & `allowUnlistedOverride` Redline**:
   - If the user-named model is already enabled in the Session pool, dispatch normally without `allowUnlistedOverride`.
   - **ONLY** pass `allowUnlistedOverride: true` when the user **explicitly named** that specific model/provider in their prompt for this one-shot run.
   - **STRICTLY FORBIDDEN**: An agent must NEVER pass `allowUnlistedOverride: true` on its own initiative without explicit user instruction naming that model.
3. **Adaptive Effort**: Omit `reasoningEffort` for non-reasoning models (`["off"]`) or let `dsh_dispatch` resolve from the pool/model capability; if you specify an unsupported tier, `dsh_dispatch` returns the exact supported tiers for that model.

## Mode 3: Interactive In-Chat Model Pool Selection

When the user asks to configure, pick, or update the available DSH models for this Session (e.g., "选择本次可用的 DSH 模型", "configure DSH models"):

1. Call `dsh_list_models({ conversationId, includeAll: true })` (optionally `refresh: true` if newly configured in DSH Web UI).
2. Check the lock status: if any task in this Session or its subagent/swarm lineage is active (`RUNNING`, `WAITING_APPROVAL`, `WAITING_QUESTION`, `NEEDS_ASSISTANCE`), editing is locked (`SESSION_LOCKED` / HTTP `409`). Inform the user (*"有任务运行中，完成后可修改"*) and wait until active runs finish or cancel.
3. Filter candidates to `keyStatus === "ready"` (report `missing`-key providers as unavailable until their key is configured in DSH Web UI / `~/.dsh/.credentials.yaml`), and prompt the user via `ask_question` with `is_multi_select: true`.
4. Persist the user's choices via `dsh_set_session_models({ conversationId, models, defaultModelKey })` (optionally `saveAsGlobalDefault: true` if requested), keeping chat and the Sidecar `Models` tab synchronized without restarting the session.

## Member Naming & 10+1 Department Hats (Hybrid Hierarchy)

- **Boss** (`boss` / `lead` / `coordinator` / `dsh-lead` / `main-session`): royal-blue crown whale.
- **Supervisor** (`supervisor` / `supervisor-<dept>`): wears its matching department hat (or `general` star circlet fallback when unmatched).
- **Direct Worker** (2-tier `Boss -> Worker`): matching a keyword below in `name` or `role` wears that department hat; unmatched workers stay hatless candy-colored whales.
- **3-Tier Sub-Worker** (`kind: "subagent"` / `lineageRole: "swarm-worker"` without `supervisor`): omit `supervisor` from `name`/`role` so sub-workers stay hatless beneath hatted supervisors.

| Dept | Hat | English keywords | 中文关键词 |
|---|---|---|---|
| `eng` | Orange hard hat | `eng`, `engineer`, `backend`, `be`, `core`, `api`, `db`, `server`, `mcp`, `sdk`, `parser`, `runtime`, `code`, `impl`, `patch` | 后端、研发、工程、核心 |
| `dispatch` | Honey headset | `dispatch`, `dispatcher`, `coord`, `router`, `triage`, `relay`, `swarm`, `dsh-supervisor` | 调度、总控、协同、派单 |
| `data` | Lime goggles | `data`, `ml`, `ai`, `model`, `quant`, `analytics`, `stats`, `sql`, `etl`, `sim`, `spice`, `spectre`, `eda`, `circuit`, `analog`, `signal`, `dataset` | 数据、算法、模型、仿真、分析 |
| `qa` | Emerald detective cap + monocle | `qa`, `test`, `tests`, `verify`, `verifier`, `audit`, `auditor`, `review`, `reviewer`, `check`, `lint`, `bug`, `debug` | 测试、验收、审校、审计 |
| `ops` | Sky captain cap | `ops`, `devops`, `release`, `deploy`, `git`, `worktree`, `captain`, `sre`, `ci`, `cd` | 运维、发版、发布、船长 |
| `perf` | Indigo headband + lightning | `perf`, `performance`, `opt`, `optimize`, `bench`, `benchmark`, `speed`, `fast`, `cache`, `bundle`, `refactor`, `cleanup`, `prune`, `migration`, `migrate`, `turbo` | 性能、优化、重构、压测、提速 |
| `research` | Amethyst mortarboard | `research`, `researcher`, `arch`, `architect`, `spec`, `plan`, `planner`, `analyst`, `study`, `survey`, `paper` | 调研、架构、研究、规划 |
| `design` | Sakura beret | `ui`, `ux`, `fe`, `frontend`, `design`, `css`, `style`, `styles`, `visual`, `graph`, `sonar`, `sidecar`, `theme`, `polish`, `avatar`, `icon`, `whale`, `app-ui` | 前端、视觉、界面、设计 |
| `security` | Steel riot helmet + gold shield | `sec`, `security`, `auth`, `oauth`, `crypto`, `perm`, `permission`, `guard`, `policy`, `firewall`, `pentest`, `vuln` | 安全、权限、合规、风控 |
| `docs` | Latte origami boat hat | `doc`, `docs`, `writer`, `readme`, `changelog`, `i18n`, `l10n`, `locale`, `translate`, `copy`, `pm`, `product`, `guide`, `manual`, `wiki` | 文档、翻译、本地化、产品、文案 |
| `general` | Mist-teal star circlet | Supervisor fallback only | 仅作主管兜底 |
