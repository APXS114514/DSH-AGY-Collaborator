export const DEEPSEEK_PROVIDER_ID = 'deepseek-official' as const;
export const DEEPSEEK_MODEL_IDS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
export const DEEPSEEK_REASONING_EFFORTS = ['off', 'low', 'high', 'max'] as const;
export const STANDARD_REASONING_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const RECOMMENDED_REASONING_EFFORTS = ['high', 'max'] as const;

export type DeepSeekModelId = (typeof DEEPSEEK_MODEL_IDS)[number];
export type ReasoningEffort = (typeof STANDARD_REASONING_EFFORTS)[number];
export type KeyStatus = 'ready' | 'missing';
export type ModelProviderSource =
  | 'deepseek-official'
  | 'dsh-web-patch'
  | 'dsh-desktop-patch'
  | 'collab-config'
  | 'fallback';

export function formatModelKey(provider: string, model: string): string {
  return `${provider.trim()}/${model.trim()}`;
}

/**
 * Parse `provider/model` by splitting ONLY on the first slash so model IDs containing `/`
 * (such as `openrouter/anthropic/claude-opus-4-6`) remain intact.
 */
export function parseModelKey(key: string): { provider: string; model: string } | null {
  const trimmed = String(key ?? '').trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx <= 0 || slashIdx >= trimmed.length - 1) return null;
  const provider = trimmed.slice(0, slashIdx).trim();
  const model = trimmed.slice(slashIdx + 1).trim();
  if (!provider || !model) return null;
  return { provider, model };
}

export type PermissionMode =
  | 'read-only'
  | 'workspace-write'
  | 'auto'
  | 'danger-full-access';

export type WorkspaceMode = 'inherit' | 'worktree';

export type RunStatus =
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'WAITING_QUESTION'
  | 'NEEDS_ASSISTANCE'
  | 'INTERRUPTED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export const LOCKING_RUN_STATUSES: readonly RunStatus[] = [
  'RUNNING',
  'WAITING_APPROVAL',
  'WAITING_QUESTION',
  'NEEDS_ASSISTANCE',
] as const;

export type TimelineEventKind =
  | 'thought'
  | 'analyzed'
  | 'ran'
  | 'edited'
  | 'team'
  | 'approval'
  | 'question'
  | 'permission'
  | 'board'
  | 'help'
  | 'assistant'
  | 'prompt'
  | 'status'
  | 'error';

export type ApprovalDecisionState =
  | 'auto-approved'
  | 'auto-denied'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'pending';

export interface TokenUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  turns: number;
  steps: number;
}

export interface PendingApproval {
  requestId: string;
  sessionId: string;
  toolName: string;
  callId?: string;
  reason?: string;
  command?: string;
  filePath?: string;
  createdAt: string;
}

export interface UserQuestionOption {
  label: string;
  description?: string;
}

export interface UserQuestionItem {
  id: string;
  question: string;
  header?: string;
  options?: UserQuestionOption[];
  multiSelect?: boolean;
}

export interface PendingQuestion {
  requestId: string;
  sessionId: string;
  questions: UserQuestionItem[];
  createdAt: string;
}

export interface PendingAssistance {
  requestId: string;
  seq?: number;
  blocker: string;
  tried: string;
  need: string;
  target?: string;
  createdAt: string;
}

export interface WorktreeInfo {
  repoRoot: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  status: 'active' | 'merged' | 'cleaned';
}

export type BoardMessageKind = 'post' | 'report' | 'help' | 'handoff' | 'system';

export interface BoardHelpPayload {
  blocker: string;
  tried: string;
  need: string;
  severity?: 'info' | 'blocked' | 'architecture';
}

export interface BoardMessage {
  seq: number;
  id: string;
  boardId: string;
  timestamp: string;
  author: string;
  authorKind: 'boss' | 'supervisor' | 'dsh' | 'system';
  taskId?: string;
  channel: string;
  mentions: string[];
  kind: BoardMessageKind;
  body: string;
  helpPayload?: BoardHelpPayload;
}

export interface BoardMember {
  name: string;
  kind: 'boss' | 'supervisor' | 'dsh';
  role?: string;
  channel: string;
  taskId?: string;
  dshSessionId?: string;
  supervisor?: string;
  conversationId?: string;
  status: 'active' | 'idle' | 'needs_assistance' | 'completed' | 'interrupted';
  deliveredSeq: number;
  /** Exact worker reads above the cursor. A filtered board_read can leave gaps. */
  readSeqs?: number[];
  updatedAt: string;
}

export interface BoardRosterFile {
  version: 1;
  boardId: string;
  updatedAt: string;
  members: Record<string, BoardMember>;
}

export interface BoardSummary {
  boardId: string;
  messageCount: number;
  lastSeq: number;
  channels: string[];
  activeHelpCount: number;
  members: BoardMember[];
  updatedAt: string;
  cwd?: string;
  agyConversationId?: string;
  agyConversationTitle?: string;
  agyProjectId?: string;
  agyProjectName?: string;
}

export interface ChangedFileSummary {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
}

export interface RunStats {
  exploredFiles: number;
  commandsRun: number;
  editedFiles: number;
  thoughts: number;
  subagents: number;
}

export interface RunMemberSummary {
  id: string;
  name: string;
  role?: string;
  kind: 'executor' | 'subagent';
  sessionId: string;
  parentSessionId?: string;
  model?: string;
  status: 'running' | 'waiting' | 'idle' | 'completed' | 'failed';
  activity?: string;
  stopReason?: string;
  updatedAt: string;
}

