import {
  buildTraceItems,
  cleanRunTitle,
  compactTraceItems,
  formatBoardMessageDisplay,
  formatFilePathParts,
  isGlobReadEvent,
  isMicroThought,
  isPseudoPermissionEvent,
  splitLeadingMentions,
  summarizeExploreGroup,
  thoughtDurationMs,
  type BoardMessageDisplayInput,
  type BoardMessageDisplayResult,
  type ExploreFileSummary,
  type ExploreGroupSummary,
  type LeadingMentionsResult,
  type TraceFilter,
  type TraceNode as SharedTraceNode,
} from '@agy-dsh-collab/shared/ui-logic';

export {
  buildTraceItems,
  cleanRunTitle,
  compactTraceItems,
  formatBoardMessageDisplay,
  formatFilePathParts,
  isGlobReadEvent,
  isMicroThought,
  isPseudoPermissionEvent,
  splitLeadingMentions,
  summarizeExploreGroup,
  thoughtDurationMs,
  type BoardMessageDisplayInput,
  type BoardMessageDisplayResult,
  type ExploreFileSummary,
  type ExploreGroupSummary,
  type LeadingMentionsResult,
  type TraceFilter,
};
export const isRedundantPermissionEvent = isPseudoPermissionEvent;

export type RunStatus =
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'WAITING_QUESTION'
  | 'NEEDS_ASSISTANCE'
  | 'INTERRUPTED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface BoardMemberItem {
  name: string;
  kind: 'boss' | 'supervisor' | 'dsh' | 'system';
  role?: string;
  channel: string;
  status: string;
}

export interface BoardMessageItem {
  seq: number;
  id: string;
  author: string;
  authorKind: string;
  channel: string;
  kind: string;
  body: string;
  mentions?: string[];
  timestamp?: string;
  createdAt?: string;
  helpPayload?: { blocker: string; tried: string; need: string; severity?: string };
}

export interface BoardSummaryItem {
  boardId: string;
  messageCount: number;
  lastSeq: number;
  channels: string[];
  activeHelpCount: number;
  members: BoardMemberItem[];
  updatedAt?: string;
  cwd?: string;
  agyConversationId?: string;
  agyConversationTitle?: string;
  agyProjectId?: string;
  agyProjectName?: string;
}

export function normalizeBoardChannel(raw?: string): string {
  return String(raw ?? '').trim().replace(/^#+/, '') || 'main';
}

export function computeInitialProviderOrder(
  providers: Array<{
    provider: string;
    models?: Array<{ modelKey?: string; id?: string; provider?: string }>;
  }>,
  checkedKeys: Set<string>,
): string[] {
  const checked: string[] = [];
  const rest: string[] = [];
  for (const prov of providers) {
    const hasChecked = (prov.models ?? []).some((m) => {
      const key = m.modelKey || (m.provider && m.id ? `${m.provider}/${m.id}` : `${prov.provider}/${m.id ?? ''}`);
      return checkedKeys.has(key);
    });
    if (hasChecked) checked.push(prov.provider);
    else rest.push(prov.provider);
  }
  return [...checked, ...rest];
}

export function orderModelProviders<T extends { provider: string }>(
  providers: T[],
  pinnedOrder: readonly string[],
): T[] {
  if (pinnedOrder.length === 0) return providers.slice();
  const rank = new Map<string, number>();
  pinnedOrder.forEach((id, idx) => rank.set(id, idx));
  return providers
    .map((p, idx) => ({ p, idx }))
    .sort((a, b) => {
      const ra = rank.has(a.p.provider) ? rank.get(a.p.provider)! : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.p.provider) ? rank.get(b.p.provider)! : Number.MAX_SAFE_INTEGER;
      return ra !== rb ? ra - rb : a.idx - b.idx;
    })
    .map((x) => x.p);
}

export interface BoardHierarchyMeta {
  projectId: string;
  projectName: string;
  convId: string;
  title: string;
  cwd: string;
  active: boolean;
}

export function resolveBoardHierarchyMeta(
  board: BoardSummaryItem,
  runs: RunSummary[],
  sessions: SessionGroupSummary[],
  projects: ProjectGroupSummary[],
): BoardHierarchyMeta {
  const matchedRun = runs.find((r) => r.boardId === board.boardId);
  const cwd = board.cwd?.trim() || matchedRun?.cwd?.trim() || '';
  const convId =
    board.agyConversationId?.trim() ||
    matchedRun?.rootConversationId?.trim() ||
    matchedRun?.agyConversationId?.trim() ||
    'unassigned';
  const sessObj = convId !== 'unassigned' ? sessions.find((s) => s.conversationId === convId) : undefined;
  const title =
    convId === 'unassigned'
      ? 'Other / Standalone Boards'
      : board.agyConversationTitle?.trim() ||
        sessObj?.title ||
        matchedRun?.agyConversationTitle?.trim() ||
        `Session ${convId.slice(0, 8)}`;

  let projectId =
    board.agyProjectId?.trim() ||
    matchedRun?.agyProjectId?.trim() ||
    sessObj?.projectId?.trim() ||
    'unassigned';
  const projObj = projectId !== 'unassigned' ? projects.find((p) => p.projectId === projectId) : undefined;
  let projectName =
    projectId === 'unassigned'
      ? 'Other / Unassigned'
      : board.agyProjectName?.trim() ||
        matchedRun?.agyProjectName?.trim() ||
        sessObj?.projectName?.trim() ||
        projObj?.projectName ||
        `Project ${projectId.slice(0, 8)}`;
  if (projectId === 'unassigned' && cwd) {
    projectId = `ws:${cwd.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()}`;
    projectName = workspaceShortName(cwd);
  }
  const active =
    (board.activeHelpCount || 0) > 0 ||
    (board.members ?? []).some((m) => m.status === 'active' || m.status === 'needs_assistance');
  return { projectId, projectName, convId, title, cwd, active };
}

