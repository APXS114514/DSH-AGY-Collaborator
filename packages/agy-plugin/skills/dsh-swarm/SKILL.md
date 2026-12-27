---
name: dsh-swarm
description: Plan B non-blocking DSH Swarm orchestration using a single lightweight Flash native supervisor, 100% DSH model-pool workers (+ optional DSH verifier) over a shared board, and a zero-token plan.json Overview with reactive wakeup on [NEEDS_DECISION] / [DONE].
---

# `/dsh-swarm` — Plan B Non-Blocking DSH Swarm

Use `/dsh-swarm` for multi-worker, long-running, or parallel coding tasks where the Antigravity Boss session should stay free instead of blocking on `dsh_wait` / `dsh_board_wait`.

## Topology (Plan B, 3 Tiers)

```text
Boss (Antigravity main session, non-blocking)
  └─ 1x Flash native Supervisor (dsh-supervisor, lightweight orchestration only)
       └─ 100% DSH model-pool Workers (+ optional DSH Verifier)
            over shared boardId and optional Git worktrees
```

- **Boss**: plans disjoint slices, writes `plan.json`, launches **one** supervisor, then ends the turn.
- **Supervisor** (Flash native subagent): dispatches and monitors DSH workers, handles Tier-2 approvals, relays handoffs, and wakes the Boss only on `[NEEDS_DECISION]` or `[DONE]`.
- **Workers / Verifier** (100% DSH model pool): perform all implementation and verification compute.

## Hybrid Whale Hierarchy & 10+1 Department Naming

All three UIs (`dsh_board`, `agy-dsh-app-ui`, `dsh-collab-board`) render pixel whale tiers consistently:

- **Boss** (`boss` / `lead` / `coordinator` / `dsh-lead` / `main-session`): royal-blue crown whale (highest priority).
- **Supervisor** (`supervisor` / `supervisor-<dept>` / `name` or `role` containing `supervisor`): wears the matching department hat (10 concrete departments below, fallback `general` silver star circlet).
- **Subordinate Workers in 3-tier `/dsh-swarm`** (`kind: "subagent"` or `lineageRole: "swarm-worker"` without `supervisor`): keep ordinary worker names **without** `supervisor` so they stay hatless candy-colored whales (`Crown Boss > Hatted Supervisor > Hatless Workers`).
- **Direct Independent Workers** (2-tier `Boss -> Worker`, no parent supervisor): matching any of the 10 department keywords in `name`/`role` earns that department hat; unmatched workers stay hatless candy-colored whales (never `general`).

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

## Phase 1 — Plan & Non-Blocking Launch (Boss)

1. **Partition work**: split into disjoint file write scopes for `workspace: "inherit"`, or plan parallel isolated branches with `workspace: "worktree"` on Git repositories. Include an optional DSH verifier slice for independent review/testing.
2. **Write the zero-token plan**: call `dsh_plan_swarm({ conversationId, title, goal: { title, line }, tasks, threads, boardId, supervisorName: "dsh-supervisor" })`. This writes `<AGY_DSH_COLLAB_HOME>/sessions/<rootConversationId>/plan.json` with **zero extra LLM tokens** and feeds the `dsh_board` **Overview** tab (alongside `Graph` and `Board`).
3. **Launch exactly one lightweight native supervisor** via `invoke_subagent` with **mandatory `Model: "flash"`**:
   - Prefer the bundled `TypeName: "dsh-supervisor"`. It inherits the plugin's MCP server via `inheritMcp: true`. The native tool allowlist covers file reads and parent communication.
   - Only if the bundled type is absent and the host supports dynamic definitions, register it first:
     `define_subagent({ Name: "dsh-supervisor", Description: "Lightweight Flash background supervisor for DSH Swarm workers", SystemPrompt: <contents matching agents/dsh-supervisor.md>, EnableMCPTools: true, EnableWriteTools: false, EnableSubagentTools: false })`
     then `invoke_subagent({ TypeName: "dsh-supervisor", Role: "DSH Swarm Supervisor", Model: "flash", Prompt: ... })`.
   - Pass `rootConversationId`, `cwd`, `boardId`, permission limits, worker slices, acceptance criteria, and the Tier-3 redlines **verbatim** in the supervisor prompt.
   - On a confirmed agent construction failure or a pre-dispatch `[MCP_UNAVAILABLE]` reply, first confirm the Boss has DSH MCP access and no worker was started on this board. If so, use `invoke_subagent({ TypeName: "self", Role: "DSH Swarm Supervisor", Model: "flash", Prompt: ... })` once, passing the full supervisor instructions and the same brief. Restrict it to DSH coordination, file reads and parent communication. Never use fallback to bypass a denial, retry a timed-out dispatch or duplicate workers. If the fallback lacks MCP access, report the blocker and stop.
4. **Stay non-blocking**: output the clickable side-pane pill `[Open DSH Collab](sidecar://agy-dsh-collab/dsh_board/)` and **end the Turn immediately**. Do not poll or wait; the main session stays completely free.

## Phase 2 — Reactive Wakeup on `[NEEDS_DECISION]`

When the supervisor replies with `[NEEDS_DECISION]` (including `NEEDS_ASSISTANCE` / `board_request_help` blockers and Windows Sandbox ACL `SetNamedSecurityInfoW failed (Win32 5)` / `diagnose-windows-sandbox-acl.ps1`):

1. Call `ask_question` with the exact Tier-3 decision, ambiguous `WAITING_QUESTION`, or `NEEDS_ASSISTANCE` blocker (include `taskId`, `requestId`, `toolName`/`command`, reason, and the suggested choices). For Windows Sandbox ACL (`Win32 5`), escalate **once** per workspace offering: (a) allow the official ACL repair script once, (b) deny shell and proceed with native file tools while Boss runs tests, or (c) user grants inheritable Full Control via `icacls "<parent>" /grant "%USERNAME%:(OI)(CI)F"`.
2. Resume the **same** supervisor via `send_message({ Recipient: <supervisorConvId>, Message: ... })` with the user's decision. Never spawn a duplicate supervisor.

## Phase 3 — Reactive Wakeup on `[DONE]`

When the supervisor replies with `[DONE]`:

1. **Mandatory Completion Gate**: Confirm from the supervisor summary and `dsh_list_members` that **zero** dispatched workers remain in `NEEDS_ASSISTANCE`, `WAITING_APPROVAL`, `WAITING_QUESTION`, `RUNNING`, or `INTERRUPTED`. If any remain blocked or active, resolve them via `dsh_send_message` (or `ask_question`) instead of reporting completion.
2. Independently verify the reported diffs, changed files, and test outputs.
3. Integrate clean committed worktrees via `dsh_worktree({ action: "merge" | "cherry_pick" })` (**never `git push`**) and clean up merged worktrees safely (`action: "cleanup"` without `force` unless the user approves discarding unmerged work).
4. Report concise verified results to the user (include `[Open DSH Collab](sidecar://agy-dsh-collab/dsh_board/)` when useful).

## Guardrails

- **Session model pool whitelist**: dispatch only models enabled in `dsh_list_models({ conversationId })`; **NEVER** pass `allowUnlistedOverride: true`.
- **`danger-full-access` redline**: never self-escalate; only pass it when the user explicitly requested/approved it via Tier-3 `ask_question`.
- **Inspection**: `dsh_board` exposes the `Overview` (from `dsh_plan_swarm` `plan.json`), `Graph`, and `Board` tabs; the supervisor reads the board incrementally with `since`.
- **No reverse orchestration / no `git push`**: DSH workers never spawn Antigravity agents; only the Boss integrates after verification.