export interface TeamTaskSummary {
  id: string;
  revision: number;
  subject: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'deleted';
  owner?: string;
  blockedBy: string[];
  writeScopes: string[];
}

export interface RunIndexEntry {
  taskId: string;
  title: string;
  prompt: string;
  cwd: string;
  dshSessionId: string;
  childSessionIds: string[];
  provider: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
  permissionMode?: PermissionMode;
  workspaceMode?: WorkspaceMode;
  worktree?: WorktreeInfo;
  ownerPid?: number;
  agyConversationId?: string;
  agyConversationTitle?: string;
  agyProjectId?: string;
  agyProjectName?: string;
  parentConversationId?: string;
  rootConversationId?: string;
  subagentConversationId?: string;
  subagentLabel?: string;
  lineageRole?: 'direct' | 'subagent' | 'swarm-worker';
  lineageLabel?: string;
  boardId?: string;
  boardChannel?: string;
  supervisor?: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  durationMs: number;
  memberName?: string;
  role?: string;
  teamEnabled?: boolean;
  members?: RunMemberSummary[];
  teamTasks?: TeamTaskSummary[];
  summary?: string;
  error?: string;
  stats: RunStats;
  changedFiles: ChangedFileSummary[];
  usage: TokenUsageSummary;
  pendingApproval?: PendingApproval;
  pendingApprovals?: PendingApproval[];
  pendingQuestion?: PendingQuestion;
  pendingQuestions?: PendingQuestion[];
  pendingAssistance?: PendingAssistance;
  lastResolvedHelpSeq?: number;
  baselineRef?: string;
}

export interface RunIndexFile {
  version: 1;
  updatedAt: string;
  runs: RunIndexEntry[];
}

export interface TimelineEvent {
  seq: number;
  id: string;
  timestamp: string;
  kind: TimelineEventKind;
  title: string;
  subtitle?: string;
  durationMs?: number;
  filePath?: string;
  changedFiles?: ChangedFileSummary[];
  lineRange?: string;
  additions?: number;
  deletions?: number;
  command?: string;
  approvalState?: ApprovalDecisionState;
  status?: 'running' | 'ok' | 'error';
  toolName?: string;
  callId?: string;
  sessionId?: string;
  hasDetail: boolean;
  detail?: string;
}

export interface CollabPolicyConfig {
  autoApproveTools: string[];
  autoApproveCommandPatterns: string[];
  autoDenyCommandPatterns: string[];
  escalateOutsideCwd: boolean;
}

export interface SessionModelPolicyEntry {
  modelKey: string;
  provider: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
}

export interface SessionModelPolicy {
  version: 1;
  updatedAt: string;
  defaultModelKey: string;
  models: SessionModelPolicyEntry[];
}

export interface SwarmPlanGoal {
  title: string;
  line?: string;
}

export interface SwarmPlanThread {
  id: string;
  title: string;
  goal?: string;
  tasks: string[];
}

export interface SessionSwarmPlan {
  version: 1;
  rootConversationId?: string;
  title: string;
  goal: SwarmPlanGoal;
  tasks: Record<string, string>;
  threads: SwarmPlanThread[];
  boardId?: string;
  supervisorName?: string;
  updatedAt: string;
}

export interface CollabConfig {
  version: 1;
  defaultProvider: string;
  defaultModel: string;
  defaultReasoningEffort: ReasoningEffort;
  defaultModelPolicy?: SessionModelPolicy;
  customProviders?: Record<string, Record<string, unknown>>;
  reuseHomeCredentials: boolean;
  maxWaitMs: number;
  policy: CollabPolicyConfig;
}

export const DEFAULT_TOKEN_USAGE: TokenUsageSummary = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
  turns: 0,
  steps: 0,
};

export const DEFAULT_CONFIG: CollabConfig = {
  version: 1,
  defaultProvider: DEEPSEEK_PROVIDER_ID,
  defaultModel: 'deepseek-flash',
  defaultReasoningEffort: 'high',
  reuseHomeCredentials: true,
  maxWaitMs: 120000,
  policy: {
    autoApproveTools: [
      'read',
      'read_image',
      'glob',
      'grep',
      'list_subagent_models',
      'list_agents',
      'wait_agent',
      'team_task_list',
      'team_task_get',
      'mcp__collab_board__board_post',
      'mcp__collab_board__board_read',
      'mcp__collab_board__board_request_help',
    ],
    autoApproveCommandPatterns: [
      '^git\\s+(status|diff|log|show|rev-parse|branch)\\b',
      '^rg\\b',
      '^(ls|dir|pwd|whoami|which|where)\\b',
      '^(pnpm|npm|vitest|pytest|cargo\\s+test|go\\s+test)\\s+(test|check|typecheck|lint)\\b',
      '^tsc\\s+--noEmit\\b',
    ],
    autoDenyCommandPatterns: [
      'rm\\s+-rf\\s+[/\\\\]',
      'rm\\s+-rf\\s+~',
      'del\\s+/s\\s+/q\\s+[A-Za-z]:\\\\',
      'Remove-Item\\s+.*-Recurse\\s+.*-Force\\s+[A-Za-z]:\\\\',
      '\\bformat\\s+[A-Za-z]:',
      '\\bmkfs\\b',
      'git\\s+push\\s+.*--force',
    ],
    escalateOutsideCwd: true,
  },
};

export function emptyTokenUsage(): TokenUsageSummary {
  return { ...DEFAULT_TOKEN_USAGE };
}