export interface RunMemberItem {
  id: string;
  name: string;
  role?: string;
  kind: 'executor' | 'subagent';
  sessionId: string;
  parentSessionId?: string;
  provider?: string;
  model?: string;
  status: 'running' | 'waiting' | 'idle' | 'completed' | 'failed';
  activity?: string;
  stopReason?: string;
  updatedAt?: string;
}

export interface TeamTaskItem {
  id: string;
  revision?: number;
  subject: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'deleted';
  owner?: string;
  blockedBy?: string[];
  writeScopes?: string[];
}

export interface SubagentGroupSummary {
  conversationId: string;
  label: string;
  role: 'subagent' | 'swarm-worker';
  activeCount: number;
  runCount: number;
  memberCount: number;
  runIds: string[];
}

export interface SessionGroupSummary {
  conversationId: string;
  title: string;
  projectId?: string;
  projectName?: string;
  updatedAt: string;
  activeCount: number;
  runCount: number;
  memberCount: number;
  runIds: string[];
  subagents?: SubagentGroupSummary[];
}

export interface ProjectGroupSummary {
  projectId: string;
  projectName: string;
  activeCount: number;
  runCount: number;
  memberCount: number;
  sessionIds: string[];
}

export interface RunSummary {
  taskId: string;
  title: string;
  prompt?: string;
  cwd: string;
  dshSessionId?: string;
  agyConversationId?: string;
  agyConversationTitle?: string;
  agyProjectId?: string;
  agyProjectName?: string;
  parentConversationId?: string;
  rootConversationId?: string;
  subagentConversationId?: string;
  subagentLabel?: string;
  permissionMode?: string;
  workspaceMode?: string;
  worktree?: {
    branch: string;
    status: string;
    worktreePath?: string;
  };
  lineageRole?: string;
  lineageLabel?: string;
  boardId?: string;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  status: RunStatus;
  createdAt?: string;
  durationMs: number;
  memberName?: string;
  role?: string;
  teamEnabled?: boolean;
  members?: RunMemberItem[];
  teamTasks?: TeamTaskItem[];
  summary?: string;
  error?: string;
  stats?: {
    exploredFiles: number;
    commandsRun: number;
    editedFiles: number;
    thoughts: number;
    subagents: number;
  };
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    reasoningTokens: number;
    totalTokens: number;
  };
  changedFiles?: Array<{
    path: string;
    status: string;
    additions: number;
    deletions: number;
  }>;
  pendingApproval?: {
    requestId: string;
    toolName: string;
    reason?: string;
    command?: string;
  };
  pendingApprovals?: Array<{ requestId: string; toolName: string }>;
  pendingQuestion?: {
    requestId: string;
    questions: Array<{ id: string; question: string }>;
  };
  pendingQuestions?: Array<{ requestId: string }>;
  pendingAssistance?: {
    requestId?: string;
    blocker: string;
    tried: string;
    need: string;
    target?: string;
    seq?: number;
  };
}

export interface DeepSeekModelCapabilityItem {
  provider: string;
  providerDisplayName?: string;
  modelKey?: string;
  id: string;
  name: string;
  description: string;
  api?: string;
  keyStatus?: 'ready' | 'missing';
  contextWindow: number;
  defaultMaxTokens: number;
  inputModalities: string[];
  supportsMultimodal: boolean;
  supportsReasoning?: boolean;
  reasoning: {
    efforts: Array<{ id: string; name: string; description: string }>;
    defaultEffort: string;
    recommendedEfforts: string[];
  };
  usageGuidance?: string;
}

export interface DeepSeekCatalogResponse {
  provider: string;
  source: 'dsh-provider' | 'fallback';
  baseURL: string;
  defaultContextWindow: number;
  defaultMaxTokens: number;
  recommendedEfforts: string[];
  defaults: {
    provider: string;
    model: string;
    modelKey?: string;
    reasoningEffort?: string;
  };
  models: DeepSeekModelCapabilityItem[];
}

export interface ModelProviderGroup {
  provider: string;
  displayName?: string;
  source: string;
  api?: string;
  baseURL?: string;
  apiKeyEnv?: string;
  keyStatus: 'ready' | 'missing';
  models: DeepSeekModelCapabilityItem[];
}

