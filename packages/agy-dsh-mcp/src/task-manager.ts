import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEEPSEEK_PROVIDER_ID,
  appendTimelineEvent,
  appendTimelineEvents,
  backfillEditEventStats,
  closeCollabChangeBus,
  emptyTokenUsage,
  ensureCollabDirs,
  evaluateSessionLockState,
  findSessionLogFile,
  formatModelCatalogCard,
  getRunEntry,
  getSanitizedPiAiProviderConfig,
  getTimelineEventDetail,
  healStaleRunsSync,
  listRunEntries,
  loadConfig,
  loadModelCatalog,
  loadSessionModelPolicy,
  notifyCollabChange,
  pickAdaptiveDefaultEffort,
  readBoardMessages,
  readSessionTokenUsage,
  readTimelineEvents,
  resolveModelSelection,
  saveGlobalDefaultModelPolicy,
  saveSessionModelPolicy,
  updateModelDefaults,
  upsertBoardMember,
  upsertRunEntry,
  validateSessionModelPolicyInput,
  type CollabConfig,
  type DeleteRunsRequest,
  type DeleteRunsResult,
  type ModelCapability,
  type ModelCatalogSnapshot,
  type PendingAssistance,
  type PermissionMode,
  type ReasoningEffort,
  type RunIndexEntry,
  type RunMemberSummary,
  type RunStatus,
  type SessionLockState,
  type SessionModelPolicy,
  type TimelineEvent,
  type WorkspaceMode,
} from '@agy-dsh-collab/shared';
import {
  ApprovalGateQueue,
  evaluateApprovalPolicy,
  isWindowsSandboxAclApproval,
} from './approval-gate.js';
import { BoardWatcher } from './board-watcher.js';
import { performManualCleanup } from './cleanup.js';
import { ConversationResolver } from './conversation-resolver.js';
import {
  captureWorkspaceBaseline,
  computeChangedFiles,
  eventMatchesFile,
  getFileDiff,
  normalizeRelPath,
  type FileDiffResult,
  type WorkspaceBaseline,
} from './diff-service.js';
import {
  DshSdkClient,
  ensureAgentTeamPatchFile,
  ensureAutoReviewPatchFile,
  ensureBoardMcpPatchFile,
  ensureProviderPatchFile,
  type DshApprovalOutcome,
  type DshUserQuestionAnswer,
} from './dsh-sdk-client.js';
import { EventMapper } from './event-mapper.js';
import {
  cleanupWorktree,
  createTaskWorktree,
  getWorktreeDiff,
  getWorktreeStatus,
  integrateWorktree,
} from './worktree-manager.js';

export interface DispatchInput {
  prompt: string;
  cwd: string;
  sessionId?: string;
  model?: string;
  provider?: string;
  reasoningEffort?: ReasoningEffort;
  allowUnlistedOverride?: boolean;
  permissionMode?: PermissionMode;
  confirmDangerFullAccess?: boolean;
  workspace?: WorkspaceMode;
  baseRef?: string;
  boardId?: string;
  boardChannel?: string;
  supervisor?: string;
  conversationId?: string;
  parentConversationId?: string;
  rootConversationId?: string;
  role?: string;
  name?: string;
  enableTeam?: boolean;
  wait?: boolean;
  maxWaitMs?: number;
}

export interface WaitInput {
  taskId?: string;
  taskIds?: string[];
  maxWaitMs?: number;
}

export interface SendMessageInput {
  taskId?: string;
  sessionId?: string;
  message: string;
  provider?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  wait?: boolean;
  maxWaitMs?: number;
}

export interface SetPermissionInput {
  taskId: string;
  permissionMode: PermissionMode;
  confirmDangerFullAccess?: boolean;
}

export interface ManageWorktreeInput {
  taskId: string;
  action: 'status' | 'diff' | 'merge' | 'cherry_pick' | 'cleanup';
  force?: boolean;
}

export interface ListMembersInput {
  cwd?: string;
  includeCompleted?: boolean;
}

export interface MemberRosterEntry {
  taskId: string;
  cwd: string;
  name: string;
  role?: string;
  kind: 'executor' | 'subagent';
  sessionId: string;
  parentSessionId?: string;
  provider?: string;
  model?: string;
  permissionMode?: PermissionMode;
  status: string;
  runStatus: RunStatus;
  teamEnabled: boolean;
  teamTaskCount: number;
  boardId?: string;
  activity?: string;
  durationMs: number;
}

export interface DecideApprovalInput {
  taskId: string;
  requestId: string;
  outcome: 'allowed-once' | 'rejected' | 'cancelled';
  note?: string;
  waitAfter?: boolean;
  maxWaitMs?: number;
}

export interface AnswerQuestionInput {
  taskId: string;
  requestId: string;
  answers: Array<{ id: string; selected: string[]; custom?: string }>;
  cancelled?: boolean;
  waitAfter?: boolean;
  maxWaitMs?: number;
}

export interface WaitAnyResult {
  triggered: RunIndexEntry;
  others: RunIndexEntry[];
}

interface ActiveTaskRuntime {
  taskId: string;
  entry: RunIndexEntry;
  client: DshSdkClient;
  mapper: EventMapper;
  gate: ApprovalGateQueue;
  baseline: WorkspaceBaseline;
  startedAtMs: number;
  baseDurationMs: number;
  boundaryListeners: Set<() => void>;
  toolArgsByCallId: Map<string, Record<string, unknown>>;
  persistChain: Promise<void>;
  finished: boolean;
  turnEpoch: number;
}

const TERMINAL_STATUSES = new Set<RunStatus>(['COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED']);

function boundaryStatusPriority(status: RunStatus): number {
  switch (status) {
    case 'WAITING_APPROVAL':
      return 0;
    case 'WAITING_QUESTION':
      return 1;
    case 'NEEDS_ASSISTANCE':
      return 2;
    case 'INTERRUPTED':
      return 3;
    case 'FAILED':
      return 4;
    case 'CANCELLED':
      return 5;
    case 'COMPLETED':
      return 6;
    case 'RUNNING':
    default:
      return 99;
  }
}

const WINDOWS_ACL_TEXT_RE =
  /SetNamedSecurityInfoW|windows-acl|Win32\s*5|diagnose-windows-sandbox-acl/i;

const WINDOWS_ACL_HINT_LINE =
  'HINT (Windows Sandbox ACL / Win32 5): DSH workspace-write requires NTFS WRITE_OWNER (Full Control) on cwd. Tier-3 options: (1) allow official diagnose-windows-sandbox-acl.ps1 once; (2) deny shell & use native file tools only while Boss runs tests; (3) user runs `icacls "<parent>" /grant "%USERNAME%:(OI)(CI)F"` once. Do NOT repeatedly retry pwsh or self-escalate danger-full-access.';

function deriveTitle(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? 'DSH Task';
  return firstLine.length <= 64 ? firstLine : `${firstLine.slice(0, 63)}…`;
}

function formatDurationShort(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec === 0 ? `${min}m` : `${min}m ${sec}s`;
}

function clipText(text: string, max = 280): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= max) return single;
  return `${single.slice(0, max - 1)}…`;
}

function assertPermissionAllowed(mode: PermissionMode, confirmDangerFullAccess?: boolean): void {
  if (mode === 'danger-full-access' && confirmDangerFullAccess !== true) {
    throw new Error(
      'permissionMode="danger-full-access" bypasses DSH approvals and sandboxing. It is strictly forbidden unless the user explicitly instructed or approved via Tier-3 ask_question AND confirmDangerFullAccess=true is passed.',
    );
  }
}

function resolveMcpEntryPath(): string {
  const thisFile = fileURLToPath(import.meta.url);
  if (thisFile.endsWith('mcp-server.mjs')) return thisFile;
  const distCandidate = path.resolve(path.dirname(thisFile), '..', 'dist', 'mcp-server.mjs');
  if (fs.existsSync(distCandidate)) return distCandidate;
  if (process.argv[1] && process.argv[1].endsWith('mcp-server.mjs')) return process.argv[1];
  return thisFile;
}

function buildBoardPromptHeader(opts: {
  boardId: string;
  channel: string;
  memberName: string;
  supervisor?: string;
}): string {
  const sup = opts.supervisor?.trim() || 'boss';
  return [
    `[Collaboration Board Context]`,
    `boardId="${opts.boardId}" | channel="#${opts.channel}" | yourHandle="@${opts.memberName}" | supervisor="@${sup}"`,
    `Use mcp__collab_board__board_post for concise conclusions (#seq/file paths only), mcp__collab_board__board_read for incremental updates, and mcp__collab_board__board_request_help to hand control back to @${sup} if blocked or needing Antigravity tools/guidance (never spawn Antigravity sessions). Report completion to @${sup} with kind="report". Use kind="handoff" with @name only when another worker needs to act.`,
    '',
  ].join('\n');
}

/**
 * Format a compact status card for the Antigravity orchestrator model.
 * Never embeds raw tool logs, reasoning text, or diffs.
 */
