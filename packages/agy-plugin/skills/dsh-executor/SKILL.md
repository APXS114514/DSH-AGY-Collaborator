---
name: dsh-executor
description: Orchestrate heavy coding, batch refactoring, parallel workers, and Agent Teams via local DeepSeek Harness (dsh --profile sdk) with native 4-tier permissions, optional git worktrees, 0-token shared message boards, and isolated session persistence.
---

# DSH Executor Orchestration Guide

DSH Collab is an **on-demand** execution capability—**never** a mandatory intermediary. Antigravity Main Sessions (Boss) and Antigravity Subagents / `/swarm` Workers (Supervisors) keep full native autonomy to read/edit code, reason, use plugins, and drive the browser directly whenever a task is small, needs Antigravity-only tools, or suits direct handling.

Treat every DSH Collab member (`dsh_dispatch` worker and its internal DSH subagents/teammates) just like an Antigravity subagent/executor: assign clear ownership, steer/continue it via `dsh_send_message` instead of duplicating work, avoid concurrent conflicting edits in shared workspaces, and independently verify its diffs/tests before reporting done.

## 1. Supported Organization Topologies

1. **Boss Direct (No DSH)**: Handle small changes, complex reasoning, browser/plugin tasks directly with native Antigravity tools.
2. **Vertical Direct (`Boss -> DSH Collab`)**: Call `dsh_dispatch` / `dsh_send_message` directly (`workspace: "inherit"`, no `boardId` needed) for fast single tasks, parallel fan-out, or `enableTeam: true` internal DSH Agent Teams—zero extra board or worktree overhead.
3. **Layered Hybrid (`Boss -> Supervisor -> DSH Collab -> DSH Agent Team/Subagent`)**: Let Antigravity subagents (`EnableMCPTools: true`) or `/swarm` workers supervise DSH teams via a Shared Message Board (`boardId`) and/or isolated git worktrees (`workspace: "worktree"`). Pass `conversationId` (and optionally `parentConversationId` / `rootConversationId`) so child-session runs aggregate automatically in the main session's `DSH Collab` sidecar without leaking into unrelated sessions.
4. **Plan B Async Swarm (`/dsh-swarm`)**: For multi-worker non-blocking runs, call `dsh_plan_swarm(...)` to write a zero-token `<AGY_DSH_COLLAB_HOME>/sessions/<rootConversationId>/plan.json` Overview, launch **1** lightweight Flash native supervisor (`dsh-supervisor`) via `invoke_subagent`, and end the turn immediately. The supervisor drives 100% DSH model-pool workers (+ optional DSH verifier), replies `[NEEDS_DECISION]` to trigger reactive wakeup for Tier-3 decisions, or `[DONE]` so the Boss verifies diffs and merges worktrees. See `/dsh-swarm` (`skills/dsh-swarm/SKILL.md`).

## 2. Native 4-Tier DSH Permission Presets

Pass `permissionMode` on `dsh_dispatch` or dynamically switch mid-session with `dsh_set_permission`:

- `read-only`: Native DSH sandbox read-only mode (ideal for code audits, exploration, or architecture review without writes).
- `workspace-write` *(default)*: Native DSH sandbox scoped to `cwd`; edits/commands needing escalation trigger the approval gate.
- `auto`: Mounts isolated `@deepseek-ai/dsh-experimental-auto-review` and runs `/permission auto` so DSH auto-reviews routine tool calls (escalating only if rejected).
- `danger-full-access`: Skips DSH approval gates and sandboxing.
  - **CRITICAL REDLINE**: Models MUST NEVER self-escalate to `danger-full-access` (via `dsh_dispatch` or `dsh_set_permission`). Only pass `permissionMode: "danger-full-access"` with `confirmDangerFullAccess: true` when the user explicitly requests it or after Tier-3 `ask_question` confirmation.

## 3. Member-Style Orchestration, Wait Any & Resume