export interface SessionModelPolicyEntry {
  modelKey: string;
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface SessionModelsResponse {
  rev?: number;
  scope: 'session' | 'global';
  conversationId: string | null;
  rootConversationId: string | null;
  policySource: 'session' | 'global-default' | 'builtin-default';
  locked: boolean;
  activeCount: number;
  activeTaskIds: string[];
  lockReason: string | null;
  policy: {
    version: number;
    updatedAt: string;
    defaultModelKey: string;
    models: SessionModelPolicyEntry[];
  };
  defaults: { provider: string; model: string; modelKey?: string; reasoningEffort?: string };
  providers: ModelProviderGroup[];
  models: DeepSeekModelCapabilityItem[];
}

export function applyOptimisticModelPolicy(
  sm: SessionModelsResponse,
  models: SessionModelPolicyEntry[],
  defaultModelKey: string,
): SessionModelsResponse {
  const nextModels = models.map((m) => ({ ...m }));
  const defKey =
    defaultModelKey && nextModels.some((m) => m.modelKey === defaultModelKey)
      ? defaultModelKey
      : nextModels[0]?.modelKey || '';
  const defEntry = nextModels.find((m) => m.modelKey === defKey);
  const nextDefaults = defEntry
    ? {
        provider: defEntry.provider,
        model: defEntry.model,
        modelKey: defEntry.modelKey,
        ...(defEntry.reasoningEffort ? { reasoningEffort: defEntry.reasoningEffort } : {}),
      }
    : sm.defaults;
  return {
    ...sm,
    policy: { ...sm.policy, defaultModelKey: defKey, models: nextModels },
    defaults: nextDefaults,
  };
}

export interface TimelineEventItem {
  seq: number;
  id: string;
  timestamp: string;
  kind:
    | 'thought'
    | 'prompt'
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
    | 'status'
    | 'error';
  title: string;
  subtitle?: string;
  durationMs?: number;
  filePath?: string;
  lineRange?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: Array<{ path: string; status: string; additions: number; deletions: number }>;
  command?: string;
  approvalState?: string;
  status?: 'running' | 'ok' | 'error';
  toolName?: string;
  sessionId?: string;
  hasDetail: boolean;
  detail?: string;
}

export interface FileDiffData {
  filePath: string;
  absolutePath: string;
  status: string;
  additions: number;
  deletions: number;
  diff: string;
  truncated: boolean;
}

export interface DiffLine {
  type: 'meta' | 'hunk' | 'add' | 'del' | 'context';
  text: string;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec === 0 ? `${min}m` : `${min}m ${sec}s`;
}

export function isActiveStatus(status: RunStatus | undefined): boolean {
  return (
    status === 'RUNNING' ||
    status === 'WAITING_APPROVAL' ||
    status === 'WAITING_QUESTION' ||
    status === 'NEEDS_ASSISTANCE'
  );
}

export function isTerminalTaskStatus(status?: string): boolean {
  const key = String(status ?? '').trim().toUpperCase();
  return key === 'COMPLETED' || key === 'FAILED' || key === 'CANCELLED';
}

export interface StructuredEventDetail {
  structured: boolean;
  capsule?: string;
  args?: string;
  output?: string;
  stderr?: string;
  raw: string;
}

function prettyPrintArgsIfJson(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const first = trimmed[0];
  if (first !== '{' && first !== '[' && first !== '"') return trimmed;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return trimmed;
  }
}

/**
 * Parse `$ args:\n<JSON>` / `$ output:\n<text>` detail sections emitted by the
 * backend event mapper, splitting optional trailing stderr and pretty-printing
 * JSON arguments. Falls back to unstructured when neither marker is present.
 */
export function parseStructuredEventDetail(
  detail: string,
  ev?: { kind?: string; command?: string; toolName?: string; status?: string },
): StructuredEventDetail {
  const raw = String(detail ?? '');
  const capsuleRaw = (ev?.command || ev?.toolName || '').trim();
  const capsule = capsuleRaw || undefined;
  let args: string | undefined;
  let output: string | undefined;
  let stderr: string | undefined;

  let matched = false;
  const argsMatch = /^[ \t]*\$\s*args:[ \t]*$/m.exec(raw);
  const outputMatch = /^[ \t]*\$\s*output:[ \t]*$/m.exec(raw);
  if (argsMatch && (!outputMatch || argsMatch.index < outputMatch.index)) {
    const start = argsMatch.index + argsMatch[0].length;
    const end = outputMatch ? outputMatch.index : raw.length;
    const block = raw.slice(start, end).replace(/^\r?\n/, '').replace(/\s+$/, '');
    args = prettyPrintArgsIfJson(block);
    matched = true;
  }
  if (outputMatch) {
    const start = outputMatch.index + outputMatch[0].length;
    output = raw.slice(start).replace(/^\r?\n/, '').replace(/\s+$/, '');
    matched = true;
  }

  if (output !== undefined) {
    const stderrMatch = /\r?\n(?:\$\s*)?stderr:\r?\n/.exec(output);
    if (stderrMatch) {
      stderr = output.slice(stderrMatch.index + stderrMatch[0].length).replace(/\s+$/, '');
      output = output.slice(0, stderrMatch.index).replace(/\s+$/, '');
    }
  }

  const structured =
    matched ||
    ((ev?.kind === 'ran' || ev?.kind === 'team' || ev?.kind === 'approval') &&
      Boolean(capsule || raw.trim()));

  return { structured, capsule, args, output, stderr, raw };
}