export function formatStatusCard(entry: RunIndexEntry): string {
  const lines: string[] = [];
  const roleTag = entry.role ? ` | role=${entry.role}` : '';
  const nameTag = entry.memberName ? ` | member=${entry.memberName}` : '';
  const effortTag = entry.reasoningEffort ? ` (${entry.reasoningEffort})` : '';
  const modelDisplay = entry.provider ? `${entry.provider}/${entry.model}` : entry.model;
  const permTag = ` | perm=${entry.permissionMode ?? 'workspace-write'}`;
  const teamTag = entry.teamEnabled ? ' | team=on' : '';
  const wtTag = entry.worktree ? ` | wt=${entry.worktree.branch}` : '';
  const boardTag = entry.boardId ? ` | board=${entry.boardId}#${entry.boardChannel || 'main'}` : '';
  lines.push(
    `[DSH] taskId=${entry.taskId}${nameTag}${roleTag} | status=${entry.status} | duration=${formatDurationShort(entry.durationMs)} | model=${modelDisplay}${effortTag}${permTag}${teamTag}${wtTag}${boardTag}`,
  );
  lines.push(`cwd=${entry.cwd} | sessionId=${entry.dshSessionId}`);
  const teamTasksCount = entry.teamTasks?.length ?? 0;
  lines.push(
    `stats: analyzed=${entry.stats.exploredFiles}, ran=${entry.stats.commandsRun}, edited=${entry.stats.editedFiles}, thoughts=${entry.stats.thoughts}, subagents=${entry.stats.subagents}${teamTasksCount > 0 ? `, teamTasks=${teamTasksCount}` : ''} | tokens=${entry.usage.totalTokens} (in=${entry.usage.inputTokens}, out=${entry.usage.outputTokens})`,
  );

  if (entry.changedFiles.length > 0) {
    const top = entry.changedFiles
      .slice(0, 6)
      .map((f) => `${f.path}(+${f.additions}/-${f.deletions})`)
      .join(', ');
    const more = entry.changedFiles.length > 6 ? ` +${entry.changedFiles.length - 6} more` : '';
    lines.push(`changedFiles: ${top}${more}`);
  } else {
    lines.push('changedFiles: none');
  }

  if (entry.status === 'WAITING_APPROVAL' && entry.pendingApproval) {
    const a = entry.pendingApproval;
    const queued = (entry.pendingApprovals?.length ?? 1) - 1;
    lines.push(
      `ACTION REQUIRED (approval${queued > 0 ? ` +${queued} queued` : ''}): requestId=${a.requestId} tool=${a.toolName}${a.command ? ` cmd=${clipText(a.command, 120)}` : ''}`,
    );
    if (a.reason) lines.push(`reason: ${clipText(a.reason, 180)}`);
    if (isWindowsSandboxAclApproval(a)) {
      lines.push(WINDOWS_ACL_HINT_LINE);
    }
    lines.push(
      'Next: review against SKILL policy (escalate via ask_question if risky/outside-cwd) then call dsh_decide_approval.',
    );
  } else if (entry.status === 'WAITING_QUESTION' && entry.pendingQuestion) {
    const q = entry.pendingQuestion;
    const queued = (entry.pendingQuestions?.length ?? 1) - 1;
    const preview = q.questions.map((item) => `[${item.id}] ${clipText(item.question, 100)}`).join(' | ');
    lines.push(`ACTION REQUIRED (question${queued > 0 ? ` +${queued} queued` : ''}): requestId=${q.requestId} questions=${preview}`);
    lines.push('Next: answer directly or ask user via ask_question, then call dsh_answer_question.');
  } else if (entry.status === 'NEEDS_ASSISTANCE' && entry.pendingAssistance) {
    const h = entry.pendingAssistance;
    lines.push(
      `NEEDS ASSISTANCE${h.seq ? ` (board #${h.seq})` : ''}: blocker=${clipText(h.blocker, 140)} | need=${clipText(h.need, 140)}`,
    );
    if (WINDOWS_ACL_TEXT_RE.test(`${h.blocker} ${h.need}`)) {
      lines.push(WINDOWS_ACL_HINT_LINE);
    }
    lines.push('Next: resolve or answer directly/via Antigravity tools, then call dsh_send_message to resume this worker.');
  } else if (entry.status === 'INTERRUPTED') {
    lines.push(`INTERRUPTED: ${clipText(entry.error || 'Host exited while running.', 200)}`);
    lines.push('Next: call dsh_send_message with this taskId to resume the preserved dshSessionId, or delete if unneeded.');
  } else if (entry.status === 'FAILED' && entry.error) {
    lines.push(`error: ${clipText(entry.error, 240)}`);
  } else if (entry.summary) {
    lines.push(`summary: ${clipText(entry.summary, 280)}`);
  }

  return lines.join('\n');
}

export function formatWaitAnyCard(result: WaitAnyResult): string {
  const lines = [formatStatusCard(result.triggered)];
  if (result.others.length > 0) {
    lines.push('Other tracked workers:');
    for (const o of result.others.slice(0, 8)) {
      const label = o.memberName ? `@${o.memberName}` : o.taskId;
      lines.push(`- ${label} (${o.taskId}): status=${o.status} | duration=${formatDurationShort(o.durationMs)}`);
      if (o.status === 'WAITING_APPROVAL' && o.pendingApproval) {
        const a = o.pendingApproval;
        lines.push(
          `  ACTION REQUIRED (approval): requestId=${a.requestId} tool=${a.toolName}${a.command ? ` cmd=${clipText(a.command, 100)}` : ''}`,
        );
      } else if (o.status === 'WAITING_QUESTION' && o.pendingQuestion) {
        const q = o.pendingQuestion;
        const preview = q.questions.map((item) => `[${item.id}] ${clipText(item.question, 80)}`).join(' | ');
        lines.push(`  ACTION REQUIRED (question): requestId=${q.requestId} questions=${preview}`);
      } else if (o.status === 'NEEDS_ASSISTANCE' && o.pendingAssistance) {
        const h = o.pendingAssistance;
        lines.push(
          `  ACTION REQUIRED (needs-assistance${h.seq ? ` #${h.seq}` : ''}): blocker=${clipText(h.blocker, 120)} | need=${clipText(h.need, 120)}`,
        );
      }
    }
    if (result.others.length > 8) {
      lines.push(`... +${result.others.length - 8} more`);
    }
  }
  return lines.join('\n');
}

export function formatMembersCard(members: MemberRosterEntry[]): string {
  if (members.length === 0) {
    return '[DSH Members] No collaborative DSH members recorded yet.';
  }
  const lines = [`[DSH Members] ${members.length} member(s):`];
  for (const m of members.slice(0, 30)) {
    const role = m.role ? ` (${m.role})` : '';
    const act = m.activity ? ` — ${clipText(m.activity, 72)}` : '';
    const team = m.teamEnabled ? ` [team:${m.teamTaskCount}]` : '';
    const board = m.boardId ? ` [board:${m.boardId}]` : '';
    lines.push(
      `- ${m.name}${role} [${m.kind}/${m.status}] taskId=${m.taskId} perm=${m.permissionMode ?? 'workspace-write'} model=${m.model ?? 'default'}${team}${board}${act}`,
    );
  }
  if (members.length > 30) {
    lines.push(`... +${members.length - 30} more`);
  }
  return lines.join('\n');
}

export function toStructuredTaskView(entry: RunIndexEntry): Record<string, unknown> {
  return {
    view: 'task',
    taskId: entry.taskId,
    title: entry.title,
    status: entry.status,
    cwd: entry.cwd,
    dshSessionId: entry.dshSessionId,
    provider: entry.provider,
    model: entry.model,
    ...(entry.reasoningEffort ? { reasoningEffort: entry.reasoningEffort } : {}),
    permissionMode: entry.permissionMode ?? 'workspace-write',
    ...(entry.workspaceMode ? { workspaceMode: entry.workspaceMode } : {}),
    ...(entry.worktree ? { worktree: entry.worktree } : {}),
    ...(entry.boardId ? { boardId: entry.boardId, boardChannel: entry.boardChannel || 'main' } : {}),
    ...(entry.agyConversationId ? { agyConversationId: entry.agyConversationId } : {}),
    ...(entry.parentConversationId ? { parentConversationId: entry.parentConversationId } : {}),
    durationMs: entry.durationMs,
    ...(entry.memberName ? { memberName: entry.memberName } : {}),
    ...(entry.role ? { role: entry.role } : {}),
    ...(entry.teamEnabled ? { teamEnabled: true } : {}),
    ...(entry.members?.length ? { members: entry.members.slice(0, 20) } : {}),
    ...(entry.teamTasks?.length ? { teamTasks: entry.teamTasks.slice(0, 30) } : {}),
    stats: entry.stats,
    usage: entry.usage,
    changedFilesCount: entry.changedFiles.length,
    changedFiles: entry.changedFiles.slice(0, 20),
    ...(entry.pendingApproval ? { pendingApproval: entry.pendingApproval } : {}),
    ...(entry.pendingApprovals?.length ? { pendingApprovalsCount: entry.pendingApprovals.length } : {}),
    ...(entry.pendingQuestion ? { pendingQuestion: entry.pendingQuestion } : {}),
    ...(entry.pendingQuestions?.length ? { pendingQuestionsCount: entry.pendingQuestions.length } : {}),
    ...(entry.pendingAssistance ? { pendingAssistance: entry.pendingAssistance } : {}),
    ...(entry.summary ? { summary: clipText(entry.summary, 280) } : {}),
    ...(entry.error ? { error: clipText(entry.error, 240) } : {}),
  };
}

export interface TaskManagerOptions {
  collabHome?: string;
  userDshHome?: string;
  appDataDirs?: string[];
  conversationResolver?: ConversationResolver;
  sdkCommandOverride?: string[];
  boardPollIntervalMs?: number;
}

export interface ListModelsViewResult {
  provider: string;
  source: 'dsh-provider' | 'fallback';
  baseURL: string;
  defaultContextWindow: number;
  defaultMaxTokens: number;
  recommendedEfforts: readonly ReasoningEffort[];
  rootConversationId?: string;
  policySource: string;
  lockState: SessionLockState;
  policy: SessionModelPolicy;
  defaults: ModelCatalogSnapshot['defaults'];
  totalDiscoveredCount: number;
  unselectedCount: number;
  missingKeyCount: number;
  providers: ModelCatalogSnapshot['providers'];
  models: ModelCapability[];
}

export class TaskManager {
  private active = new Map<string, ActiveTaskRuntime>();
  private readonly collabHome?: string;
  private readonly userDshHome?: string;
  private readonly conversationResolver: ConversationResolver;
  private readonly sdkCommandOverride?: string[];
  public readonly boardWatcher: BoardWatcher;

  constructor(options: TaskManagerOptions = {}) {
    this.collabHome = options.collabHome;
    this.userDshHome = options.userDshHome;
    this.conversationResolver =
      options.conversationResolver ?? new ConversationResolver({ appDataDirs: options.appDataDirs });
    this.sdkCommandOverride = options.sdkCommandOverride;

    // Auto-heal orphaned active tasks from prior terminated host processes on startup.
    try {
      healStaleRunsSync(this.collabHome, new Set());
    } catch {
      // ignore if collabHome not yet readable
    }

    this.boardWatcher = new BoardWatcher({
      collabHome: this.collabHome,
      pollIntervalMs: options.boardPollIntervalMs,
      onWakeDshMember: async (member, msg) => {
        if (!member.taskId) return;
        const prompt = `[Board #${msg.seq} #${msg.channel} from @${msg.author}]: ${msg.body}\nReply on board via board_post if coordination is needed.`;
        await this.sendMessage({
          taskId: member.taskId,
          message: prompt,
          wait: false,
        });
      },
      onHelpSignal: async (member, msg) => {
        const targetTaskId = member?.taskId || msg.taskId;
        if (!targetTaskId) return;
        await this.raiseAssistance(targetTaskId, {
          seq: msg.seq,
          blocker: msg.helpPayload?.blocker || clipText(msg.body, 220),
          tried: msg.helpPayload?.tried || 'See worker timeline',
          need: msg.helpPayload?.need || msg.body,
          target: member?.supervisor || 'boss',
        }).catch(() => undefined);
      },
    });
  }

  private getConfig(): CollabConfig {
    return loadConfig(this.collabHome);
  }

  private notifyBoundary(runtime: ActiveTaskRuntime): void {
    notifyCollabChange(this.collabHome, 'runs');
    for (const listener of runtime.boundaryListeners) {
      listener();
    }
  }

  private queuePersist(runtime: ActiveTaskRuntime, fn: () => Promise<unknown>): void {
    runtime.persistChain = runtime.persistChain
      .then(
        async () => {
          await fn();
          notifyCollabChange(this.collabHome, 'runs');
        },
        async () => {
          await fn();
          notifyCollabChange(this.collabHome, 'runs');
        },
      )
      .catch(() => undefined);
  }

  private syncGateState(runtime: ActiveTaskRuntime): void {
    const approvals = runtime.gate.listApprovals();
    const questions = runtime.gate.listQuestions();

    runtime.entry.pendingApprovals = approvals.length > 0 ? approvals : undefined;
    runtime.entry.pendingApproval = approvals[0];
    runtime.entry.pendingQuestions = questions.length > 0 ? questions : undefined;
    runtime.entry.pendingQuestion = questions[0];

    if (runtime.finished) return;

    if (approvals.length > 0) {
      runtime.entry.status = 'WAITING_APPROVAL';
      runtime.mapper.setRootStatus('waiting', `Approval required: ${approvals[0]!.toolName}`);
    } else if (questions.length > 0) {
      runtime.entry.status = 'WAITING_QUESTION';
      runtime.mapper.setRootStatus('waiting', 'Waiting for user answer');
    } else if (runtime.entry.pendingAssistance) {
      runtime.entry.status = 'NEEDS_ASSISTANCE';
      runtime.mapper.setRootStatus('waiting', `Needs assistance: ${clipText(runtime.entry.pendingAssistance.blocker, 56)}`);
    } else {
      runtime.entry.status = 'RUNNING';
      runtime.mapper.setRootStatus('running', 'Working');
    }
  }

  private buildPatchPaths(opts: {
    collabRootDir: string;
    dshHomeDir: string;
    taskId: string;
    provider: string;
    enableTeam: boolean;
    boardId?: string;
    boardChannel?: string;
    memberName: string;
    supervisor?: string;
  }): string[] | undefined {
    let providerPatch: string | undefined;
    if (opts.provider && opts.provider !== DEEPSEEK_PROVIDER_ID) {
      const providerConfig = getSanitizedPiAiProviderConfig(opts.provider, {
        collabHome: this.collabHome,
        userDshHome: this.userDshHome,
      });
      if (providerConfig) {
        providerPatch = ensureProviderPatchFile(opts.collabRootDir, opts.provider, providerConfig);
      }
    }
    if (this.sdkCommandOverride) return undefined;
    const patches = [ensureAutoReviewPatchFile(opts.dshHomeDir)];
    if (providerPatch) {
      patches.push(providerPatch);
    }
    if (opts.enableTeam) {
      patches.push(ensureAgentTeamPatchFile(opts.dshHomeDir));
    }
    if (opts.boardId) {
      const paths = ensureCollabDirs(this.collabHome);
      patches.push(
        ensureBoardMcpPatchFile(opts.dshHomeDir, {
          taskId: opts.taskId,
          mcpServerPath: resolveMcpEntryPath(),
          collabHome: paths.root,
          boardId: opts.boardId,
          author: opts.memberName,
          channel: opts.boardChannel || 'main',
          supervisor: opts.supervisor,
        }),
      );
    }
    return patches;
  }

  private attachClient(
    runtime: ActiveTaskRuntime,
    dshHomeDir: string,
    config: CollabConfig,
    patchPaths?: string[],
    apiKeyEnv?: string,
  ): DshSdkClient {
    const { taskId, entry, mapper, gate } = runtime;
    const resolvedCwd = entry.cwd;
    const dshSessionId = entry.dshSessionId;

    return new DshSdkClient({
      dshHomeDir,
      cwd: resolvedCwd,
      provider: entry.provider,
      apiKeyEnv,
      userDshHome: this.userDshHome,
      permissionMode: entry.permissionMode ?? 'workspace-write',
      reuseHomeCredentials: config.reuseHomeCredentials,
      commandOverride: this.sdkCommandOverride,
      patchPaths,
      onNotification: (method, params) => {
        if (method === 'session.event') {
          const evSessionId = typeof params.sessionId === 'string' ? params.sessionId : dshSessionId;
          const evObj = (params.event as Record<string, unknown>) ?? {};
          if (evObj.type === 'tool/call') {
            const data = (evObj.data as Record<string, unknown>) ?? {};
            const callId = typeof data.callId === 'string' ? data.callId : undefined;
            if (callId && typeof data.arguments === 'string') {
              try {
                runtime.toolArgsByCallId.set(callId, JSON.parse(data.arguments) as Record<string, unknown>);
              } catch {
                // ignore malformed json
              }
            }
          }
          const mapped = mapper.handleSessionEvent(evSessionId, evObj);
          if (mapped.length > 0) {
            this.queuePersist(runtime, async () => {
              await appendTimelineEvents(taskId, mapped, this.collabHome);
              this.syncRuntimeMetadata(runtime);
              await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
            });
          }
        } else if (method === 'subagent.started' || method === 'subagent.finished') {
          const mapped = mapper.handleSubagentNotification(method, params);
          if (mapped) {
            this.queuePersist(runtime, async () => {
              await appendTimelineEvent(taskId, mapped, this.collabHome);
              this.syncRuntimeMetadata(runtime);
              await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
            });
          }
        } else if (method === 'session.status') {
          const stSessionId = typeof params.sessionId === 'string' ? params.sessionId : dshSessionId;
          const st = params.status === 'running' ? 'running' : 'idle';
          mapper.handleSessionStatus(stSessionId, st);
          this.syncRuntimeMetadata(runtime);
        }
      },
      onApprovalRequest: async (params) => {
        const toolArgs = params.callId ? runtime.toolArgsByCallId.get(params.callId) : undefined;
        const decision = evaluateApprovalPolicy(params, resolvedCwd, config, toolArgs);
        if (decision.decision === 'allow') {
          const ev = mapper.recordCustomEvent({
            kind: 'approval',
            title: `Auto-approved ${params.toolName}`,
            subtitle: decision.matchedRule,
            toolName: params.toolName,
            callId: params.callId,
            sessionId: params.sessionId,
            approvalState: 'auto-approved',
            status: 'ok',
            hasDetail: Boolean(params.reason),
            ...(params.reason ? { detail: params.reason } : {}),
          });
          this.queuePersist(runtime, () => appendTimelineEvent(taskId, ev, this.collabHome));
          return { outcome: decision.outcome };
        }
        if (decision.decision === 'deny') {
          const ev = mapper.recordCustomEvent({
            kind: 'approval',
            title: `Auto-denied ${params.toolName}`,
            subtitle: decision.matchedRule,
            toolName: params.toolName,
            callId: params.callId,
            sessionId: params.sessionId,
            approvalState: 'auto-denied',
            status: 'error',
            hasDetail: Boolean(params.reason),
            ...(params.reason ? { detail: params.reason } : {}),
          });
          this.queuePersist(runtime, () => appendTimelineEvent(taskId, ev, this.collabHome));
          return { outcome: decision.outcome };
        }

        const command =
          toolArgs && typeof toolArgs.command === 'string'
            ? toolArgs.command
            : toolArgs && typeof toolArgs.cmd === 'string'
              ? toolArgs.cmd
              : undefined;
        const filePath =
          toolArgs && typeof toolArgs.file_path === 'string'
            ? toolArgs.file_path
            : toolArgs && typeof toolArgs.path === 'string'
              ? toolArgs.path
              : undefined;

        const { request, promise } = gate.enqueueApproval(params, { command, filePath });
        this.syncGateState(runtime);
        this.syncRuntimeMetadata(runtime);

        const ev = mapper.recordCustomEvent({
          kind: 'approval',
          title: `Waiting approval: ${params.toolName}`,
          subtitle: request.reason || command || filePath,
          toolName: params.toolName,
          callId: params.callId,
          sessionId: params.sessionId,
          approvalState: 'pending',
          status: 'running',
          hasDetail: Boolean(params.reason || command),
          ...(params.reason || command ? { detail: `${params.reason ?? ''}\n${command ?? ''}`.trim() } : {}),
        });

        await this.flushPersist(runtime, async () => {
          await appendTimelineEvent(taskId, ev, this.collabHome);
          await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
        });
        this.notifyBoundary(runtime);
        return promise;
      },
      onUserQuestion: async (params) => {
        const { request, promise } = gate.enqueueQuestion(params);
        this.syncGateState(runtime);
        this.syncRuntimeMetadata(runtime);

        const ev = mapper.recordCustomEvent({
          kind: 'question',
          title: `Waiting user question (${params.questions.length})`,
          subtitle: params.questions.map((q) => q.question).join(' | '),
          sessionId: params.sessionId,
          status: 'running',
          hasDetail: true,
          detail: JSON.stringify(params.questions, null, 2),
        });

        await this.flushPersist(runtime, async () => {
          await appendTimelineEvent(taskId, ev, this.collabHome);
          await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
        });
        this.notifyBoundary(runtime);
        return promise;
      },
      onExit: (code) => {
        if (!runtime.finished && !TERMINAL_STATUSES.has(runtime.entry.status) && runtime.entry.status !== 'NEEDS_ASSISTANCE') {
          runtime.finished = true;
          runtime.entry.status = 'FAILED';
          runtime.entry.error = `DSH process exited unexpectedly (code=${String(code)})`;
          runtime.entry.finishedAt = new Date().toISOString();
          mapper.setRootStatus('failed', runtime.entry.error);
          this.syncRuntimeMetadata(runtime);
          this.queuePersist(runtime, () => upsertRunEntry(structuredClone(runtime.entry), this.collabHome));
          this.notifyBoundary(runtime);
        }
      },
    });
  }

  async dispatch(input: DispatchInput): Promise<RunIndexEntry> {
    const permissionMode: PermissionMode = input.permissionMode ?? 'workspace-write';
    assertPermissionAllowed(permissionMode, input.confirmDangerFullAccess);

    const paths = ensureCollabDirs(this.collabHome);
    const config = this.getConfig();
    const resolvedLineage = this.conversationResolver.resolveRootConversation(input.conversationId, {
      rootConversationId: input.rootConversationId,
      parentConversationId: input.parentConversationId,
    });
    const agyConversationId = input.conversationId?.trim() || undefined;
    const parentConversationId = input.parentConversationId?.trim() || undefined;
    const rootConversationId =
      input.rootConversationId?.trim() || resolvedLineage.rootConversationId || agyConversationId;

    const catalog = await loadModelCatalog({ collabHome: this.collabHome, userDshHome: this.userDshHome });
    const loadedPolicy = loadSessionModelPolicy(rootConversationId, catalog, this.collabHome);
    const selection = resolveModelSelection(
      {
        provider: input.provider,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        allowUnlistedOverride: input.allowUnlistedOverride,
      },
      catalog,
      loadedPolicy.policy,
      { requireReadyKey: this.sdkCommandOverride ? 'third-party-only' : true },
    );
    const origCwd = path.resolve(input.cwd);
    const taskId = `task_${randomUUID().slice(0, 12)}`;
    const dshSessionId = input.sessionId?.trim() || `agy_${randomUUID().slice(0, 12)}`;
    const provider = selection.provider;
    const model = selection.model;
    const reasoningEffort = selection.reasoningEffort;
    const wireReasoningEffort = selection.wireReasoningEffort;
    const memberName = input.name?.trim() || undefined;
    const effectiveMemberName = memberName || 'dsh-lead';
    const role = input.role?.trim() || undefined;
    const enableTeam = Boolean(input.enableTeam);
    const workspaceMode: WorkspaceMode = input.workspace ?? 'inherit';
    const boardId = input.boardId?.trim() || undefined;
    const boardChannel = input.boardChannel?.trim() || (boardId ? 'main' : undefined);
    const supervisor = input.supervisor?.trim() || undefined;

    const worktree =
      workspaceMode === 'worktree'
        ? await createTaskWorktree(origCwd, taskId, {
            collabHome: paths.root,
            memberName: effectiveMemberName,
            baseRef: input.baseRef,
          })
        : undefined;

    const effectiveCwd = worktree ? worktree.worktreePath : origCwd;
    const nowIso = new Date().toISOString();
    const baseline = await captureWorkspaceBaseline(effectiveCwd);

    const patchPaths = this.buildPatchPaths({
      collabRootDir: paths.root,
      dshHomeDir: paths.dshHomeDir,
      taskId,
      provider,
      enableTeam,
      boardId,
      boardChannel,
      memberName: effectiveMemberName,
      supervisor,
    });

    const mapper = new EventMapper({
      rootSessionId: dshSessionId,
      memberName: effectiveMemberName,
      role,
      model: `${provider}/${model}`,
      permissionMode,
      teamEnabled: enableTeam,
    });

    const entry: RunIndexEntry = {
      taskId,
      title: deriveTitle(input.prompt),
      prompt: input.prompt,
      cwd: effectiveCwd,
      dshSessionId,
      childSessionIds: [],
      provider,
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      permissionMode,
      workspaceMode,
      ...(worktree ? { worktree } : {}),
      ownerPid: process.pid,
      ...(agyConversationId ? { agyConversationId } : {}),
      ...(parentConversationId ? { parentConversationId } : {}),
      ...(rootConversationId && rootConversationId !== agyConversationId ? { rootConversationId } : {}),
      ...(boardId ? { boardId, boardChannel } : {}),
      ...(supervisor ? { supervisor } : {}),
      status: 'RUNNING',
      createdAt: nowIso,
      updatedAt: nowIso,
      durationMs: 0,
      ...(memberName ? { memberName } : {}),
      ...(role ? { role } : {}),
      ...(enableTeam ? { teamEnabled: true } : {}),
      members: mapper.getMembers(),
      teamTasks: [],
      stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
      changedFiles: [],
      usage: emptyTokenUsage(),
      ...(baseline.headRef ? { baselineRef: baseline.headRef } : {}),
    };

    const gate = new ApprovalGateQueue();
    const runtime: ActiveTaskRuntime = {
      taskId,
      entry,
      client: undefined as unknown as DshSdkClient,
      mapper,
      gate,
      baseline,
      startedAtMs: Date.now(),
      baseDurationMs: 0,
      boundaryListeners: new Set(),
      toolArgsByCallId: new Map(),
      persistChain: Promise.resolve(),
      finished: false,
      turnEpoch: 0,
    };

    const client = this.attachClient(
      runtime,
      paths.dshHomeDir,
      config,
      patchPaths,
      selection.apiKeyEnv,
    );
    runtime.client = client;
    this.active.set(taskId, runtime);

    if (boardId) {
      const existingMsgs = readBoardMessages(boardId, { limit: 1 }, this.collabHome);
      const currentLastSeq = existingMsgs.length > 0 ? existingMsgs[existingMsgs.length - 1]!.seq : 0;
      upsertBoardMember(
        boardId,
        {
          name: effectiveMemberName,
          kind: 'dsh',
          role,
          channel: boardChannel || 'main',
          taskId,
          dshSessionId,
          supervisor,
          conversationId: agyConversationId,
          status: 'active',
          deliveredSeq: currentLastSeq,
        },
        this.collabHome,
      );
      this.boardWatcher.watchBoard(boardId);
    }

    await upsertRunEntry(structuredClone(entry), this.collabHome);

    const promptToSend = boardId
      ? `${buildBoardPromptHeader({
          boardId,
          channel: boardChannel || 'main',
          memberName: effectiveMemberName,
          supervisor,
        })}${input.prompt}`
      : input.prompt;

    try {
      await client.initialize({
        cwd: effectiveCwd,
        provider,
        model,
        ...(wireReasoningEffort ? { reasoningEffort: wireReasoningEffort } : {}),
        approvalRequests: true,
        capabilities: { userQuestions: true },
      });

      if (input.sessionId?.trim()) {
        try {
          await client.resume(dshSessionId);
        } catch {
          // New sessionId
        }
      }

      if (permissionMode === 'auto') {
        await client.setPermissionPreset(dshSessionId, 'auto');
      }

      if (promptToSend.trim().startsWith('/')) {
        await client.query(dshSessionId, promptToSend);
      } else {
        // DSH's Windows read-only shell may reject even its own .NET encoding preamble.
        const hint = process.platform === 'win32' && permissionMode === 'read-only'
          ? `[Windows read-only] Workspace: ${JSON.stringify(effectiveCwd)}. Prefer native read/glob/grep for Unicode paths. ` +
            'In PowerShell ConstrainedLanguage use simple cmdlets and scalar output. Avoid .NET calls, [pscustomobject] and encoding assignments. ' +
            'Verify garbled output with native tools and report unresolved errors without escalating.\n'
          : '';
        await client.prompt(dshSessionId, hint + promptToSend);
      }
    } catch (err) {
      runtime.finished = true;
      runtime.entry.status = 'FAILED';
      runtime.entry.error = err instanceof Error ? err.message : String(err);
      runtime.entry.finishedAt = new Date().toISOString();
      mapper.setRootStatus('failed', runtime.entry.error);
      this.syncRuntimeMetadata(runtime);
      await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
      await client.shutdown().catch(() => undefined);
      this.active.delete(taskId);
      return structuredClone(runtime.entry);
    }

    void this.driveWaitLoop(runtime);

    if (input.wait === false) {
      await runtime.persistChain;
      this.syncRuntimeMetadata(runtime);
      return structuredClone(runtime.entry);
    }

    const waitMs = input.maxWaitMs ?? config.maxWaitMs;
    return this.waitForBoundary(taskId, waitMs);
  }

  /**
   * Dynamically switch permission preset on an active or paused/resumable DSH task.
   */
  async setPermission(input: SetPermissionInput): Promise<RunIndexEntry> {
    assertPermissionAllowed(input.permissionMode, input.confirmDangerFullAccess);
    const activeRt = this.active.get(input.taskId);
    if (activeRt && !activeRt.finished) {
      await activeRt.client.setPermissionPreset(activeRt.entry.dshSessionId, input.permissionMode);
      activeRt.entry.permissionMode = input.permissionMode;
      activeRt.mapper.currentPermissionMode = input.permissionMode;
      const ev = activeRt.mapper.recordCustomEvent({
        kind: 'permission',
        title: `Permission switched to ${input.permissionMode}`,
        sessionId: activeRt.entry.dshSessionId,
        status: 'ok',
        hasDetail: false,
      });
      await this.flushPersist(activeRt, async () => {
        await appendTimelineEvent(activeRt.taskId, ev, this.collabHome);
        this.syncRuntimeMetadata(activeRt);
        await upsertRunEntry(structuredClone(activeRt.entry), this.collabHome);
      });
      return structuredClone(activeRt.entry);
    }

    const existing = getRunEntry(input.taskId, this.collabHome);
    if (!existing) throw new Error(`Unknown taskId: ${input.taskId}`);
    const updated: RunIndexEntry = {
      ...existing,
      permissionMode: input.permissionMode,
      updatedAt: new Date().toISOString(),
    };
    await upsertRunEntry(updated, this.collabHome);
    return updated;
  }

  /**
   * Inspect, diff, merge/cherry-pick, or safely cleanup an isolated Git worktree attached to a task.
   */
  async manageWorktree(input: ManageWorktreeInput): Promise<Record<string, unknown>> {
    const activeRt = this.active.get(input.taskId);
    const entry = activeRt ? activeRt.entry : getRunEntry(input.taskId, this.collabHome);
    if (!entry) throw new Error(`Unknown taskId: ${input.taskId}`);
    if (!entry.worktree) {
      throw new Error(`Task ${input.taskId} does not have an isolated Git worktree (workspaceMode=${entry.workspaceMode ?? 'inherit'}).`);
    }

    switch (input.action) {
      case 'status':
        return { ...(await getWorktreeStatus(entry.worktree)) };
      case 'diff':
        return { ...(await getWorktreeDiff(entry.worktree)) };
      case 'merge':
      case 'cherry_pick': {
        const res = await integrateWorktree(entry.worktree, input.action);
        entry.worktree = { ...entry.worktree, status: 'merged' };
        entry.updatedAt = new Date().toISOString();
        await upsertRunEntry(structuredClone(entry), this.collabHome);
        return { ...res, worktree: entry.worktree };
      }
      case 'cleanup': {
        const res = await cleanupWorktree(entry.worktree, { force: input.force });
        entry.worktree = { ...entry.worktree, status: 'cleaned' };
        entry.updatedAt = new Date().toISOString();
        await upsertRunEntry(structuredClone(entry), this.collabHome);
        return { ...res, worktree: entry.worktree };
      }
    }
  }

  async raiseAssistance(
    taskId: string,
    assistance: Omit<PendingAssistance, 'requestId' | 'createdAt'>,
  ): Promise<RunIndexEntry> {
    const req: PendingAssistance = {
      requestId: `help_${randomUUID().slice(0, 12)}`,
      ...assistance,
      createdAt: new Date().toISOString(),
    };

    const runtime = this.active.get(taskId);
    if (runtime) {
      if (
        assistance.seq !== undefined &&
        runtime.entry.lastResolvedHelpSeq !== undefined &&
        assistance.seq <= runtime.entry.lastResolvedHelpSeq
      ) {
        return structuredClone(runtime.entry);
      }
      if (
        runtime.entry.pendingAssistance &&
        assistance.seq !== undefined &&
        runtime.entry.pendingAssistance.seq === assistance.seq
      ) {
        return structuredClone(runtime.entry);
      }
      runtime.entry.pendingAssistance = req;
      runtime.entry.status = 'NEEDS_ASSISTANCE';
      runtime.mapper.setRootStatus('waiting', `Needs assistance: ${clipText(req.blocker, 56)}`);
      this.syncRuntimeMetadata(runtime);
      const ev = runtime.mapper.recordCustomEvent({
        kind: 'help',
        title: `Needs assistance: ${clipText(req.blocker, 72)}`,
        subtitle: clipText(req.need, 96),
        sessionId: runtime.entry.dshSessionId,
        status: 'running',
        hasDetail: true,
        detail: `Blocker: ${req.blocker}\nTried: ${req.tried}\nNeed: ${req.need}`,
      });
      await this.flushPersist(runtime, async () => {
        await appendTimelineEvent(taskId, ev, this.collabHome);
        await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
      });
      if (runtime.entry.boardId) {
        upsertBoardMember(
          runtime.entry.boardId,
          {
            name: runtime.entry.memberName || 'dsh-lead',
            kind: 'dsh',
            role: runtime.entry.role,
            channel: runtime.entry.boardChannel || 'main',
            taskId,
            dshSessionId: runtime.entry.dshSessionId,
            supervisor: runtime.entry.supervisor,
            status: 'needs_assistance',
          },
          this.collabHome,
        );
      }
      this.notifyBoundary(runtime);
      return structuredClone(runtime.entry);
    }

    const stored = getRunEntry(taskId, this.collabHome);
    if (!stored) throw new Error(`Unknown taskId: ${taskId}`);
    if (stored.status === 'CANCELLED') return stored;
    if (
      assistance.seq !== undefined &&
      stored.lastResolvedHelpSeq !== undefined &&
      assistance.seq <= stored.lastResolvedHelpSeq
    ) {
      return stored;
    }
    if (
      stored.pendingAssistance &&
      assistance.seq !== undefined &&
      stored.pendingAssistance.seq === assistance.seq
    ) {
      return stored;
    }
    stored.pendingAssistance = req;
    stored.status = 'NEEDS_ASSISTANCE';
    stored.updatedAt = new Date().toISOString();
    await upsertRunEntry(stored, this.collabHome);
    if (stored.boardId) {
      upsertBoardMember(
        stored.boardId,
        {
          name: stored.memberName || 'dsh-lead',
          kind: 'dsh',
          role: stored.role,
          channel: stored.boardChannel || 'main',
          taskId,
          dshSessionId: stored.dshSessionId,
          supervisor: stored.supervisor,
          status: 'needs_assistance',
        },
        this.collabHome,
      );
    }
    notifyCollabChange(this.collabHome, 'runs');
    return stored;
  }

  /**
   * Notify `BoardWatcher` immediately after an Antigravity agent posts on a board.
   */
  async notifyBoardUpdated(boardId: string): Promise<void> {
    await this.boardWatcher.scanBoard(boardId);
  }

  /**
   * Steer or continue an active, interrupted, assistance-paused, or completed DSH member session
   * without spawning a duplicate worker.
   */
  async sendMessage(input: SendMessageInput): Promise<RunIndexEntry> {
    let targetTaskId = input.taskId?.trim();
    if (!targetTaskId && input.sessionId?.trim()) {
      const targetSession = input.sessionId.trim();
      for (const rt of this.active.values()) {
        if (rt.entry.dshSessionId === targetSession) {
          targetTaskId = rt.taskId;
          break;
        }
      }
      if (!targetTaskId) {
        const match = listRunEntries({ limit: 200 }, this.collabHome).find(
          (r) => r.dshSessionId === targetSession,
        );
        targetTaskId = match?.taskId;
      }
    }
    if (!targetTaskId) {
      throw new Error('Specify a valid taskId or sessionId to message a DSH member.');
    }

    let fallthroughResolvedHelpSeq: number | undefined;
    const activeRt = this.active.get(targetTaskId);
    if (activeRt && !activeRt.finished) {
      if (
        (input.model && input.model !== activeRt.entry.model) ||
        (input.reasoningEffort && input.reasoningEffort !== activeRt.entry.reasoningEffort)
      ) {
        throw new Error(
          'Cannot switch model or reasoningEffort while a DSH session is actively running. Wait for completion/idle first, or dispatch a new task.',
        );
      }
      const resolvedSeq =
        activeRt.entry.pendingAssistance?.seq ?? activeRt.mapper.detectedHelpRequest?.seq;
      if (resolvedSeq !== undefined) {
        fallthroughResolvedHelpSeq = Math.max(
          activeRt.entry.lastResolvedHelpSeq ?? 0,
          resolvedSeq,
        );
        activeRt.entry.lastResolvedHelpSeq = fallthroughResolvedHelpSeq;
      }
      activeRt.entry.pendingAssistance = undefined;
      activeRt.mapper.clearDetectedHelpRequest();
      activeRt.turnEpoch += 1;
      if (activeRt.entry.status === 'NEEDS_ASSISTANCE') {
        activeRt.entry.status = 'RUNNING';
      }
      if (activeRt.entry.boardId) {
        upsertBoardMember(
          activeRt.entry.boardId,
          {
            name: activeRt.entry.memberName || 'dsh-lead',
            kind: 'dsh',
            role: activeRt.entry.role,
            channel: activeRt.entry.boardChannel || 'main',
            taskId: activeRt.taskId,
            dshSessionId: activeRt.entry.dshSessionId,
            supervisor: activeRt.entry.supervisor,
            status: 'active',
          },
          this.collabHome,
        );
      }

      const ev = activeRt.mapper.recordCustomEvent({
        kind: 'status',
        title: `Orchestrator message: ${clipText(input.message, 72)}`,
        sessionId: activeRt.entry.dshSessionId,
        status: 'ok',
        hasDetail: input.message.length > 72,
        ...(input.message.length > 72 ? { detail: input.message } : {}),
      });
      const promptEv = activeRt.mapper.recordCustomEvent({
        kind: 'prompt',
        title: 'Message from Parent Agent',
        sessionId: activeRt.entry.dshSessionId,
        status: 'ok',
        hasDetail: true,
        detail: input.message,
      });
      await this.flushPersist(activeRt, async () => {
        await appendTimelineEvent(activeRt.taskId, ev, this.collabHome);
        await appendTimelineEvent(activeRt.taskId, promptEv, this.collabHome);
        this.syncRuntimeMetadata(activeRt);
        await upsertRunEntry(structuredClone(activeRt.entry), this.collabHome);
      });

      let sentLive = false;
      try {
        if (input.message.trim().startsWith('/')) {
          await activeRt.client.query(activeRt.entry.dshSessionId, input.message);
        } else {
          await activeRt.client.prompt(activeRt.entry.dshSessionId, input.message);
        }
        sentLive = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/transport is closed|closed|exited/i.test(msg)) {
          this.active.delete(targetTaskId);
        } else {
          throw err;
        }
      }

      if (sentLive) {
        if (input.wait === false) {
          return structuredClone(activeRt.entry);
        }
        return this.waitForBoundary(activeRt.taskId, input.maxWaitMs);
      }
    }

    const existing = getRunEntry(targetTaskId, this.collabHome);
    if (!existing) {
      throw new Error(`Unknown taskId: ${targetTaskId}`);
    }

    const paths = ensureCollabDirs(this.collabHome);
    const config = this.getConfig();
    const catalog = await loadModelCatalog({ collabHome: this.collabHome, userDshHome: this.userDshHome });
    let targetProvider = existing.provider;
    let targetModel = existing.model;
    let targetEffort: ReasoningEffort | undefined = existing.reasoningEffort;
    let wireEffort: ReasoningEffort | undefined = existing.reasoningEffort;
    let targetApiKeyEnv: string | undefined;
    let modelChangedNote = '';

    if (input.provider || input.model || input.reasoningEffort) {
      const selection = resolveModelSelection(
        {
          provider: input.provider ?? existing.provider,
          model: input.model ?? existing.model,
          reasoningEffort: input.reasoningEffort ?? existing.reasoningEffort,
          allowUnlistedOverride: true,
        },
        catalog,
        undefined,
        { requireReadyKey: this.sdkCommandOverride ? 'third-party-only' : true },
      );
      targetProvider = selection.provider;
      targetModel = selection.model;
      targetEffort = selection.reasoningEffort;
      wireEffort = selection.wireReasoningEffort;
      targetApiKeyEnv = selection.apiKeyEnv;
      if (
        targetProvider !== existing.provider ||
        targetModel !== existing.model ||
        targetEffort !== existing.reasoningEffort
      ) {
        modelChangedNote = ` [${targetProvider}/${targetModel}${targetEffort ? ` (${targetEffort})` : ''}]`;
      }
    } else {
      const cap = catalog.models.find((m) => m.provider === targetProvider && m.id === targetModel);
      targetApiKeyEnv = cap?.apiKeyEnv;
      if (cap && !cap.supportsReasoning) {
        wireEffort = undefined;
      }
    }

    const priorEvents = readTimelineEvents(existing.taskId, { afterSeq: -1 }, this.collabHome);
    const maxSeq = priorEvents.reduce((m, e) => Math.max(m, e.seq), -1);
    const baseline = await captureWorkspaceBaseline(existing.cwd);
    const effectiveMemberName = existing.memberName || 'dsh-lead';
    const patchPaths = this.buildPatchPaths({
      collabRootDir: paths.root,
      dshHomeDir: paths.dshHomeDir,
      taskId: existing.taskId,
      provider: targetProvider,
      enableTeam: Boolean(existing.teamEnabled),
      boardId: existing.boardId,
      boardChannel: existing.boardChannel,
      memberName: effectiveMemberName,
      supervisor: existing.supervisor,
    });

    const mapper = new EventMapper({
      initialSeq: maxSeq + 1,
      rootSessionId: existing.dshSessionId,
      memberName: effectiveMemberName,
      role: existing.role,
      model: `${targetProvider}/${targetModel}`,
      permissionMode: existing.permissionMode ?? 'workspace-write',
      teamEnabled: existing.teamEnabled,
      initialStats: existing.stats,
      initialUsage: existing.usage,
      initialMembers: existing.members,
      initialTeamTasks: existing.teamTasks,
    });
    mapper.setRootStatus('running', `Continuing: ${clipText(input.message, 56)}`);

    const prevSeq = existing.pendingAssistance?.seq;
    const lastResolvedHelpSeq =
      Math.max(existing.lastResolvedHelpSeq ?? 0, prevSeq ?? 0, fallthroughResolvedHelpSeq ?? 0) ||
      undefined;

    const resumedEntry: RunIndexEntry = {
      ...structuredClone(existing),
      provider: targetProvider,
      model: targetModel,
      ...(targetEffort ? { reasoningEffort: targetEffort } : {}),
      ownerPid: process.pid,
      status: 'RUNNING',
      updatedAt: new Date().toISOString(),
      finishedAt: undefined,
      error: undefined,
      pendingApproval: undefined,
      pendingApprovals: undefined,
      pendingQuestion: undefined,
      pendingQuestions: undefined,
      pendingAssistance: undefined,
      ...(lastResolvedHelpSeq !== undefined ? { lastResolvedHelpSeq } : {}),
      members: mapper.getMembers(),
    };

    const runtime: ActiveTaskRuntime = {
      taskId: existing.taskId,
      entry: resumedEntry,
      client: undefined as unknown as DshSdkClient,
      mapper,
      gate: new ApprovalGateQueue(),
      baseline,
      startedAtMs: Date.now(),
      baseDurationMs: existing.durationMs || 0,
      boundaryListeners: new Set(),
      toolArgsByCallId: new Map(),
      persistChain: Promise.resolve(),
      finished: false,
      turnEpoch: 0,
    };

    const client = this.attachClient(
      runtime,
      paths.dshHomeDir,
      config,
      patchPaths,
      targetApiKeyEnv,
    );
    runtime.client = client;
    this.active.set(existing.taskId, runtime);

    if (existing.boardId) {
      upsertBoardMember(
        existing.boardId,
        {
          name: effectiveMemberName,
          kind: 'dsh',
          role: existing.role,
          channel: existing.boardChannel || 'main',
          taskId: existing.taskId,
          dshSessionId: existing.dshSessionId,
          supervisor: existing.supervisor,
          status: 'active',
        },
        this.collabHome,
      );
      this.boardWatcher.watchBoard(existing.boardId);
    }

    const followEv = mapper.recordCustomEvent({
      kind: 'status',
      title: `Resumed member${modelChangedNote} with message: ${clipText(input.message, 72)}`,
      sessionId: existing.dshSessionId,
      status: 'ok',
      hasDetail: input.message.length > 72,
      ...(input.message.length > 72 ? { detail: input.message } : {}),
    });
    const promptEv = mapper.recordCustomEvent({
      kind: 'prompt',
      title: 'Message from Parent Agent',
      sessionId: existing.dshSessionId,
      status: 'ok',
      hasDetail: true,
      detail: input.message,
    });
    await appendTimelineEvent(existing.taskId, followEv, this.collabHome);
    await appendTimelineEvent(existing.taskId, promptEv, this.collabHome);
    await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);

    try {
      await client.initialize({
        cwd: existing.cwd,
        provider: targetProvider,
        model: targetModel,
        ...(wireEffort ? { reasoningEffort: wireEffort } : {}),
        approvalRequests: true,
        capabilities: { userQuestions: true },
      });
      await client.resume(existing.dshSessionId).catch(() => undefined);
      if (existing.permissionMode === 'auto') {
        await client.setPermissionPreset(existing.dshSessionId, 'auto');
      }
      if (input.message.trim().startsWith('/')) {
        await client.query(existing.dshSessionId, input.message);
      } else {
        await client.prompt(existing.dshSessionId, input.message);
      }
    } catch (err) {
      runtime.finished = true;
      runtime.entry.status = 'FAILED';
      runtime.entry.error = err instanceof Error ? err.message : String(err);
      runtime.entry.finishedAt = new Date().toISOString();
      mapper.setRootStatus('failed', runtime.entry.error);
      this.syncRuntimeMetadata(runtime);
      await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
      await client.shutdown().catch(() => undefined);
      this.active.delete(existing.taskId);
      return structuredClone(runtime.entry);
    }

    void this.driveWaitLoop(runtime);

    if (input.wait === false) {
      await runtime.persistChain;
      this.syncRuntimeMetadata(runtime);
      return structuredClone(runtime.entry);
    }

    return this.waitForBoundary(existing.taskId, input.maxWaitMs ?? config.maxWaitMs);
  }

  private async driveWaitLoop(runtime: ActiveTaskRuntime): Promise<void> {
    try {
      while (true) {
        const epochBefore = runtime.turnEpoch;
        await runtime.client.wait(runtime.entry.dshSessionId);
        await runtime.persistChain;
        if (runtime.finished || runtime.entry.status === 'CANCELLED') {
          break;
        }
        if (runtime.turnEpoch !== epochBefore) {
          continue;
        }

        if (runtime.entry.boardId) {
          await this.boardWatcher.scanBoard(runtime.entry.boardId).catch(() => undefined);
          await runtime.persistChain;
          if (runtime.finished || (runtime.entry.status as RunStatus) === 'CANCELLED') {
            break;
          }
          if (runtime.turnEpoch !== epochBefore) {
            continue;
          }
        }

        if (!runtime.entry.pendingAssistance && runtime.mapper.detectedHelpRequest) {
          const detected = runtime.mapper.detectedHelpRequest;
          await this.raiseAssistance(runtime.taskId, {
            blocker: detected.blocker,
            tried: detected.tried,
            need: detected.need,
            target: detected.target || runtime.entry.supervisor || 'boss',
            ...(detected.seq !== undefined ? { seq: detected.seq } : {}),
          });
        }

        if (runtime.entry.pendingAssistance) {
          runtime.finished = true;
          runtime.entry.status = 'NEEDS_ASSISTANCE';
          runtime.entry.summary = runtime.mapper.lastAssistantText || runtime.entry.pendingAssistance.blocker;
          runtime.mapper.setRootStatus('waiting', `Needs assistance: ${clipText(runtime.entry.pendingAssistance.blocker, 56)}`);
          await this.refreshFinalArtifacts(runtime);
          if (runtime.entry.boardId) {
            upsertBoardMember(
              runtime.entry.boardId,
              {
                name: runtime.entry.memberName || 'dsh-lead',
                kind: 'dsh',
                role: runtime.entry.role,
                channel: runtime.entry.boardChannel || 'main',
                taskId: runtime.taskId,
                dshSessionId: runtime.entry.dshSessionId,
                supervisor: runtime.entry.supervisor,
                status: 'needs_assistance',
              },
              this.collabHome,
            );
          }
          await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
          this.notifyBoundary(runtime);
          return;
        }

        if (runtime.entry.boardId && !runtime.mapper.lastError) {
          const delivered = await this.boardWatcher.deliverAtIdle(
            runtime.entry.boardId, runtime.entry.memberName || 'dsh-lead', runtime.taskId,
          );
          if (delivered || runtime.turnEpoch !== epochBefore) continue;
        }
        runtime.finished = true;
        runtime.entry.status = runtime.mapper.lastError ? 'FAILED' : 'COMPLETED';
        if (runtime.mapper.lastError) runtime.entry.error = runtime.mapper.lastError;
        runtime.entry.summary =
          runtime.mapper.lastAssistantText ||
          (runtime.entry.status === 'COMPLETED' ? 'Task completed.' : undefined);
        runtime.entry.finishedAt = new Date().toISOString();
        runtime.entry.pendingApproval = undefined;
        runtime.entry.pendingApprovals = undefined;
        runtime.entry.pendingQuestion = undefined;
        runtime.entry.pendingQuestions = undefined;
        runtime.mapper.setRootStatus(
          runtime.entry.status === 'COMPLETED' ? 'completed' : 'failed',
          runtime.entry.error || (runtime.entry.summary ? clipText(runtime.entry.summary, 72) : undefined),
        );
        await this.refreshFinalArtifacts(runtime);
        if (runtime.entry.boardId) {
          upsertBoardMember(
            runtime.entry.boardId,
            {
              name: runtime.entry.memberName || 'dsh-lead',
              kind: 'dsh',
              role: runtime.entry.role,
              channel: runtime.entry.boardChannel || 'main',
              taskId: runtime.taskId,
              dshSessionId: runtime.entry.dshSessionId,
              supervisor: runtime.entry.supervisor,
              status: runtime.entry.status === 'COMPLETED' ? 'completed' : 'interrupted',
            },
            this.collabHome,
          );
        }
        await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
        this.notifyBoundary(runtime);
        break;
      }
    } catch (err) {
      await runtime.persistChain;
      if (!runtime.finished && runtime.entry.status !== 'CANCELLED') {
        runtime.finished = true;
        runtime.entry.status = 'FAILED';
        runtime.entry.error = err instanceof Error ? err.message : String(err);
        runtime.entry.finishedAt = new Date().toISOString();
        runtime.entry.pendingApproval = undefined;
        runtime.entry.pendingApprovals = undefined;
        runtime.entry.pendingQuestion = undefined;
        runtime.entry.pendingQuestions = undefined;
        runtime.mapper.setRootStatus('failed', runtime.entry.error);
        await this.refreshFinalArtifacts(runtime);
        await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
        this.notifyBoundary(runtime);
      }
    } finally {
      await runtime.client.shutdown().catch(() => undefined);
      if (this.active.get(runtime.taskId) === runtime) this.active.delete(runtime.taskId);
    }
  }

  private async flushPersist(runtime: ActiveTaskRuntime, fn: () => Promise<void>): Promise<void> {
    this.queuePersist(runtime, fn);
    await runtime.persistChain;
  }

  private syncRuntimeMetadata(runtime: ActiveTaskRuntime): void {
    runtime.entry.updatedAt = new Date().toISOString();
    runtime.entry.durationMs = runtime.baseDurationMs + Math.max(0, Date.now() - runtime.startedAtMs);
    runtime.entry.stats = { ...runtime.mapper.stats };
    runtime.entry.usage = { ...runtime.mapper.usage };
    runtime.entry.childSessionIds = runtime.mapper.getChildSessionIds();
    runtime.entry.teamEnabled = runtime.entry.teamEnabled || runtime.mapper.isTeamEnabled() || undefined;
    if (runtime.mapper.currentPermissionMode) {
      runtime.entry.permissionMode = runtime.mapper.currentPermissionMode;
    }
    runtime.entry.members = runtime.mapper.getMembers();
    const tasks = runtime.mapper.getTeamTasks();
    if (tasks.length > 0 || (runtime.entry.teamTasks?.length ?? 0) > 0) {
      runtime.entry.teamTasks = tasks;
    }
    if (runtime.mapper.lastAssistantText) {
      runtime.entry.summary = runtime.mapper.lastAssistantText;
    }
  }

  private async refreshFinalArtifacts(runtime: ActiveTaskRuntime): Promise<void> {
    this.syncRuntimeMetadata(runtime);
    try {
      runtime.entry.changedFiles = await computeChangedFiles(
        runtime.entry.cwd,
        runtime.baseline,
        runtime.mapper.getEditedFilePaths(),
        runtime.mapper.getEditedFileSummaries(),
      );
    } catch {
      // Keep prior changedFiles
    }
    try {
      const paths = ensureCollabDirs(this.collabHome);
      const logFile = findSessionLogFile(paths.dshSessionsDir, runtime.entry.dshSessionId);
      if (logFile) {
        const report = readSessionTokenUsage(logFile);
        if (report.usage.totalTokens > runtime.entry.usage.totalTokens) {
          runtime.entry.usage = report.usage;
        }
      }
    } catch {
      // ignore zstd enrichment failures
    }
  }

  async waitForBoundary(taskId: string, maxWaitMs?: number): Promise<RunIndexEntry> {
    const runtime = this.active.get(taskId);
    if (!runtime) {
      healStaleRunsSync(this.collabHome, new Set(this.active.keys()));
      const stored = getRunEntry(taskId, this.collabHome);
      if (!stored) throw new Error(`Unknown taskId: ${taskId}`);
      return stored;
    }

    if (runtime.entry.status !== 'RUNNING' || runtime.finished) {
      await runtime.persistChain;
      return structuredClone(runtime.entry);
    }

    const timeoutMs = maxWaitMs ?? this.getConfig().maxWaitMs;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        runtime.boundaryListeners.delete(onBoundary);
        resolve();
      };
      const onBoundary = () => {
        if (runtime.entry.status !== 'RUNNING' || runtime.finished) {
          done();
        }
      };
      const timer = setTimeout(done, Math.max(50, timeoutMs));
      runtime.boundaryListeners.add(onBoundary);
      onBoundary();
    });

    await runtime.persistChain;
    this.syncRuntimeMetadata(runtime);
    return structuredClone(runtime.entry);
  }

  /**
   * Wait across multiple parallel tasks and return immediately when ANY worker reaches a boundary.
   */
  async waitForAnyBoundary(taskIds: string[], maxWaitMs?: number): Promise<WaitAnyResult> {
    const uniqueIds = [...new Set(taskIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueIds.length === 0) {
      throw new Error('Specify at least one taskId in taskIds.');
    }

    healStaleRunsSync(this.collabHome, new Set(this.active.keys()));

    const readCurrent = (id: string): RunIndexEntry => {
      const rt = this.active.get(id);
      if (rt) {
        this.syncRuntimeMetadata(rt);
        return structuredClone(rt.entry);
      }
      const stored = getRunEntry(id, this.collabHome);
      if (!stored) throw new Error(`Unknown taskId: ${id}`);
      return stored;
    };

    const initialEntries = uniqueIds.map(readCurrent);
    const stoppedEntries = initialEntries
      .filter((e) => e.status !== 'RUNNING')
      .sort((a, b) => boundaryStatusPriority(a.status) - boundaryStatusPriority(b.status));
    const alreadyStopped = stoppedEntries[0];
    if (alreadyStopped) {
      return {
        triggered: alreadyStopped,
        others: initialEntries.filter((e) => e.taskId !== alreadyStopped.taskId),
      };
    }

    const timeoutMs = maxWaitMs ?? this.getConfig().maxWaitMs;
    let triggeredId = uniqueIds[0]!;

    await new Promise<void>((resolve) => {
      let settled = false;
      const cleanups: Array<() => void> = [];

      const done = (hitId: string) => {
        if (settled) return;
        settled = true;
        triggeredId = hitId;
        clearTimeout(timer);
        for (const fn of cleanups) fn();
        resolve();
      };

      const timer = setTimeout(() => {
        done(uniqueIds[0]!);
      }, Math.max(50, timeoutMs));

      for (const id of uniqueIds) {
        const rt = this.active.get(id);
        if (!rt) {
          done(id);
          return;
        }
        const listener = () => {
          if (rt.entry.status !== 'RUNNING' || rt.finished) {
            done(id);
          }
        };
        rt.boundaryListeners.add(listener);
        cleanups.push(() => rt.boundaryListeners.delete(listener));
        if (rt.entry.status !== 'RUNNING' || rt.finished) {
          done(id);
          return;
        }
      }
    });

    await Promise.all(
      uniqueIds.map((id) => this.active.get(id)?.persistChain.catch(() => undefined) ?? Promise.resolve()),
    );
    const finalEntries = uniqueIds.map(readCurrent);
    let triggered = finalEntries.find((e) => e.taskId === triggeredId) ?? finalEntries[0]!;
    const highestActionable = finalEntries
      .filter((e) => boundaryStatusPriority(e.status) < 3)
      .sort((a, b) => boundaryStatusPriority(a.status) - boundaryStatusPriority(b.status))[0];
    if (
      highestActionable &&
      boundaryStatusPriority(highestActionable.status) < boundaryStatusPriority(triggered.status)
    ) {
      triggered = highestActionable;
    }
    return {
      triggered,
      others: finalEntries.filter((e) => e.taskId !== triggered.taskId),
    };
  }

  async decideApproval(input: DecideApprovalInput): Promise<RunIndexEntry> {
    const runtime = this.active.get(input.taskId);
    if (!runtime) {
      throw new Error(`Task ${input.taskId} is not active or has already finished`);
    }

    const resolvedReq = runtime.gate.decideApproval(
      input.requestId,
      input.outcome as DshApprovalOutcome['outcome'],
    );
    if (!resolvedReq) {
      throw new Error(`No pending approval request with requestId=${input.requestId} on task ${input.taskId}`);
    }

    this.syncGateState(runtime);
    this.syncRuntimeMetadata(runtime);

    const decisionEv = runtime.mapper.recordCustomEvent({
      kind: 'approval',
      title: `Approval ${input.outcome}: ${resolvedReq.toolName}`,
      subtitle: input.note,
      toolName: resolvedReq.toolName,
      callId: resolvedReq.callId,
      sessionId: resolvedReq.sessionId,
      approvalState:
        input.outcome === 'allowed-once' ? 'approved' : input.outcome === 'rejected' ? 'rejected' : 'cancelled',
      status: input.outcome === 'allowed-once' ? 'ok' : 'error',
      hasDetail: Boolean(input.note),
      ...(input.note ? { detail: input.note } : {}),
    });

    await this.flushPersist(runtime, async () => {
      await appendTimelineEvent(input.taskId, decisionEv, this.collabHome);
      await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
    });

    // If another concurrent approval or question is already waiting in queue, return it immediately!
    if (runtime.entry.status !== 'RUNNING') {
      return structuredClone(runtime.entry);
    }

    if (input.waitAfter !== false) {
      return this.waitForBoundary(input.taskId, input.maxWaitMs);
    }
    return structuredClone(runtime.entry);
  }

  async answerQuestion(input: AnswerQuestionInput): Promise<RunIndexEntry> {
    const runtime = this.active.get(input.taskId);
    if (!runtime) {
      throw new Error(`Task ${input.taskId} is not active or has already finished`);
    }

    const payload: DshUserQuestionAnswer = input.cancelled
      ? { cancelled: true }
      : { answers: input.answers };

    const resolvedQ = runtime.gate.answerQuestion(input.requestId, payload);
    if (!resolvedQ) {
      throw new Error(`No pending question with requestId=${input.requestId} on task ${input.taskId}`);
    }

    this.syncGateState(runtime);
    this.syncRuntimeMetadata(runtime);

    const qEv = runtime.mapper.recordCustomEvent({
      kind: 'question',
      title: input.cancelled ? 'Question dismissed by user' : `Answered ${input.answers.length} question(s)`,
      sessionId: resolvedQ.sessionId,
      status: input.cancelled ? 'error' : 'ok',
      hasDetail: true,
      detail: JSON.stringify(payload, null, 2),
    });

    await this.flushPersist(runtime, async () => {
      await appendTimelineEvent(input.taskId, qEv, this.collabHome);
      await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
    });

    if (runtime.entry.status !== 'RUNNING') {
      return structuredClone(runtime.entry);
    }

    if (input.waitAfter !== false) {
      return this.waitForBoundary(input.taskId, input.maxWaitMs);
    }
    return structuredClone(runtime.entry);
  }

  async cancel(taskId: string): Promise<RunIndexEntry> {
    const runtime = this.active.get(taskId);
    if (!runtime) {
      const stored = getRunEntry(taskId, this.collabHome);
      if (!stored) throw new Error(`Unknown taskId: ${taskId}`);
      return stored;
    }

    runtime.finished = true;
    runtime.entry.status = 'CANCELLED';
    runtime.entry.finishedAt = new Date().toISOString();
    runtime.entry.pendingApproval = undefined;
    runtime.entry.pendingApprovals = undefined;
    runtime.entry.pendingQuestion = undefined;
    runtime.entry.pendingQuestions = undefined;
    runtime.entry.pendingAssistance = undefined;
    runtime.gate.cancelAll();
    runtime.mapper.setRootStatus('failed', 'Cancelled');
    this.syncRuntimeMetadata(runtime);

    const cancelEv = runtime.mapper.recordCustomEvent({
      kind: 'status',
      title: 'Task cancelled',
      status: 'error',
      hasDetail: false,
    });
    await this.flushPersist(runtime, async () => {
      await appendTimelineEvent(taskId, cancelEv, this.collabHome);
      await upsertRunEntry(structuredClone(runtime.entry), this.collabHome);
    });
    this.notifyBoundary(runtime);

    await runtime.client.shutdown().catch(() => undefined);
    this.active.delete(taskId);
    return structuredClone(runtime.entry);
  }

  listRuns(filter: { cwd?: string; limit?: number } = {}): RunIndexEntry[] {
    healStaleRunsSync(this.collabHome, new Set(this.active.keys()));
    const stored = listRunEntries({ cwd: filter.cwd, limit: filter.limit }, this.collabHome);
    return stored.map((item) => {
      const live = this.active.get(item.taskId);
      if (!live) return item;
      this.syncRuntimeMetadata(live);
      return structuredClone(live.entry);
    });
  }

  async getModelCatalog(refresh?: boolean): Promise<ModelCatalogSnapshot> {
    return loadModelCatalog({ collabHome: this.collabHome, userDshHome: this.userDshHome, refresh });
  }

  async listModelsView(opts: {
    conversationId?: string;
    rootConversationId?: string;
    includeAll?: boolean;
    refresh?: boolean;
  } = {}): Promise<ListModelsViewResult> {
    const resolved = this.conversationResolver.resolveRootConversation(opts.conversationId, {
      rootConversationId: opts.rootConversationId,
    });
    const rootConvId = opts.rootConversationId?.trim() || resolved.rootConversationId;
    const allRuns = this.listRuns({ limit: 200 });
    const lockState = evaluateSessionLockState(resolved.lineageIds, allRuns);
    const catalog = await loadModelCatalog({
      collabHome: this.collabHome,
      userDshHome: this.userDshHome,
      refresh: opts.refresh,
    });
    const { policy, source: policySource } = loadSessionModelPolicy(rootConvId, catalog, this.collabHome);
    const enabledKeys = new Set(policy.models.map((m) => m.modelKey));
    const missingKeyCount = catalog.models.filter((m) => m.keyStatus === 'missing').length;
    const totalDiscoveredCount = catalog.models.length;

    const defaultEntry = policy.models.find((m) => m.modelKey === policy.defaultModelKey) ?? policy.models[0];
    const defaultCap = catalog.models.find((m) => m.modelKey === (defaultEntry?.modelKey ?? catalog.defaults.modelKey));
    const defEffort = defaultCap ? pickAdaptiveDefaultEffort(defaultCap, defaultEntry?.reasoningEffort) : catalog.defaults.reasoningEffort;

    const defaults = defaultCap
      ? {
          provider: defaultCap.provider,
          model: defaultCap.id,
          modelKey: defaultCap.modelKey,
          ...(defEffort ? { reasoningEffort: defEffort } : {}),
        }
      : catalog.defaults;

    const filteredModels = opts.includeAll
      ? catalog.models
      : catalog.models.filter((m) => enabledKeys.has(m.modelKey) && m.keyStatus === 'ready');

    const unselectedCount = Math.max(0, totalDiscoveredCount - filteredModels.length);

    return {
      provider: defaults.provider,
      source: catalog.source,
      baseURL: defaultCap?.baseURL || catalog.baseURL,
      defaultContextWindow: catalog.defaultContextWindow,
      defaultMaxTokens: catalog.defaultMaxTokens,
      recommendedEfforts: catalog.recommendedEfforts,
      ...(rootConvId ? { rootConversationId: rootConvId } : {}),
      policySource,
      lockState,
      policy,
      defaults,
      totalDiscoveredCount,
      unselectedCount,
      missingKeyCount,
      providers: catalog.providers,
      models: filteredModels,
    };
  }

  async setSessionModels(opts: {
    conversationId?: string;
    rootConversationId?: string;
    models: Array<{ modelKey?: string; provider?: string; model?: string; reasoningEffort?: string }>;
    defaultModelKey?: string;
    saveAsGlobalDefault?: boolean;
  }): Promise<ListModelsViewResult> {
    const resolved = this.conversationResolver.resolveRootConversation(opts.conversationId, {
      rootConversationId: opts.rootConversationId,
    });
    const rootConvId = opts.rootConversationId?.trim() || resolved.rootConversationId;
    const allRuns = this.listRuns({ limit: 200 });
    const lockState = evaluateSessionLockState(resolved.lineageIds, allRuns);
    if (lockState.locked) {
      const err = new Error(
        `Cannot modify Session model pool while tasks are active (${lockState.activeTaskIds.join(', ')}). ${lockState.reason ?? 'Wait until tasks complete or cancel them.'}`,
      ) as Error & { code?: string };
      err.code = 'SESSION_LOCKED';
      throw err;
    }

    const catalog = await loadModelCatalog({
      collabHome: this.collabHome,
      userDshHome: this.userDshHome,
    });
    const validated = validateSessionModelPolicyInput(
      {
        models: opts.models,
        defaultModelKey: opts.defaultModelKey,
      },
      catalog,
    );

    if (rootConvId) {
      await saveSessionModelPolicy(rootConvId, validated, this.collabHome);
    }
    if (opts.saveAsGlobalDefault || !rootConvId) {
      await saveGlobalDefaultModelPolicy(validated, this.collabHome);
    }

    notifyCollabChange(this.collabHome, 'runs');
    return this.listModelsView({
      conversationId: opts.conversationId,
      rootConversationId: rootConvId,
      includeAll: true,
    });
  }

  async setModelDefaults(input: {
    provider?: string;
    model?: string;
    reasoningEffort?: ReasoningEffort;
  }): Promise<ModelCatalogSnapshot> {
    await updateModelDefaults(
      {
        ...(input.provider ? { defaultProvider: input.provider } : {}),
        ...(input.model ? { defaultModel: input.model } : {}),
        ...(input.reasoningEffort ? { defaultReasoningEffort: input.reasoningEffort } : {}),
      },
      this.collabHome,
    );
    notifyCollabChange(this.collabHome, 'runs');
    return loadModelCatalog({ collabHome: this.collabHome, userDshHome: this.userDshHome });
  }

  listMembers(filter: ListMembersInput = {}): MemberRosterEntry[] {
    const runs = this.listRuns({ cwd: filter.cwd, limit: 100 });
    const out: MemberRosterEntry[] = [];
    for (const run of runs) {
      const isTerminal = TERMINAL_STATUSES.has(run.status);
      if (filter.includeCompleted === false && isTerminal) continue;
      const runMembers: RunMemberSummary[] =
        run.members && run.members.length > 0
          ? run.members
          : [
              {
                id: run.dshSessionId,
                name: run.memberName || 'dsh-lead',
                ...(run.role ? { role: run.role } : {}),
                kind: 'executor',
                sessionId: run.dshSessionId,
                model: run.model,
                status:
                  run.status === 'RUNNING'
                    ? 'running'
                    : run.status === 'WAITING_APPROVAL' ||
                        run.status === 'WAITING_QUESTION' ||
                        run.status === 'NEEDS_ASSISTANCE'
                      ? 'waiting'
                      : run.status === 'COMPLETED'
                        ? 'completed'
                        : 'failed',
                activity: run.summary ? clipText(run.summary, 72) : undefined,
                updatedAt: run.updatedAt,
              },
            ];

      for (const m of runMembers) {
        out.push({
          taskId: run.taskId,
          cwd: run.cwd,
          name: m.name,
          role: m.role ?? (m.kind === 'executor' ? run.role : undefined),
          kind: m.kind,
          sessionId: m.sessionId,
          parentSessionId: m.parentSessionId,
          provider: run.provider,
          model: m.model ?? (run.provider ? `${run.provider}/${run.model}` : run.model),
          permissionMode: run.permissionMode,
          status: m.status,
          runStatus: run.status,
          teamEnabled: Boolean(run.teamEnabled),
          teamTaskCount: run.teamTasks?.length ?? 0,
          boardId: run.boardId,
          activity: m.activity,
          durationMs: run.durationMs,
        });
      }
    }
    return out;
  }

  getTimeline(taskId: string, afterSeq?: number): { run: RunIndexEntry; events: TimelineEvent[] } {
    healStaleRunsSync(this.collabHome, new Set(this.active.keys()));
    const activeRt = this.active.get(taskId);
    if (activeRt) this.syncRuntimeMetadata(activeRt);
    const run = activeRt ? structuredClone(activeRt.entry) : getRunEntry(taskId, this.collabHome);
    if (!run) throw new Error(`Unknown taskId: ${taskId}`);
    const events = backfillEditEventStats(
      readTimelineEvents(
        taskId,
        { afterSeq, includeDetail: false, includeDetailKinds: ['thought', 'prompt'] },
        this.collabHome,
      ),
      run,
    );
    return { run, events };
  }

  getEventDetail(taskId: string, eventId: string): TimelineEvent {
    const ev = getTimelineEventDetail(taskId, eventId, this.collabHome);
    if (!ev) throw new Error(`Event not found: ${taskId}/${eventId}`);
    return ev;
  }

  async getDiff(taskId: string, filePath: string, eventId?: string): Promise<FileDiffResult> {
    const activeRt = this.active.get(taskId);
    const run = activeRt ? activeRt.entry : getRunEntry(taskId, this.collabHome);
    if (!run) throw new Error(`Unknown taskId: ${taskId}`);

    const relPath = normalizeRelPath(run.cwd, filePath);
    const event = eventId ? getTimelineEventDetail(taskId, eventId, this.collabHome) : undefined;
    let fallbackEvents: TimelineEvent[] | undefined;
    if (!event) {
      fallbackEvents = readTimelineEvents(taskId, { includeDetail: true }, this.collabHome).filter(
        (ev) => ev.kind === 'edited' && eventMatchesFile(run.cwd, ev, relPath),
      );
    }

    return getFileDiff(run.cwd, filePath, { event, fallbackEvents });
  }

  async deleteRuns(request: DeleteRunsRequest): Promise<DeleteRunsResult> {
    const res = await performManualCleanup(request, this.collabHome, (deletedIds) => {
      for (const id of deletedIds) {
        const rt = this.active.get(id);
        if (rt) {
          rt.finished = true;
          rt.gate.cancelAll();
          rt.client.forceClose();
          this.active.delete(id);
        }
      }
    });
    if (res.deletedTaskIds.length > 0) {
      notifyCollabChange(this.collabHome, 'runs');
    }
    return res;
  }

  async shutdownAll(): Promise<void> {
    this.boardWatcher.stopAll();
    const runtimes = [...this.active.values()];
    await Promise.allSettled(
      runtimes.map(async (rt) => {
        rt.finished = true;
        rt.gate.cancelAll();
        await rt.client.shutdown().catch(() => undefined);
      }),
    );
    this.active.clear();
    if (this.collabHome) {
      closeCollabChangeBus(this.collabHome);
    }
  }
}