1. **Scope, Name & Role First**: Define `cwd`, `role`, `name`, disjoint write scopes, and acceptance criteria before `dsh_dispatch`.
2. **Concurrency Lock**: If `workspace: "inherit"` (default), never edit overlapping files in parallel while a DSH member is active (`RUNNING`, `WAITING_APPROVAL`, `WAITING_QUESTION`, `NEEDS_ASSISTANCE`). For parallel conflicting edits on a Git repo, pass `workspace: "worktree"`.
3. **Dispatch / Parallel Fan-Out / Wait Any / Agent Teams**:
   - Fan out workers with `dsh_dispatch({ ..., wait: false })`, inspect roster via `dsh_list_members({ cwd })`, and wait on whichever worker hits a boundary first with **`dsh_wait({ taskIds: [...], maxWaitMs })`** (Wait Any), or wait on a single task via `dsh_wait({ taskId })`.
   - Pass `enableTeam: true` when a single DSH lead should decompose subtasks across internal DSH subagents / Agent Teams.
   - Multi-channel Models, Session Model Pool & adaptive `reasoningEffort`:
     - DSH Collab automatically discovers `deepseek-official` (`@deepseek-ai/dsh-llm-deepseek`) **and** all third-party `llm-pi-ai` providers configured read-only in `~/.dsh/profiles/*/cordis.patch.yml` (plus optional `config.json` `customProviders`). Only `keyStatus === "ready"` keys are dispatchable, and only the target provider's single `apiKeyEnv` is injected in memory alongside an isolated `<AGY_DSH_COLLAB_HOME>/patches/provider-<id>.yml` patch.
     - Each root Antigravity Session has an isolated model whitelist in `<AGY_DSH_COLLAB_HOME>/sessions/<rootConversationId>/model-policy.json` (editable in Sidecar **Models** tab or via `dsh_set_session_models`, inherited from `config.defaultModelPolicy` or builtin `deepseek-official/deepseek-flash (high)` + `deepseek-v4-pro (high)`).
     - Inspect the Session's enabled ready pool with `dsh_list_models({ conversationId })` (or pass `includeAll: true` to view all channels & `keyStatus`). If `dsh_dispatch` omits `provider`/`model`/`reasoningEffort`, it uses the Session's starred default model & bound effort.
     - **Hard Whitelist & Running Lock**: `dsh_dispatch` rejects models outside the Session pool unless `allowUnlistedOverride: true` is passed **strictly when the user explicitly named that model** (use `/dsh-collab` for one-shot overrides; models MUST NEVER set `allowUnlistedOverride: true` autonomously). Modifying the Session pool is blocked (`SESSION_LOCKED` / HTTP `409`) whenever any task in the Session/subagent/swarm lineage is `RUNNING`, `WAITING_APPROVAL`, `WAITING_QUESTION`, or `NEEDS_ASSISTANCE`.
     - **Adaptive `reasoningEffort`** (`off | minimal | low | medium | high | xhigh | max`): `dsh_dispatch` validates against each model's true supported tiers (prefer `high` or `max` for complex reasoning models when supported; automatically omitted on the wire for non-reasoning `["off"]` models). Resuming via `dsh_send_message` preserves the run's original provider/model unless explicitly overridden.
4. **Steer, Continue & Recover `INTERRUPTED` Runs**:
   - Always prefer `dsh_send_message({ taskId, message })` (or `sessionId`) to give feedback, answer an assistance boundary, continue a finished session, or **resume an `INTERRUPTED` run** whose host MCP server restarted (preserving `dshSessionId`).
5. **Loop on Boundaries**:
   - `RUNNING` -> `dsh_wait({ taskId })` or `dsh_wait({ taskIds })`
   - `WAITING_APPROVAL` -> follow the **3-Tier Approval Policy** below (multiple concurrent approvals queue FIFO without overwriting each other!) then call `dsh_decide_approval`
   - `WAITING_QUESTION` -> answer directly or escalate via `ask_question`, then call `dsh_answer_question`
   - `NEEDS_ASSISTANCE` -> inspect `pendingAssistance` (`blocker` / `tried` / `need`), resolve using Supervisor/Boss native tools/browser/plugins/judgment, then call `dsh_send_message` to unblock the DSH worker
   - `INTERRUPTED` -> call `dsh_send_message` to resume the preserved `dshSessionId`, or delete if no longer needed
   - `COMPLETED` -> verify diffs, changed files, and tests independently before replying.