const LIVE_ACTIVITY_KINDS = new Set([
  'thought',
  'ran',
  'edited',
  'analyzed',
  'team',
  'approval',
  'question',
  'status',
]);

function cleanHeadlineLine(text: string, maxLen = 96): string {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (line.length <= maxLen) return line;
  return `${line.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractEditedPath(ev: {
  filePath?: string;
  changedFiles?: Array<{ path?: string }>;
  title?: string;
}): string {
  if (typeof ev.filePath === 'string' && ev.filePath.trim()) {
    return ev.filePath.trim();
  }
  const firstChanged = ev.changedFiles?.[0]?.path;
  if (typeof firstChanged === 'string' && firstChanged.trim()) {
    return firstChanged.trim();
  }
  const m = /^Edited\s+(?!via\s+)(\S+?)(?:\s+\(\+\d+\s+-\d+\))?$/i.exec(
    String(ev.title ?? '').trim(),
  );
  return m?.[1] ? m[1].trim() : '';
}

/**
 * Derive a single-line live activity headline from the latest meaningful
 * timeline event (skipping prompt/assistant chatter), falling back to the run
 * summary or a generic working label.
 */
export function computeLiveActivityHeadline(
  run?: { status?: string; summary?: string },
  events?: Array<{
    kind?: string;
    title?: string;
    command?: string;
    subtitle?: string;
    filePath?: string;
    changedFiles?: Array<{ path?: string }>;
  }>,
): string {
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const ev = list[i]!;
    const kind = String(ev.kind ?? '');
    if (!LIVE_ACTIVITY_KINDS.has(kind)) continue;
    let text = '';
    if (kind === 'thought') {
      text = ev.subtitle || ev.title || ev.command || '';
    } else if (kind === 'ran') {
      text = ev.command ? `Ran ${ev.command}` : ev.title || ev.subtitle || '';
    } else if (kind === 'edited') {
      const fp = ev.filePath?.trim() || ev.changedFiles?.[0]?.path?.trim();
      if (fp && (!ev.title || /^Edited via (?:apply_)?patch/i.test(ev.title))) {
        text = `Edited ${fp}`;
      } else {
        text = ev.title || ev.subtitle || ev.command || '';
      }
    } else {
      text = ev.title || ev.subtitle || ev.command || '';
    }
    const cleaned = cleanHeadlineLine(text);
    if (cleaned) return cleaned;
  }
  const summary = cleanHeadlineLine(run?.summary ?? '');
  return summary || 'Working…';
}

export interface InlineCollapsedSummary {
  actionText: string;
  stats?: { additions: number; deletions: number };
  isLive: boolean;
  tooltip: string;
}

/**
 * Build the compact single-row inline collapsed summary shown beside the
 * duration toggle in the main conversation MCP App card.
 */
export function formatInlineCollapsedSummary(
  run: Pick<RunSummary, 'status' | 'summary' | 'error' | 'cwd'> | undefined,
  events: TimelineEventItem[] | undefined,
  changedFiles: ChangedFileEntry[] | undefined,
): InlineCollapsedSummary {
  if (isActiveStatus(run?.status)) {
    const list = Array.isArray(events) ? events : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const ev = list[i]!;
      const kind = String(ev.kind ?? '');
      if (!LIVE_ACTIVITY_KINDS.has(kind) || isRedundantPermissionEvent(ev)) continue;
      let actionText = '';
      if (kind === 'edited') {
        const fp = extractEditedPath(ev);
        if (fp) {
          const base = formatFilePathParts(fp, run?.cwd).baseName;
          const extra = (ev.changedFiles?.length ?? 0) > 1 ? ` +${ev.changedFiles!.length - 1}` : '';
          actionText = `Editing ${base}${extra}`;
        } else {
          actionText = cleanHeadlineLine(cleanPreviewText(ev.title || ''), 64);
        }
      } else if (kind === 'analyzed') {
        if (isGlobReadEvent(ev)) {
          actionText = 'Listing workspace files';
        } else if (ev.filePath) {
          actionText = `Analyzing ${formatFilePathParts(ev.filePath, run?.cwd).baseName}`;
        } else {
          actionText = cleanHeadlineLine(cleanPreviewText(ev.title || ''), 64);
        }
      } else if (kind === 'ran') {
        actionText = ev.command
          ? `Ran ${cleanHeadlineLine(ev.command, 48)}`
          : cleanHeadlineLine(cleanPreviewText(ev.title || ev.subtitle || ''), 64);
      } else if (kind === 'thought') {
        actionText = cleanHeadlineLine(cleanPreviewText(ev.subtitle || ev.title || ''), 64);
      } else if (kind === 'approval') {
        actionText = ev.toolName ? `Waiting approval: ${ev.toolName}` : 'Waiting approval';
      } else if (kind === 'question') {
        actionText = 'Waiting for answer';
      } else {
        actionText = cleanHeadlineLine(cleanPreviewText(ev.title || ev.subtitle || ''), 64);
      }
      if (actionText) {
        return { actionText, isLive: true, tooltip: actionText };
      }
    }
    const fallback = cleanHeadlineLine(cleanPreviewText(computeLiveActivityHeadline(run, events)), 64);
    return { actionText: fallback, isLive: true, tooltip: fallback };
  }

  const files = Array.isArray(changedFiles) ? changedFiles : [];
  if (files.length > 0) {
    let additions = 0;
    let deletions = 0;
    for (const f of files) {
      additions += Number.isFinite(f.additions) && f.additions > 0 ? f.additions : 0;
      deletions += Number.isFinite(f.deletions) && f.deletions > 0 ? f.deletions : 0;
    }
    const actionText = `Changed ${files.length} file${files.length === 1 ? '' : 's'}`;
    const tooltip = files.map((f) => f.relPath || f.baseName).join(', ');
    return { actionText, stats: { additions, deletions }, isLive: false, tooltip };
  }

  const status = String(run?.status ?? '').toUpperCase();
  if (status === 'FAILED') {
    const raw = cleanPreviewText(run?.error) || 'Failed';
    return { actionText: cleanHeadlineLine(raw, 64), isLive: false, tooltip: raw };
  }
  if (status === 'CANCELLED' || status === 'INTERRUPTED') {
    const label = formatStatusLabel(run?.status);
    return { actionText: label, isLive: false, tooltip: label };
  }

  const raw = cleanPreviewText(run?.summary) || 'Completed';
  return { actionText: cleanHeadlineLine(raw, 64), isLive: false, tooltip: raw };
}

export function resolveWorkspaceFilePath(cwd: string | undefined, filePath: string): string {
  const isWinAbs = /^[A-Za-z]:[/\\]/.test(filePath) || filePath.startsWith('\\\\');
  if (isWinAbs || filePath.startsWith('/')) return filePath;
  if (!cwd) return filePath;
  const sep = /^[A-Za-z]:[/\\]/.test(cwd) || cwd.includes('\\') ? '\\' : '/';
  return `${cwd.replace(/[/\\]+$/, '')}${sep}${filePath.replace(/^(?:\.?[/\\])+/, '')}`;
}

/**
 * Convert a Windows or POSIX filesystem path into a valid `file:///` URI.
 */
export function toFileUri(inputPath: string): string {
  const normalized = inputPath.replaceAll('\\', '/');
  if (/^[A-Za-z]:\//.test(normalized)) {
    const drive = normalized.slice(0, 2);
    const rest = normalized
      .slice(2)
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file:///${drive}${rest}`;
  }
  if (normalized.startsWith('/')) {
    const rest = normalized
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file://${rest}`;
  }
  return `file:///${normalized
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

export function parseUnifiedDiff(diffText: string): DiffLine[] {
  if (!diffText) return [];
  return diffText.split(/\r?\n/).map((line) => {
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      return { type: 'meta', text: line };
    }
    if (line.startsWith('@@')) return { type: 'hunk', text: line };
    if (line.startsWith('+')) return { type: 'add', text: line };
    if (line.startsWith('-')) return { type: 'del', text: line };
    return { type: 'context', text: line };
  });
}

export function workspaceShortName(cwd: string): string {
  const parts = cwd.replaceAll('\\', '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

export function formatStatusLabel(status: string | undefined): string {
  const key = String(status ?? '').trim().toUpperCase();
  switch (key) {
    case 'RUNNING': return 'Running';
    case 'WAITING_APPROVAL': return 'Waiting Approval';
    case 'WAITING_QUESTION': return 'Waiting Question';
    case 'NEEDS_ASSISTANCE': return 'Needs Assistance';
    case 'INTERRUPTED': return 'Interrupted';
    case 'WAITING': return 'Waiting';
    case 'COMPLETED': return 'Completed';
    case 'FAILED': return 'Failed';
    case 'CANCELLED': return 'Cancelled';
    case 'IDLE': return 'Idle';
    case 'IN_PROGRESS': return 'In Progress';
    case 'PENDING': return 'Pending';
    default:
      return key
        ? key.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())
        : 'Unknown';
  }
}

export function formatRoleKindLabel(kind: string | undefined): string {
  const k = String(kind ?? '').trim().toLowerCase();
  if (k === 'executor') return 'Executor';
  if (k === 'subagent') return 'DSH Subagent';
  if (k === 'team') return 'Team';
  return k ? k.charAt(0).toUpperCase() + k.slice(1) : '';
}

export function formatBoardTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay ? hhmm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
}

export function fileBadgeInfo(filePath: string): { label: string; cls: string } | null {
  const { baseName } = formatFilePathParts(filePath);
  const lower = baseName.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : '';
  switch (ext) {
    case 'ts': case 'mts': case 'cts': return { label: 'TS', cls: 'fb-ts' };
    case 'tsx': return { label: 'TSX', cls: 'fb-tsx' };
    case 'js': case 'mjs': case 'cjs': return { label: 'JS', cls: 'fb-js' };
    case 'jsx': return { label: 'JSX', cls: 'fb-jsx' };
    case 'json': case 'jsonc': return { label: '{}', cls: 'fb-json' };
    case 'md': case 'mdx': return { label: 'M↓', cls: 'fb-md' };
    case 'css': case 'scss': case 'less': return { label: '#', cls: 'fb-css' };
    case 'html': case 'htm': case 'xml': case 'svg': return { label: '<>', cls: 'fb-html' };
    case 'py': return { label: 'PY', cls: 'fb-py' };
    case 'rs': return { label: 'RS', cls: 'fb-rs' };
    case 'go': return { label: 'GO', cls: 'fb-go' };
    case 'yml': case 'yaml': case 'toml': return { label: 'YML', cls: 'fb-yml' };
    case 'sh': case 'bash': case 'ps1': case 'bat': case 'cmd': return { label: '>_', cls: 'fb-sh' };
    case 'png': case 'jpg': case 'jpeg': case 'webp': case 'gif': return { label: 'IMG', cls: 'fb-img' };
    default: return null;
  }
}

export function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]!));
}

function escapeRegExpLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function formatCompactModel(provider?: string, model?: string, effort?: string): string {
  const rawProvider = String(provider ?? '').trim();
  let rawModel = String(model ?? '').trim();
  if (!rawModel) return '';

  if (rawProvider) {
    const stripped = rawModel.replace(
      new RegExp(`^${escapeRegExpLiteral(rawProvider)}\\s*/\\s*`, 'i'),
      '',
    );
    if (stripped) rawModel = stripped;
  }

  const shortProvider =
    rawProvider && rawProvider.toLowerCase() !== 'deepseek-official'
      ? rawProvider.replace(/^deepseek-/i, '')
      : '';
  const shortModel = rawModel
    .replace(/^deepseek-/i, '')
    .replace(/\bv(\d+)-(\d+)\b/g, 'v$1.$2');
  const shortEffort = String(effort ?? '').trim();

  return [shortProvider, shortModel, shortEffort].filter(Boolean).join(' · ');
}

function decodeJsonStringContent(value: string): string {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return value.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
}

function pickJsonMessage(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const obj = value as Record<string, unknown>;
  for (const key of ['message', 'msg', 'detail', 'error_description']) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  const err = obj.error;
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object') {
    const nested = pickJsonMessage(err);
    if (nested) return nested;
  }
  return '';
}

function extractJsonMessage(block: string): string {
  const trimmed = block.trim();
  const tryParse = (candidate: string): string => {
    try {
      return pickJsonMessage(JSON.parse(candidate) as unknown);
    } catch {
      return '';
    }
  };
  if (/^[\[{]/.test(trimmed)) {
    const direct = tryParse(trimmed);
    if (direct) return direct;
  }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) {
    const embedded = tryParse(trimmed.slice(first, last + 1));
    if (embedded) return embedded;
  }
  const match = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"?/i.exec(trimmed);
  if (match && match[1]) {
    return decodeJsonStringContent(match[1]).trim();
  }
  return '';
}

function stripPreviewMarkdown(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!?\[([^\]]+)\]\((?:<[^>]+>|[^)\n]+)\)/g, '$1')
    .replace(/!?\[([^\]]+)\]\([^)\n]*$/g, '$1')
    .replace(/`/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\*\*|__|~~/g, '')
    .replace(/(^|[^*])\*(?!\s|\*)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1$2')
    .replace(/^\s{0,3}(?:>\s*)+/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanPreviewText(raw: string | undefined): string {
  const input = String(raw ?? '').trim();
  if (!input) return '';

  let httpCode: string | undefined;
  let rest = input;
  let statusMatch = /^HTTP(?:\/\d(?:\.\d)?)?\s+(\d{3})\b[\s:：-]*/i.exec(rest);
  if (statusMatch) {
    httpCode = statusMatch[1];
    rest = rest.slice(statusMatch[0].length);
  } else {
    statusMatch = /^(\d{3})\s*[:：]\s*/.exec(rest);
    if (statusMatch) {
      httpCode = statusMatch[1];
      rest = rest.slice(statusMatch[0].length);
    } else {
      statusMatch = /^(\d{3})\s+(?=\{)/.exec(rest);
      if (statusMatch) {
        httpCode = statusMatch[1];
        rest = rest.slice(statusMatch[0].length);
      }
    }
  }

  const restTrimmed = rest.trim();
  const looksLikeJson =
    /^[\[{]/.test(restTrimmed) ||
    (restTrimmed.includes('{') && /"message"\s*:/.test(restTrimmed));
  if (looksLikeJson) {
    if (!httpCode) {
      const embeddedStatus = /\b(?:HTTP\s+)?([1-5]\d{2})\s*[:：]\s*(?=\s*[\[{])/i.exec(input);
      if (embeddedStatus) httpCode = embeddedStatus[1];
    }
    const jsonMsg = extractJsonMessage(restTrimmed);
    if (jsonMsg) {
      const cleanMsg = stripPreviewMarkdown(jsonMsg);
      if (httpCode) return `HTTP ${httpCode}${cleanMsg ? ` · ${cleanMsg}` : ''}`;
      return cleanMsg;
    }
  }

  const cleanedRest = stripPreviewMarkdown(rest);
  if (httpCode) {
    return cleanedRest ? `HTTP ${httpCode} · ${cleanedRest}` : `HTTP ${httpCode}`;
  }

  const cleanedInput = stripPreviewMarkdown(input);
  if (cleanedInput) return cleanedInput;
  return restTrimmed || input;
}

export interface ChangedFileEntry {
  filePath: string;
  relPath: string;
  baseName: string;
  additions: number;
  deletions: number;
  eventId?: string;
}

function normalizeRelKey(filePath: string, cwd?: string): {
  key: string;
  relPath: string;
  baseName: string;
} {
  const parts = formatFilePathParts(filePath, cwd);
  const relPath = parts.relPath
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
  return { key: relPath.toLowerCase(), relPath, baseName: parts.baseName };
}

/**
 * Merge run-level `changedFiles` with timeline `edited` events into one
 * deduplicated list keyed by normalized relative path.
 */
export function collectChangedFiles(
  run:
    | Pick<RunSummary, 'cwd' | 'changedFiles'>
    | undefined,
  events:
    | Array<
        {
          id: string;
          kind: TimelineEventItem['kind'];
          filePath?: string;
          additions?: number;
          deletions?: number;
          changedFiles?: Array<{
            path: string;
            status?: string;
            additions?: number;
            deletions?: number;
          }>;
          title?: string;
        }
      >
    | undefined,
): ChangedFileEntry[] {
  const cwd = run?.cwd;
  const entries = new Map<string, ChangedFileEntry>();
  const hasRunStats = new Set<string>();
  const toCount = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const put = (
    rawPath: string | undefined,
    additions: unknown,
    deletions: unknown,
    eventId: string | undefined,
    isEdit: boolean,
  ): { key: string; relPath: string } | null => {
    if (!rawPath) return null;
    const { key, relPath, baseName } = normalizeRelKey(rawPath, cwd);
    if (!relPath) return null;
    const existing = entries.get(key);
    const add = toCount(additions);
    const del = toCount(deletions);
    if (existing) {
      if (eventId) existing.eventId = eventId;
      if (!hasRunStats.has(key)) {
        if (isEdit) {
          existing.additions += add;
          existing.deletions += del;
        } else {
          existing.additions = Math.max(existing.additions, add);
          existing.deletions = Math.max(existing.deletions, del);
        }
      }
    } else {
      entries.set(key, {
        filePath: rawPath,
        relPath,
        baseName,
        additions: add,
        deletions: del,
        ...(eventId ? { eventId } : {}),
      });
    }
    return { key, relPath };
  };

  for (const cf of run?.changedFiles ?? []) {
    if (!cf?.path) continue;
    const result = put(cf.path, cf.additions, cf.deletions, undefined, false);
    if (result && (toCount(cf.additions) > 0 || toCount(cf.deletions) > 0)) {
      hasRunStats.add(result.key);
    }
  }

  for (const ev of events ?? []) {
    if (ev.kind !== 'edited') continue;
    if (Array.isArray(ev.changedFiles) && ev.changedFiles.length > 0) {
      for (const cf of ev.changedFiles) {
        if (!cf?.path) continue;
        put(cf.path, cf.additions, cf.deletions, ev.id, true);
      }
    } else {
      let fp = '';
      if (typeof ev.filePath === 'string' && ev.filePath.trim()) {
        fp = ev.filePath;
      } else {
        const m = /^Edited\s+(?!via\s+)(\S+?)(?:\s+\(\+\d+\s+-\d+\))?$/i.exec(String(ev.title ?? '').trim());
        if (m && m[1]) fp = m[1];
      }
      if (fp) put(fp, ev.additions, ev.deletions, ev.id, true);
    }
  }

  return [...entries.values()];
}

export type TraceItem = SharedTraceNode<TimelineEventItem>;

export function formatCompactTokens(
  tokens: number | undefined,
  opts?: { omitZero?: boolean; unit?: boolean },
): string {
  const v = Number(tokens) || 0;
  if (opts?.omitZero && v <= 0) return '';
  let text: string;
  if (v >= 1e9) {
    text = `${v >= 1e10 ? Math.round(v / 1e9) : Number((v / 1e9).toFixed(1))}B`;
  } else if (v >= 1e6) {
    text = `${v >= 1e8 ? Math.round(v / 1e6) : Number((v / 1e6).toFixed(1))}M`;
  } else if (v >= 1e3) {
    text = `${v >= 1e5 ? Math.round(v / 1e3) : Number((v / 1e3).toFixed(1))}K`;
  } else {
    text = String(Math.round(v));
  }
  return opts?.unit === false ? text : `${text} tok`;
}

export interface SwarmPlanSummary {
  title: string;
  goal?: { title: string; line?: string };
  tasks?: Record<string, string>;
  threads?: Array<{ id: string; title: string; goal?: string; tasks?: string[] }>;
  boardId?: string;
  supervisorName?: string;
  updatedAt?: string;
}

function swarmStatusPriority(status: string | undefined): number {
  const s = String(status ?? '').toUpperCase();
  if (s === 'WAITING_APPROVAL' || s === 'WAITING_QUESTION' || s === 'NEEDS_ASSISTANCE') return 0;
  if (s === 'RUNNING') return 1;
  if (s === 'FAILED' || s === 'INTERRUPTED') return 2;
  return 3;
}

export function selectSwarmCardRuns(
  runs: RunSummary[],
  plan?: SwarmPlanSummary | null,
): RunSummary[] {
  const planMs = plan?.updatedAt ? Date.parse(plan.updatedAt) : NaN;
  const scoped = plan
    ? runs.filter((r) => {
        if (isActiveStatus(r.status)) return true;
        if (plan.boardId && r.boardId === plan.boardId) return true;
        if (Number.isFinite(planMs) && r.createdAt) {
          const createdMs = Date.parse(r.createdAt);
          if (Number.isFinite(createdMs) && createdMs >= planMs - 120_000) return true;
        }
        return false;
      })
    : runs;

  const byMember = new Map<string, { run: RunSummary; idx: number }>();
  scoped.forEach((run, idx) => {
    const key = (run.memberName || run.role || run.taskId).trim().toLowerCase();
    const prev = byMember.get(key);
    if (!prev) {
      byMember.set(key, { run, idx });
      return;
    }
    const prevActive = isActiveStatus(prev.run.status);
    const nextActive = isActiveStatus(run.status);
    if (nextActive && !prevActive) {
      byMember.set(key, { run, idx });
      return;
    }
    if (nextActive === prevActive) {
      const prevMs = prev.run.createdAt ? Date.parse(prev.run.createdAt) : NaN;
      const nextMs = run.createdAt ? Date.parse(run.createdAt) : NaN;
      if (Number.isFinite(nextMs) && Number.isFinite(prevMs)) {
        if (nextMs >= prevMs) byMember.set(key, { run, idx });
      } else {
        byMember.set(key, { run, idx });
      }
    }
  });

  return [...byMember.values()]
    .sort((a, b) => {
      const pa = swarmStatusPriority(a.run.status);
      const pb = swarmStatusPriority(b.run.status);
      if (pa !== pb) return pa - pb;
      const ta = a.run.createdAt ? Date.parse(a.run.createdAt) : NaN;
      const tb = b.run.createdAt ? Date.parse(b.run.createdAt) : NaN;
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
      return a.idx - b.idx;
    })
    .map((x) => x.run);
}

export function formatSwarmNodeSubtitle(run: RunSummary): {
  primary: string;
  tokensText: string;
  ctaKind: 'approval' | 'question' | 'help' | 'running' | 'failed' | 'done';
} {
  const s = String(run.status ?? '').toUpperCase();
  const tokensText = formatCompactTokens(run.usage?.totalTokens, { omitZero: true });
  const clip = (text: string): string => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > 72 ? `${clean.slice(0, 71).trimEnd()}…` : clean;
  };
  if (s === 'WAITING_APPROVAL') {
    return {
      primary: `Waiting approval · ${run.pendingApproval?.toolName || 'tool'}`,
      tokensText,
      ctaKind: 'approval',
    };
  }
  if (s === 'WAITING_QUESTION') {
    return { primary: 'Waiting for answer', tokensText, ctaKind: 'question' };
  }
  if (s === 'NEEDS_ASSISTANCE') {
    return {
      primary: clip(cleanPreviewText(run.pendingAssistance?.blocker) || 'Needs assistance'),
      tokensText,
      ctaKind: 'help',
    };
  }
  if (s === 'FAILED') {
    return {
      primary: clip(cleanPreviewText(run.error || run.summary) || cleanRunTitle(run) || 'Failed'),
      tokensText,
      ctaKind: 'failed',
    };
  }
  const ctaKind: 'running' | 'done' = s === 'RUNNING' ? 'running' : 'done';
  let primary = '';
  if (run.changedFiles && run.changedFiles.length > 0) {
    const first = formatFilePathParts(run.changedFiles[0]!.path, run.cwd).baseName;
    primary =
      run.changedFiles.length > 1 ? `${first} +${run.changedFiles.length - 1} files` : first;
  } else if (run.summary) {
    primary = clip(cleanPreviewText(run.summary));
  }
  if (!primary) {
    primary = clip(cleanRunTitle(run) || (ctaKind === 'running' ? 'Working…' : 'Completed'));
  }
  return { primary, tokensText, ctaKind };
}

export { classifyMdLink, renderLatexToMathMl, renderMarkdownProse, type ClassifiedMdLink } from './markdown';