## 4. Optional Git Worktree Isolation (`workspace: "worktree"`)

- Pass `workspace: "worktree"` (and optional `baseRef`) on `dsh_dispatch` inside a Git repository to isolate edits inside `<AGY_DSH_COLLAB_HOME>/worktrees/<taskId>` on branch `agy-dsh/<member>-<suffix>` (shares `.git` objects; non-Git directories reject with a clear error).
- After inspecting the worker's committed changes, manage the worktree with `dsh_worktree`:
  - `action: "status"` — inspect ahead/unmerged commits, dirty/untracked files
  - `action: "diff"` — review commits and full patch against `baseCommit`
  - `action: "merge"` or `action: "cherry_pick"` — integrate clean committed worktree changes back into `repoRoot` (**NEVER runs `git push`**)
  - `action: "cleanup"` — safely removes the worktree and branch (refuses when unmerged commits or dirty files remain unless `force: true` is explicitly passed after user/supervisor confirmation)

## 5. Cross-Engine 0-Token Shared Message Board & Upward Help

- Optional coordination via `boardId` (and `boardChannel`, `supervisor`) on `dsh_dispatch`, plus MCP tools `dsh_board_post`, `dsh_board_read`, `dsh_board_wait`, and `dsh_board_members`.
- Board storage and polling are local. Waking a worker can start a billable model turn. Use `kind: "report"` for updates and citations. Use `post` or `handoff` with `@name`, `@all` or `@#channel` to request action. Busy workers receive unread directives after their current turn. Keep messages concise and pull incrementally with `since`.
- **No Reverse Orchestration & Standardized Upward Help**:
  - DSH workers **never** spawn or schedule Antigravity agents.
  - Upon completion, DSH workers report to `@<supervisor>` / `@boss`.
  - When repeatedly blocked or needing Antigravity-only plugins/browser/decisions, DSH calls `board_request_help` (or emits `[need-help] ...`), cleanly transitioning the run to `NEEDS_ASSISTANCE` to return control upward until resolved via `dsh_send_message`.

## 6. Three-Tier Approval & Question Redlines

- **Tier 1 (Local Auto Policy in MCP Server)**:
  - Read-only tools (`read`, `read_image`, `glob`, `grep`, `list_subagent_models`, `list_agents`, `wait_agent`, `team_task_list`, `team_task_get`, `mcp__collab_board__*`) and safe read checks inside `cwd` are auto-approved.
  - Obviously destructive commands (`rm -rf /`, `git push --force`, etc.) are auto-denied.
- **Tier 2 (Autonomous Review)**:
  - Call `dsh_decide_approval` directly with `allowed-once` for routine workspace builds, unit tests, linters, and requested edits strictly inside `cwd`.
- **Tier 3 (Mandatory `ask_question` Escalation to User)**:
  - Always call `ask_question` BEFORE approving or passing flags if:
    1. Enabling `permissionMode: "danger-full-access"` with `confirmDangerFullAccess: true`;
    2. Accessing, modifying, or deleting files outside `cwd`;
    3. Destructive deletes, state wipes, `git reset --hard`, or `dsh_worktree cleanup` with `force: true` discarding unmerged work;
    4. `git push`, remote mutations, package publishing, or sensitive external requests;
    5. Ambiguous `WAITING_QUESTION` choices.

## 7. Live Board Inspection

- Side pane link: `[Open DSH Collab](sidecar://agy-dsh-collab/dsh_board/)` (auto-aggregates main session + subagent + `/swarm` worker runs in this session, includes the **Overview** tab from `dsh_plan_swarm` `plan.json`, **Graph**, **Models** tab for Session model pool configuration, plus conditional **Board** tab when `boardId` is used).
- Global dashboard / fallback: `dsh_open_board({})` or `dsh_open_board({ cwd })`.
- User slash workflows: see `/dsh-collab` (`skills/dsh-collab/SKILL.md`) for zero-arg Session pool execution, one-shot `model=` / `effort=` overrides, and in-chat multi-select pool setup; see `/dsh-swarm` (`skills/dsh-swarm/SKILL.md`) for Plan B non-blocking swarms with `dsh_plan_swarm` and a single Flash supervisor.
