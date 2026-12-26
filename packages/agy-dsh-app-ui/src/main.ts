import './styles.css';
import {
  iconBack,
  iconBranch,
  iconChatBubble,
  iconChevron,
  iconEvent,
  iconExternalFile,
  iconFilter,
  iconFolder,
  iconRefresh,
  iconSearch,
  iconTrash,
  pixelWhaleSvg,
  renderFileBadgeHtml,
} from './icons';
import { McpAppBridge } from './mcp-bridge';
import {
  appendDeptToRoleLabel,
  inlineWhaleSvg,
  pixelWhaleTileHtml,
  resolveWhaleRole,
  whaleKindOf,
} from './whales';
import {
  applyOptimisticModelPolicy,
  buildTraceItems,
  cleanPreviewText,
  cleanRunTitle,
  collectChangedFiles,
  compactTraceItems,
  computeInitialProviderOrder,
  computeLiveActivityHeadline,
  escapeHtml as esc,
  formatBoardMessageDisplay,
  formatBoardTime,
  formatCompactModel,
  formatCompactTokens,
  formatDuration,
  formatFilePathParts,
  formatInlineCollapsedSummary,
  formatRoleKindLabel,
  formatStatusLabel,
  formatSwarmNodeSubtitle,
  isActiveStatus,
  isGlobReadEvent,
  isRedundantPermissionEvent,
  isTerminalTaskStatus,
  normalizeBoardChannel,
  orderModelProviders,
  parseUnifiedDiff,
  parseStructuredEventDetail,
  renderMarkdownProse,
  resolveBoardHierarchyMeta,
  resolveWorkspaceFilePath,
  selectSwarmCardRuns,
  summarizeExploreGroup,
  workspaceShortName,
  type BoardMemberItem,
  type BoardMessageItem,
  type BoardSummaryItem,
  type ChangedFileEntry,
  type FileDiffData,
  type ProjectGroupSummary,
  type RunMemberItem,
  type RunSummary,
  type SessionGroupSummary,
  type SessionModelPolicyEntry,
  type SessionModelsResponse,
  type SwarmPlanSummary,
  type TeamTaskItem,
  type TimelineEventItem,
  type TraceFilter,
  type TraceItem,
} from './utils';

const bridge = new McpAppBridge();
const root = document.getElementById('root')!;

interface FlatMember extends RunMemberItem {
  taskId: string;
  cwd: string;
  durationMs: number;
  lineageRole?: string;
  agyProjectId: string;
  agyProjectName: string;
  agyConversationId: string;
  agyConversationTitle: string;
  subagentConversationId?: string;
  subagentLabel?: string;
}

interface FlatTask extends TeamTaskItem {
  taskId: string;
  cwd: string;
  agyProjectId: string;
  agyProjectName: string;
  agyConversationId: string;
  agyConversationTitle: string;
  subagentConversationId?: string;
  subagentLabel?: string;
}

const state = {
  loading: true,
  mode: 'board' as 'board' | 'task' | 'swarm',
  enteredFromBoard: false,
  enteredFromSwarm: false,
  swarmRootConvId: '',
  swarmPlan: null as SwarmPlanSummary | null,
  swarmRuns: [] as RunSummary[],
  swarmCleared: false,
  swarmInspectTaskId: '',
  swarmShowAll: false,
  boardTab: 'runs' as 'runs' | 'members' | 'models' | 'tasks' | 'board',
  statusFilter: 'ALL' as 'ALL' | 'ACTIVE' | 'COMPLETED' | 'FAILED',
  cwdFilter: '',
  search: '',
  filtersOpen: false,
  collapsed: false,
  groupOpen: true,
  collapsedProjects: new Set<string>(),
  collapsedSessions: new Set<string>(),
  collapsedSubagents: new Set<string>(),
  expandedThoughtIds: new Set<string>(),
  promptOpen: false,
  thoughtCollapsedIds: new Set<string>(),
  traceFilter: 'all' as 'all' | 'edits' | 'commands',
  traceShowAll: false,
  changedFilesOpen: true,
  expandedChangedPaths: new Set<string>(),
  expandedExploreGroups: new Set<string>(),
  expandedThoughtGroups: new Set<string>(),
  expandedEditGroups: new Set<string>(),
  expandedBoardSeqs: new Set<number>(),
  diffsByPath: new Map<string, FileDiffData>(),
  diffPathErrors: new Map<string, string>(),
  loadingPaths: new Set<string>(),
  activeTaskId: '' as string,
  run: undefined as RunSummary | undefined,
  events: [] as TimelineEventItem[],
  lastSeq: -1,
  rev: 0,
  runsList: [] as RunSummary[],
  projects: [] as ProjectGroupSummary[],
  sessions: [] as SessionGroupSummary[],
  boards: [] as BoardSummaryItem[],
  selectedBoardId: '' as string,
  boardChannel: '' as string,
  boardSearch: '' as string,
  boardLoading: false,
  boardMembers: [] as BoardMemberItem[],
  boardMessages: [] as BoardMessageItem[],
  expandedIds: new Set<string>(),
  detailsById: new Map<string, string>(),
  diffsByEventId: new Map<string, FileDiffData>(),
  diffErrors: new Map<string, string>(),
  loadingIds: new Set<string>(),
  selectMode: false,
  selectedTaskIds: new Set<string>(),
  sessionModels: undefined as SessionModelsResponse | undefined,
  modelsScopeConvId: '',
  modelsSearch: '',
  modelsCheckedOnly: false,
  modelsProviderOrder: [] as string[],
  modelsLoading: false,
  modelSaving: false,
  modelError: undefined as string | undefined,
  modelToast: undefined as string | undefined,
  busy: false,
  notice: undefined as string | undefined,
  confirmKind: '' as '' | 'single' | 'selected' | 'completed',
};

const FALLBACK_CATALOG = {
  defaults: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
};

function modelPillHtml(model: string | undefined, effort?: string, provider?: string): string {
  if (!model) return '';
  const compact = formatCompactModel(provider, model, effort);
  if (!compact) return '';
  const rawLabel = `${provider ? `${provider} / ` : ''}${model}${effort ? ` · ${effort}` : ''}`;
  const modelLower = model.toLowerCase();
  const cls = modelLower.includes('pro')
    ? 'ag-meta-pill tag-model-pro'
    : modelLower.includes('flash') || provider === 'deepseek-official'
      ? 'ag-meta-pill tag-model-flash'
      : 'ag-meta-pill tag-model-custom';
  return `<span class="${cls} ag-tabular" title="${esc(rawLabel)}">${esc(compact)}</span>`;
}

function modelKeyOf(m: { provider: string; id: string; modelKey?: string }): string {
  return m.modelKey || `${m.provider}/${m.id}`;
}

function normalizeRoleKey(value: string | undefined): string {
  return String(value ?? '').trim().replace(/^[@-]+/, '').toLowerCase();
}

function isRedundantRole(role: string | undefined, memberName: string | undefined): boolean {
  const r = normalizeRoleKey(role);
  if (!r) return true;
  const m = normalizeRoleKey(memberName);
  return Boolean(m) && r === m;
}

function normalizeProviderKey(value: string | undefined): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function isModelsLocked(): boolean {
  if (state.sessionModels?.locked) return true;
  const convId = state.modelsScopeConvId;
  return state.runsList.some(
    (r) =>
      isActiveStatus(r.status) &&
      (!convId || r.rootConversationId === convId || r.agyConversationId === convId),
  );
}

function applyConversationWidth(width: unknown): void {
  if (width === 'narrow' || width === 'default' || width === 'wide' || width === 'fill') {
    if (document.documentElement.dataset.width !== width) {
      document.documentElement.dataset.width = width;
    }
  }
}

function statusDotClass(status: string | undefined): string {
  const s = String(status ?? '').toUpperCase();
  if (s === 'RUNNING') return 'ag-status-dot running';
  if (s === 'WAITING_APPROVAL' || s === 'WAITING_QUESTION' || s === 'NEEDS_ASSISTANCE' || s === 'WAITING' || s === 'IN_PROGRESS') {
    return 'ag-status-dot waiting';
  }
  if (s === 'FAILED' || s === 'CANCELLED') return 'ag-status-dot failed';
  return 'ag-status-dot completed';
}

function latestThoughtEvent(): TimelineEventItem | undefined {
  for (let i = state.events.length - 1; i >= 0; i -= 1) {
    const ev = state.events[i]!;
    if (ev.kind === 'thought') return ev;
  }
  return undefined;
}

function isThoughtExpanded(ev: TimelineEventItem): boolean {
  if (state.expandedThoughtIds.has(ev.id)) return true;
  if (state.run?.status !== 'RUNNING') return false;
  if (state.thoughtCollapsedIds.has(ev.id)) return false;
  const latest = latestThoughtEvent();
  return Boolean(latest && latest.id === ev.id);
}

function statusPillClass(status: string | undefined): string {
  const s = String(status ?? '').toUpperCase();
  if (s === 'RUNNING') return 'ag-meta-pill tag-running';
  if (s === 'COMPLETED') return 'ag-meta-pill tag-completed';
  if (s === 'WAITING_APPROVAL' || s === 'WAITING_QUESTION' || s === 'WAITING' || s === 'IN_PROGRESS') {
    return 'ag-meta-pill tag-waiting';
  }
  if (s === 'NEEDS_ASSISTANCE') return 'ag-meta-pill tag-help';
  if (s === 'INTERRUPTED') return 'ag-meta-pill tag-interrupted';
  if (s === 'FAILED') return 'ag-meta-pill tag-failed';
  if (s === 'CANCELLED') return 'ag-meta-pill tag-cancelled';
  if (s === 'IDLE' || s === 'PENDING') return 'ag-meta-pill tag-idle';
  return 'ag-meta-pill';
}

function permPillHtml(mode: string | undefined): string {
  if (!mode) return '';
  if (mode === 'read-only') return '<span class="ag-meta-pill perm-read">read-only</span>';
  if (mode === 'workspace-write') return '<span class="ag-meta-pill perm-ws">ws-write</span>';
  if (mode === 'auto') return '<span class="ag-meta-pill perm-auto">auto EXP</span>';
  if (mode === 'danger-full-access') return '<span class="ag-meta-pill perm-full">full-access</span>';
  return `<span class="ag-meta-pill">${esc(mode)}</span>`;
}

function formatAgySubagentLabel(raw?: string): string {
  const label = String(raw ?? '').trim() || 'AGY Subagent';
  return label.replace(/^via\s+subagent\b/i, 'via AGY Subagent').replace(/^subagent\b/i, 'AGY Subagent');
}

function lineagePillHtml(r: RunSummary): string {
  if (!r.lineageRole || r.lineageRole === 'direct') return '';
  return `<span class="ag-meta-pill lineage-tag">${esc(formatAgySubagentLabel(r.lineageLabel || (r.lineageRole === 'swarm-worker' ? 'via swarm' : 'via subagent')))}</span>`;
}

function wtPillHtml(r: RunSummary): string {
  if (!r.worktree?.branch) return '';
  const suffix = r.worktree.status && r.worktree.status !== 'active' ? ` (${r.worktree.status})` : '';
  return `<span class="ag-meta-pill wt-tag" title="${esc(r.worktree.worktreePath || '')}">wt:${esc(r.worktree.branch)}${esc(suffix)}</span>`;
}

function rolePillClass(kind: string | undefined): string {
  const k = String(kind ?? '').toLowerCase();
  if (k === 'executor') return 'ag-meta-pill tag-executor';
  if (k === 'subagent') return 'ag-meta-pill tag-subagent';
  if (k === 'team') return 'ag-meta-pill tag-team';
  return 'ag-meta-pill';
}

function sessionMetaOfRun(r: RunSummary): {
  projectId: string;
  projectName: string;
  convId: string;
  title: string;
  subId?: string;
  subLabel?: string;
} {
  const convId = r.rootConversationId?.trim() || r.agyConversationId?.trim() || 'unassigned';
  const sessObj = state.sessions.find((s) => s.conversationId === convId);
  const title =
    convId === 'unassigned'
      ? 'Other / Standalone Runs'
      : sessObj?.title || r.agyConversationTitle?.trim() || `Session ${convId.slice(0, 8)}`;

  const projectId = r.agyProjectId?.trim() || sessObj?.projectId?.trim() || 'unassigned';
  const projObj = state.projects.find((p) => p.projectId === projectId);
  const projectName =
    projectId === 'unassigned'
      ? 'Other / Unassigned'
      : r.agyProjectName?.trim() || sessObj?.projectName?.trim() || projObj?.projectName || `Project ${projectId.slice(0, 8)}`;

  const subId = r.subagentConversationId?.trim() || (r.agyConversationId && r.agyConversationId !== convId ? r.agyConversationId.trim() : undefined);
  const subLabel = subId
    ? formatAgySubagentLabel(
        r.subagentLabel?.trim() || r.lineageLabel?.trim() || `Subagent (${subId.slice(0, 8)})`,
      )
    : undefined;

  return { projectId, projectName, convId, title, subId, subLabel };
}

interface HierarchySubagentNode<T> {
  key: string;
  subId: string;
  subLabel: string;
  activeCount: number;
  items: T[];
}

interface HierarchySessionNode<T> {
  convId: string;
  title: string;
  activeCount: number;
  items: T[];
  directItems: T[];
  subagents: HierarchySubagentNode<T>[];
}

interface HierarchyProjectNode<T> {
  projectId: string;
  projectName: string;
  activeCount: number;
  items: T[];
  sessions: HierarchySessionNode<T>[];
}

function groupHierarchy<T>(
  items: T[],
  getMeta: (item: T) => {
    projectId: string;
    projectName: string;
    convId: string;
    title: string;
    subId?: string;
    subLabel?: string;
    active: boolean;
  },
): HierarchyProjectNode<T>[] {
  const projMap = new Map<
    string,
    HierarchyProjectNode<T> & {
      sessionMap: Map<string, HierarchySessionNode<T> & { subMap: Map<string, HierarchySubagentNode<T>> }>;
    }
  >();

  for (const item of items) {
    const m = getMeta(item);
    let proj = projMap.get(m.projectId);
    if (!proj) {
      proj = {
        projectId: m.projectId,
        projectName: m.projectName,
        activeCount: 0,
        items: [],
        sessions: [],
        sessionMap: new Map(),
      };
      projMap.set(m.projectId, proj);
    }
    if (m.active) proj.activeCount += 1;
    proj.items.push(item);

    let sess = proj.sessionMap.get(m.convId);
    if (!sess) {
      sess = {
        convId: m.convId,
        title: m.title,
        activeCount: 0,
        items: [],
        directItems: [],
        subagents: [],
        subMap: new Map(),
      };
      proj.sessionMap.set(m.convId, sess);
    }
    if (m.active) sess.activeCount += 1;
    sess.items.push(item);

    if (m.subId && m.subId !== m.convId) {
      const subKey = `${m.convId}::${m.subId}`;
      let sub = sess.subMap.get(m.subId);
      if (!sub) {
        sub = {
          key: subKey,
          subId: m.subId,
          subLabel: m.subLabel || `AGY Subagent (${m.subId.slice(0, 8)})`,
          activeCount: 0,
          items: [],
        };
        sess.subMap.set(m.subId, sub);
      }
      if (m.active) sub.activeCount += 1;
      sub.items.push(item);
    } else {
      sess.directItems.push(item);
    }
  }

  const projOrder = new Map<string, number>();
  state.projects.forEach((p, i) => projOrder.set(p.projectId, i));
  const sessOrder = new Map<string, number>();
  state.sessions.forEach((s, i) => sessOrder.set(s.conversationId, i));

  return [...projMap.values()]
    .map((p) => {
      const sessions: HierarchySessionNode<T>[] = [...p.sessionMap.values()]
        .map((s) => ({
          convId: s.convId,
          title: s.title,
          activeCount: s.activeCount,
          items: s.items,
          directItems: s.directItems,
          subagents: [...s.subMap.values()],
        }))
        .sort((a, b) => {
          if (a.convId === 'unassigned') return 1;
          if (b.convId === 'unassigned') return -1;
          return (sessOrder.get(a.convId) ?? Number.MAX_SAFE_INTEGER) - (sessOrder.get(b.convId) ?? Number.MAX_SAFE_INTEGER);
        });
      return {
        projectId: p.projectId,
        projectName: p.projectName,
        activeCount: p.activeCount,
        items: p.items,
        sessions,
      };
    })
    .sort((a, b) => {
      if (a.projectId === 'unassigned') return 1;
      if (b.projectId === 'unassigned') return -1;
      return (projOrder.get(a.projectId) ?? Number.MAX_SAFE_INTEGER) - (projOrder.get(b.projectId) ?? Number.MAX_SAFE_INTEGER);
    });
}

function flattenBoard(): { members: FlatMember[]; tasks: FlatTask[] } {
  const members: FlatMember[] = [];
  const tasks: FlatTask[] = [];
  for (const r of state.runsList) {
    const meta = sessionMetaOfRun(r);
    const rm: RunMemberItem[] =
      r.members && r.members.length > 0
        ? r.members
        : [
            {
              id: r.dshSessionId || r.taskId,
              name: r.memberName || 'dsh-lead',
              role: r.role,
              kind: 'executor',
              sessionId: r.dshSessionId || '',
              provider: r.provider,
              model: r.model,
              status:
                r.status === 'RUNNING'
                  ? 'running'
                  : r.status === 'WAITING_APPROVAL' || r.status === 'WAITING_QUESTION'
                    ? 'waiting'
                    : r.status === 'COMPLETED'
                      ? 'completed'
                      : 'failed',
              activity: r.summary,
            },
          ];
    for (const m of rm) {
      members.push({
        ...m,
        provider: m.provider || r.provider,
        taskId: r.taskId,
        cwd: r.cwd,
        durationMs: r.durationMs,
        lineageRole: r.lineageRole,
        agyProjectId: meta.projectId,
        agyProjectName: meta.projectName,
        agyConversationId: meta.convId,
        agyConversationTitle: meta.title,
        subagentConversationId: meta.subId,
        subagentLabel: meta.subLabel,
      });
    }
    for (const t of r.teamTasks ?? []) {
      if (t.status === 'deleted') continue;
      tasks.push({
        ...t,
        taskId: r.taskId,
        cwd: r.cwd,
        agyProjectId: meta.projectId,
        agyProjectName: meta.projectName,
        agyConversationId: meta.convId,
        agyConversationTitle: meta.title,
        subagentConversationId: meta.subId,
        subagentLabel: meta.subLabel,
      });
    }
  }
  return { members, tasks };
}

function renderProjectHeader(
  projectId: string,
  projectName: string,
  countText: string,
  activeCount: number,
  groupRuns?: RunSummary[],
): string {
  const expanded = !state.collapsedProjects.has(projectId);
  let groupCheckHtml = '';
  if (state.selectMode && groupRuns) {
    const deletable = groupRuns.filter((r) => !isActiveStatus(r.status));
    const checkedCount = deletable.filter((r) => state.selectedTaskIds.has(r.taskId)).length;
    const allChecked = deletable.length > 0 && checkedCount === deletable.length;
    groupCheckHtml = `<input type="checkbox" class="ag-run-check" data-check-project="${esc(projectId)}" ${allChecked ? 'checked' : ''} ${deletable.length === 0 ? 'disabled' : ''} aria-label="Select project runs" />`;
  }
  return `
    <div class="ag-project-head">
      ${groupCheckHtml}
      <button type="button" class="ag-session-toggle ag-project-toggle" data-action="toggle-project" data-project-id="${esc(projectId)}" aria-expanded="${expanded ? 'true' : 'false'}">
        ${iconChevron(expanded, 12)}
        ${iconFolder(15)}
        <span class="ag-session-title">${esc(projectName)}</span>
        ${activeCount > 0 ? '<span class="ag-status-dot running" aria-hidden="true"></span>' : ''}
        <span class="ag-spacer"></span>
        <span class="ag-session-counts">${esc(countText)}</span>
      </button>
    </div>
  `;
}

function renderSessionHeader(
  convId: string,
  title: string,
  countText: string,
  activeCount: number,
  groupRuns?: RunSummary[],
): string {
  const expanded = !state.collapsedSessions.has(convId);
  const shortId = convId !== 'unassigned' ? convId.slice(0, 8) : '';
  let groupCheckHtml = '';
  if (state.selectMode && groupRuns) {
    const deletable = groupRuns.filter((r) => !isActiveStatus(r.status));
    const checkedCount = deletable.filter((r) => state.selectedTaskIds.has(r.taskId)).length;
    const allChecked = deletable.length > 0 && checkedCount === deletable.length;
    groupCheckHtml = `<input type="checkbox" class="ag-run-check" data-check-session="${esc(convId)}" ${allChecked ? 'checked' : ''} ${deletable.length === 0 ? 'disabled' : ''} aria-label="Select session runs" />`;
  }
  return `
    <div class="ag-session-head">
      ${groupCheckHtml}
      <button type="button" class="ag-session-toggle" data-action="toggle-session" data-session-id="${esc(convId)}" aria-expanded="${expanded ? 'true' : 'false'}">
        ${iconChevron(expanded, 12)}
        ${activeCount > 0 ? '<span class="ag-status-dot running" aria-hidden="true"></span>' : iconChatBubble(13)}
        <span class="ag-session-title">${esc(title)}</span>
        ${shortId ? `<span class="ag-session-id">${esc(shortId)}</span>` : ''}
        <span class="ag-spacer"></span>
        <span class="ag-session-counts">${esc(countText)}</span>
      </button>
    </div>
  `;
}

function renderSubagentHeader(
  subKey: string,
  label: string,
  countText: string,
  activeCount: number,
  groupRuns?: RunSummary[],
): string {
  const expanded = !state.collapsedSubagents.has(subKey);
  let groupCheckHtml = '';
  if (state.selectMode && groupRuns) {
    const deletable = groupRuns.filter((r) => !isActiveStatus(r.status));
    const checkedCount = deletable.filter((r) => state.selectedTaskIds.has(r.taskId)).length;
    const allChecked = deletable.length > 0 && checkedCount === deletable.length;
    groupCheckHtml = `<input type="checkbox" class="ag-run-check" data-check-subagent="${esc(subKey)}" ${allChecked ? 'checked' : ''} ${deletable.length === 0 ? 'disabled' : ''} aria-label="Select subagent runs" />`;
  }
  return `
    <div class="ag-subagent-head">
      ${groupCheckHtml}
      <button type="button" class="ag-session-toggle ag-subagent-toggle" data-action="toggle-subagent" data-subagent-key="${esc(subKey)}" aria-expanded="${expanded ? 'true' : 'false'}">
        ${iconChevron(expanded, 11)}
        ${activeCount > 0 ? '<span class="ag-status-dot running" aria-hidden="true"></span>' : iconBranch(13)}
        <span class="ag-session-title">${esc(label)}</span>
        <span class="ag-spacer"></span>
        <span class="ag-session-counts">${esc(countText)}</span>
      </button>
    </div>
  `;
}

function renderRunRow(item: RunSummary): string {
  const active = isActiveStatus(item.status);
  const checked = state.selectedTaskIds.has(item.taskId);
  const cleanTitle = cleanRunTitle(item);
  const roleRedundant = isRedundantRole(item.role, item.memberName);
  const tokensLabel = formatCompactTokens(item.usage?.totalTokens, {
    omitZero: item.status === 'FAILED' || item.status === 'CANCELLED',
  });
  const rowCls = [
    'ag-run-row',
    state.selectMode && checked ? 'selected' : '',
    state.selectMode && active ? 'is-disabled' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const leading = state.selectMode
    ? `<input type="checkbox" class="ag-run-check" data-check-task="${esc(item.taskId)}" ${checked ? 'checked' : ''} ${active ? 'disabled title="Active runs cannot be deleted"' : ''} aria-label="Select run" />`
    : `<span class="${statusDotClass(item.status)}" aria-hidden="true"></span>`;

  return `
    <div class="${rowCls}" data-action="open-run" data-task-id="${esc(item.taskId)}">
      ${leading}
      <div class="ag-run-body">
        <div class="ag-run-top">
          <span class="ag-run-title${active ? ' ag-shimmer' : ''}" title="${esc(item.title)}">${esc(cleanTitle)}</span>
          <span class="ag-run-time">${esc(formatDuration(item.durationMs))}</span>
        </div>
        <div class="ag-run-meta">
          <span class="${statusPillClass(item.status)}">${esc(formatStatusLabel(item.status))}</span>
          ${permPillHtml(item.permissionMode)}
          ${lineagePillHtml(item)}
          ${wtPillHtml(item)}
          ${item.memberName ? `<span${item.role ? ` title="${esc(item.role)}"` : ''}>@${esc(item.memberName)}</span>` : ''}
          ${item.role && !roleRedundant ? `<span title="${esc(item.role)}">${esc(item.role)}</span>` : ''}
          ${item.teamEnabled ? `<span class="${rolePillClass('team')}">${formatRoleKindLabel('team')}</span>` : ''}
          ${(item.stats?.subagents ?? 0) > 0 ? `<span>${item.stats!.subagents} DSH subagent${item.stats!.subagents === 1 ? '' : 's'}</span>` : ''}
          <span>${esc(workspaceShortName(item.cwd))}</span>
          ${modelPillHtml(item.model, item.reasoningEffort, item.provider)}
          ${tokensLabel ? `<span class="ag-mono ag-tabular">${esc(tokensLabel)}</span>` : ''}
        </div>
      </div>
    </div>
  `;
}

function findChangedFileStats(filePath: string): { additions: number; deletions: number } | undefined {
  const changed = state.run?.changedFiles;
  if (!changed || changed.length === 0) return undefined;
  const parts = formatFilePathParts(filePath, state.run?.cwd);
  const relLow = parts.relPath.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
  const baseLow = parts.baseName.toLowerCase();
  for (const cf of changed) {
    const cfLow = cf.path.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
    if (cfLow === relLow || cfLow === baseLow || cfLow.endsWith(`/${baseLow}`)) {
      return { additions: cf.additions ?? 0, deletions: cf.deletions ?? 0 };
    }
  }
  return undefined;
}

function renderEventLabel(ev: TimelineEventItem): string {
  if (ev.kind === 'analyzed' && ev.filePath) {
    const { baseName, relPath } = formatFilePathParts(ev.filePath, state.run?.cwd);
    return `<span class="ag-row-text"><span class="ag-verb">Analyzed</span>${renderFileBadgeHtml(ev.filePath)}<span class="ag-filename" title="${esc(relPath)}">${esc(baseName)}</span>${ev.lineRange ? `<span class="ag-range">${esc(ev.lineRange)}</span>` : ''}</span>`;
  }
  if (ev.kind === 'edited') {
    const primaryPath = ev.filePath || ev.changedFiles?.[0]?.path || '';
    if (primaryPath) {
      const { baseName, relPath } = formatFilePathParts(primaryPath, state.run?.cwd);
      const loadedDiff = state.diffsByEventId.get(ev.id);
      const fallback = findChangedFileStats(primaryPath);
      const add = ev.additions ?? loadedDiff?.additions ?? fallback?.additions;
      const del = ev.deletions ?? loadedDiff?.deletions ?? fallback?.deletions;
      const delta =
        add !== undefined || del !== undefined
          ? `<span class="ag-diff-stats"><span class="ag-stat-add">+${add ?? 0}</span><span class="ag-stat-del">-${del ?? 0}</span></span>`
          : '';
      const extraFiles =
        Array.isArray(ev.changedFiles) && ev.changedFiles.length > 1
          ? `<span class="ag-multi-files">+ ${ev.changedFiles.length - 1} file${ev.changedFiles.length === 2 ? '' : 's'}</span>`
          : '';
      return `<span class="ag-row-text"><span class="ag-verb">Edited</span>${renderFileBadgeHtml(primaryPath)}<span class="ag-filename" title="${esc(relPath)}">${esc(baseName)}</span>${extraFiles}${delta}</span>`;
    }
  }
  if (ev.kind === 'ran' && ev.command) {
    return `<span class="ag-row-text"><span class="ag-verb">Ran</span><code class="ag-cmd-pill" title="${esc(ev.command)}">${esc(ev.command)}</code></span>`;
  }
  if (ev.kind === 'ran') {
    const cmd = ev.title || '(command)';
    return `<span class="ag-row-text"><span class="ag-verb">Ran</span><code class="ag-cmd-pill" title="${esc(cmd)}">${esc(cmd)}</code></span>`;
  }
  return `<span class="ag-row-text"><span class="ag-target">${esc(ev.title)}</span></span>`;
}

function renderDiffBox(ev: TimelineEventItem): string {
  if (state.loadingIds.has(ev.id)) {
    return `<div class="ag-detail-box">Loading diff…</div>`;
  }
  const err = state.diffErrors.get(ev.id);
  if (err) return `<div class="ag-detail-box ag-error-text">${esc(err)}</div>`;
  const diff = state.diffsByEventId.get(ev.id);
  if (!diff || !diff.diff.trim()) {
    return `<div class="ag-detail-box">No diff lines recorded for this file.</div>`;
  }
  const lines = parseUnifiedDiff(diff.diff)
    .map((ln) => `<div class="ag-diff-line ag-diff-${ln.type}">${esc(ln.text || ' ')}</div>`)
    .join('');
  return `
    <div class="ag-diff-box">
      <div class="ag-diff-header">
        <span class="ag-mono">${esc(diff.filePath)} <span class="ag-stat-add">+${diff.additions}</span> <span class="ag-stat-del">-${diff.deletions}</span></span>
        ${ev.filePath || ev.changedFiles?.[0]?.path ? `<button type="button" class="ag-ghost-btn sm" data-action="open-file" data-file="${esc(ev.filePath || ev.changedFiles?.[0]?.path || '')}">${iconExternalFile(12)}<span>Open file</span></button>` : ''}
      </div>
      <div class="ag-diff-lines">${lines}</div>
    </div>
  `;
}

function renderStructuredDetailHtml(rawDetail: string, ev: TimelineEventItem): string {
  const parsed = parseStructuredEventDetail(rawDetail, ev);
  if (!parsed.structured) {
    return `<div class="ag-detail-box">${esc(rawDetail)}</div>`;
  }
  const parts: string[] = [];
  if (parsed.capsule) {
    const label = ev.toolName || ev.kind || 'tool';
    parts.push(
      `<div class="ag-detail-capsule"><span class="ag-detail-capsule-label">${esc(label)}</span><span class="ag-detail-capsule-cmd">${esc(parsed.capsule)}</span></div>`,
    );
  }
  if (parsed.args && parsed.args.trim()) {
    const openAttr = parsed.output || parsed.stderr ? '' : ' open';
    parts.push(
      `<details class="ag-detail-sec"${openAttr}><summary>Arguments</summary><pre class="ag-detail-pre">${esc(parsed.args)}</pre></details>`,
    );
  }
  let outputText = parsed.output ?? '';
  if (
    !parsed.args &&
    !outputText &&
    !parsed.stderr &&
    rawDetail.trim() &&
    rawDetail !== '(no detail)'
  ) {
    outputText = rawDetail;
  }
  if (outputText.trim()) {
    parts.push(
      `<details class="ag-detail-sec" open><summary>Output</summary><pre class="ag-detail-pre">${esc(outputText)}</pre></details>`,
    );
  }
  if (parsed.stderr && parsed.stderr.trim()) {
    parts.push(
      `<details class="ag-detail-sec" open><summary>Stderr</summary><pre class="ag-detail-pre is-err">${esc(parsed.stderr)}</pre></details>`,
    );
  }
  if (parts.length === 0) {
    return `<div class="ag-detail-box">${esc(rawDetail)}</div>`;
  }
  return `<div class="ag-detail-struct">${parts.join('')}</div>`;
}

function renderStepRow(ev: TimelineEventItem): string {
  const expanded = state.expandedIds.has(ev.id);
  const primaryPath = ev.kind === 'edited' ? ev.filePath || ev.changedFiles?.[0]?.path || '' : ev.filePath || '';
  const expandable = ev.kind === 'edited' || ev.hasDetail;
  const detailHtml = !expanded
    ? ''
    : ev.kind === 'edited' && primaryPath
      ? renderDiffBox(ev)
      : state.loadingIds.has(ev.id)
        ? `<div class="ag-detail-box">Loading…</div>`
        : renderStructuredDetailHtml(state.detailsById.get(ev.id) ?? '(no detail)', ev);
  const showLeadIcon = ev.kind !== 'analyzed' && ev.kind !== 'edited';
  const mainOpen = expandable
    ? `<button type="button" class="ag-tl-main" data-action="toggle-event" data-event-id="${esc(ev.id)}" aria-expanded="${expanded ? 'true' : 'false'}">`
    : `<div class="ag-tl-main ag-tl-static">`;
  const mainClose = expandable ? '</button>' : '</div>';
  return `
    <div class="ag-tl-row ag-tl-${esc(ev.kind)}${ev.status === 'error' ? ' is-error' : ''}${expanded ? ' is-open' : ''}">
      <div class="ag-tl-head">
        ${mainOpen}
          ${showLeadIcon ? `<span class="ag-row-icon">${iconEvent(ev.kind)}</span>` : ''}
          ${renderEventLabel(ev)}
          ${expandable ? iconChevron(expanded) : ''}
        ${mainClose}
        <div class="ag-tl-actions">
          ${ev.approvalState ? `<span class="ag-meta-pill">${esc(formatStatusLabel(ev.approvalState))}</span>` : ''}
          ${primaryPath ? `<button type="button" class="ag-icon-btn ag-open-file-btn" data-action="open-file" data-file="${esc(primaryPath)}" title="Open in Antigravity fileView">${iconExternalFile()}</button>` : ''}
        </div>
      </div>
      ${detailHtml}
    </div>
  `;
}

function renderAnalyzedRow(ev: TimelineEventItem, nested: boolean): string {
  const isGlob = isGlobReadEvent(ev);
  const expanded = state.expandedIds.has(ev.id);
  if (isGlob) {
    const detailHtml = !expanded
      ? ''
      : state.loadingIds.has(ev.id)
        ? `<div class="ag-detail-box">Loading…</div>`
        : renderStructuredDetailHtml(state.detailsById.get(ev.id) ?? '(no detail)', ev);
    const label = `<span class="ag-row-text"><span class="ag-target ag-tl-glob-label">Listed workspace files</span></span>`;
    const main = ev.hasDetail
      ? `<button type="button" class="ag-tl-main" data-action="toggle-event" data-event-id="${esc(ev.id)}" aria-expanded="${expanded ? 'true' : 'false'}">${label}${iconChevron(expanded)}</button>`
      : `<div class="ag-tl-main ag-tl-static">${label}</div>`;
    return `
      <div class="ag-tl-row ag-tl-analyzed ag-tl-glob${nested ? ' is-nested' : ''}${expanded ? ' is-open' : ''}">
        <div class="ag-tl-head">${main}</div>
        ${detailHtml}
      </div>
    `;
  }
  const { baseName, relPath } = formatFilePathParts(ev.filePath || '', state.run?.cwd);
  const label = ev.filePath
    ? `<span class="ag-row-text"><span class="ag-verb">Analyzed</span>${renderFileBadgeHtml(ev.filePath)}<span class="ag-filename" title="${esc(relPath)}">${esc(baseName)}</span>${ev.lineRange ? `<span class="ag-range">${esc(ev.lineRange)}</span>` : ''}</span>`
    : `<span class="ag-row-text"><span class="ag-verb">Analyzed</span><span class="ag-target">${esc(ev.title || '')}</span></span>`;
  const main = ev.filePath
    ? `<button type="button" class="ag-tl-main" data-action="open-file" data-file="${esc(ev.filePath)}" title="Open in Antigravity fileView">${label}</button>`
    : `<div class="ag-tl-main ag-tl-static">${label}</div>`;
  return `
    <div class="ag-tl-row ag-tl-analyzed${nested ? ' is-nested' : ''}${ev.status === 'error' ? ' is-error' : ''}">
      <div class="ag-tl-head">
        ${main}
        <div class="ag-tl-actions">
          ${ev.filePath ? `<button type="button" class="ag-icon-btn ag-open-file-btn" data-action="open-file" data-file="${esc(ev.filePath)}" title="Open in Antigravity fileView">${iconExternalFile()}</button>` : ''}
        </div>
      </div>
    </div>
  `;
}

function renderThoughtRow(ev: TimelineEventItem): string {
  const expanded = isThoughtExpanded(ev);
  const cached = state.detailsById.get(ev.id) ?? ev.detail ?? ev.subtitle ?? '';
  const previewRaw = ev.subtitle || cached || ev.detail || '';
  const preview = cleanPreviewText(previewRaw);
  const loading = state.loadingIds.has(ev.id);
  const bodyHtml = !expanded
    ? ''
    : `<div class="ag-tl-prose ag-thought-body">${loading ? '<p>Loading thought…</p>' : renderMarkdownProse(cached || '(no reasoning text recorded)')}</div>`;
  return `
    <div class="ag-tl-row ag-tl-thought${expanded ? ' is-open' : ''}">
      <div class="ag-tl-head">
        <button type="button" class="ag-tl-main ag-tl-thought-toggle${!expanded && preview ? ' has-preview' : ''}" data-action="toggle-thought" data-event-id="${esc(ev.id)}" aria-expanded="${expanded ? 'true' : 'false'}">
          <span class="ag-tl-text">
            <span class="ag-tl-thought-label">${esc(ev.title || 'Thought')}</span>
            ${!expanded && preview ? `<span class="ag-tl-preview">${esc(preview)}</span>` : ''}
          </span>
          ${iconChevron(expanded)}
        </button>
      </div>
      ${bodyHtml}
    </div>
  `;
}

function promptBlockHtml(id: string | undefined, title: string, body: string, open: boolean): string {
  const action = id
    ? ` data-action="toggle-event" data-event-id="${esc(id)}"`
    : ' data-action="toggle-prompt"';
  const previewText = cleanPreviewText(body);
  const previewHtml =
    !open && previewText ? `<span class="ag-prompt-preview">${esc(previewText)}</span>` : '';
  return `<div class="ag-prompt-block${open ? ' is-open' : ''}">
    <button type="button" class="ag-prompt-toggle"${action} aria-expanded="${open ? 'true' : 'false'}">
      <span class="ag-prompt-icon" aria-hidden="true">${iconChatBubble(13)}</span>
      <span class="ag-prompt-title">${esc(title)}</span>
      ${previewHtml}
      <span class="ag-prompt-chevron${open ? ' is-open' : ''}" aria-hidden="true">${iconChevron(open)}</span>
    </button>
    ${open ? `<div class="ag-prompt-body">${renderMarkdownProse(body)}</div>` : ''}
  </div>`;
}

function renderChangedFileDiff(entry: ChangedFileEntry): string {
  const key = entry.relPath;
  if (state.loadingPaths.has(key)) {
    return `<div class="ag-changed-diff"><div class="ag-detail-box">Loading diff…</div></div>`;
  }
  const err = state.diffPathErrors.get(key);
  if (err) {
    return `<div class="ag-changed-diff"><div class="ag-detail-box ag-error-text">${esc(err)}</div></div>`;
  }
  const diff = state.diffsByPath.get(key);
  if (!diff || !diff.diff.trim()) {
    return `<div class="ag-changed-diff"><div class="ag-detail-box">No diff lines recorded for this file.</div></div>`;
  }
  const lines = parseUnifiedDiff(diff.diff)
    .map((ln) => `<div class="ag-diff-line ag-diff-${ln.type}">${esc(ln.text || ' ')}</div>`)
    .join('');
  return `<div class="ag-changed-diff">
    <div class="ag-diff-header">
      <span class="ag-mono">${esc(diff.filePath)} <span class="ag-stat-add">+${diff.additions}</span> <span class="ag-stat-del">-${diff.deletions}</span></span>
      <button type="button" class="ag-ghost-btn sm" data-action="open-file" data-file="${esc(entry.filePath)}">${iconExternalFile(12)}<span>Open file</span></button>
    </div>
    <div class="ag-diff-lines">${lines}</div>
  </div>`;
}

function renderChangedFilesDrawer(entries: ChangedFileEntry[]): string {
  if (entries.length === 0) return '';
  const totalAdd = entries.reduce((acc, e) => acc + (e.additions || 0), 0);
  const totalDel = entries.reduce((acc, e) => acc + (e.deletions || 0), 0);
  const open = state.changedFilesOpen;
  const rows = entries
    .map((entry) => {
      const expanded = state.expandedChangedPaths.has(entry.relPath);
      return `<div class="ag-changed-item${expanded ? ' is-open' : ''}">
        <button type="button" class="ag-changed-row" data-action="toggle-changed-file" data-path="${esc(entry.relPath)}" aria-expanded="${expanded ? 'true' : 'false'}">
          ${renderFileBadgeHtml(entry.filePath)}
          <span class="ag-changed-name">${esc(entry.baseName)}</span>
          ${entry.relPath && entry.relPath !== entry.baseName ? `<span class="ag-changed-path">${esc(entry.relPath)}</span>` : ''}
          <span class="ag-changed-stats ag-mono"><span class="ag-stat-add">+${entry.additions}</span> <span class="ag-stat-del">-${entry.deletions}</span></span>
        </button>
        ${expanded ? renderChangedFileDiff(entry) : ''}
      </div>`;
    })
    .join('');
  return `<section class="ag-changed-card">
    <button type="button" class="ag-changed-head" data-action="toggle-changed" aria-expanded="${open ? 'true' : 'false'}">
      <span class="ag-changed-title">Changed ${entries.length} file${entries.length === 1 ? '' : 's'}</span>
      <span class="ag-changed-totals ag-mono"><span class="ag-stat-add">+${totalAdd}</span> <span class="ag-stat-del">-${totalDel}</span></span>
      <span class="ag-changed-chev${open ? ' is-open' : ''}" aria-hidden="true">${iconChevron(open)}</span>
    </button>
    ${open ? `<div class="ag-changed-list">${rows}</div>` : ''}
  </section>`;
}

function renderTraceItemsHtml(items: TraceItem[]): string {
  const out: string[] = [];
  for (const item of items) {
    if (item.type === 'explore-group') {
      const open = state.expandedExploreGroups.has(item.id);
      const readEvents = item.events.filter((ev) => ev.kind !== 'thought');
      const thoughtEvents = item.events.filter((ev) => ev.kind === 'thought');
      const summary = summarizeExploreGroup(item.events, state.run?.cwd);
      const count = summary.uniqueFileCount;
      const preview = summary.preview;
      const tooltip = summary.tooltip || preview;
      out.push(`<div class="ag-tl-row ag-tl-explore${open ? ' is-open' : ''}">
        <div class="ag-tl-head">
          <button type="button" class="ag-tl-main${!open && preview ? ' has-preview' : ''}" data-action="toggle-explore-group" data-group-id="${esc(item.id)}" aria-expanded="${open ? 'true' : 'false'}">
            <span class="ag-row-text"><span class="ag-verb">Explored</span><span class="ag-target">${count} file${count === 1 ? '' : 's'}</span></span>
            ${preview ? `<span class="ag-tl-preview" title="${esc(tooltip)}">${esc(preview)}</span>` : ''}
            ${iconChevron(open)}
          </button>
        </div>
        ${open ? `<div class="ag-tl-subrows">${readEvents.map((ev) => renderAnalyzedRow(ev, true)).join('')}${thoughtEvents.map((ev) => renderThoughtRow(ev)).join('')}</div>` : ''}
      </div>`);
    } else if (item.type === 'thought-group') {
      const open = state.expandedThoughtGroups.has(item.id);
      const secs = Math.max(1, Math.round(item.totalDurationMs / 1000));
      out.push(`<div class="ag-tl-row ag-tl-thought ag-tl-thought-group${open ? ' is-open' : ''}">
        <div class="ag-tl-head">
          <button type="button" class="ag-tl-main ag-tl-thought-toggle" data-action="toggle-thought-group" data-group-id="${esc(item.id)}" aria-expanded="${open ? 'true' : 'false'}">
            <span class="ag-tl-thought-label">Thought · ${item.count} quick notes (${secs}s)</span>
            ${iconChevron(open)}
          </button>
        </div>
        ${open ? `<div class="ag-tl-subrows">${item.events.map((ev) => renderThoughtRow(ev)).join('')}</div>` : ''}
      </div>`);
    } else if (item.type === 'edit-group') {
      const open = state.expandedEditGroups.has(item.id);
      const parts = formatFilePathParts(item.filePath, state.run?.cwd);
      out.push(`<div class="ag-tl-row ag-tl-edit-group${open ? ' is-open' : ''}">
        <div class="ag-tl-head">
          <button type="button" class="ag-tl-main" data-action="toggle-edit-group" data-group-id="${esc(item.id)}" aria-expanded="${open ? 'true' : 'false'}">
            <span class="ag-row-text"><span class="ag-verb">Edited</span>${renderFileBadgeHtml(item.filePath)}<span class="ag-target" title="${esc(parts.relPath)}">${esc(parts.baseName)}</span><span class="ag-tl-range ag-mono">×${item.editCount}</span><span class="ag-diff-stats ag-mono"><span class="ag-stat-add">+${item.additions}</span><span class="ag-stat-del">-${item.deletions}</span></span></span>
            ${iconChevron(open)}
          </button>
        </div>
        ${open ? `<div class="ag-tl-subrows">${item.events.map((ev) => (ev.kind === 'thought' ? renderThoughtRow(ev) : ev.kind === 'analyzed' ? renderAnalyzedRow(ev, true) : renderStepRow(ev))).join('')}</div>` : ''}
      </div>`);
    } else if (item.type === 'collapsed-middle') {
      out.push(`<div class="ag-tl-row ag-tl-mid">
        <button type="button" class="ag-tl-mid-btn" data-action="expand-trace-middle">Show ${item.count} intermediate step${item.count === 1 ? '' : 's'}</button>
      </div>`);
    } else if (item.type === 'thought') {
      out.push(renderThoughtRow(item.ev));
    } else if (item.type === 'prompt') {
      out.push(`<div class="ag-tl-row ag-tl-prompt">${promptBlockHtml(item.ev.id, item.ev.title || 'Message from Parent Agent', state.detailsById.get(item.ev.id) ?? item.ev.detail ?? item.ev.subtitle ?? '', state.expandedThoughtIds.has(item.ev.id))}</div>`);
    } else {
      const ev = item.ev;
      if (ev.kind === 'analyzed') {
        out.push(renderAnalyzedRow(ev, false));
      } else {
        out.push(renderStepRow(ev));
      }
    }
  }
  return out.join('');
}

function getFilteredRuns(): RunSummary[] {
  const q = state.search.trim().toLowerCase();
  return state.runsList.filter((r) => {
    if (state.cwdFilter && r.cwd !== state.cwdFilter) return false;
    if (state.statusFilter === 'ACTIVE' && !isActiveStatus(r.status)) return false;
    if (state.statusFilter === 'COMPLETED' && r.status !== 'COMPLETED') return false;
    if (state.statusFilter === 'FAILED' && r.status !== 'FAILED' && r.status !== 'CANCELLED' && r.status !== 'INTERRUPTED') return false;
    if (q) {
      const hay = `${r.title} ${r.memberName || ''} ${r.role || ''} ${r.cwd} ${r.model || ''} ${r.permissionMode || ''} ${r.agyConversationTitle || ''} ${r.agyProjectName || ''} ${r.subagentLabel || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const STAR_FILLED =
  '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1.6 9.9 5.5l4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.6Z"/></svg>';
const STAR_OUTLINE =
  '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.9 9.8 5.6l4.1.6-3 2.9.7 4.1L8 11.3l-3.6 1.9.7-4.1-3-2.9 4.1-.6L8 1.9Z"/></svg>';

function renderModelsTab(): string {
  const sm = state.sessionModels;
  if (!sm || !Array.isArray(sm.providers)) {
    return state.modelError && !state.modelsLoading
      ? `<div class="ag-models-empty"><div class="ag-models-empty-title">Models unavailable</div><div class="ag-models-hint">${esc(state.modelError)}</div><button type="button" class="ag-ghost-btn sm" data-action="models-refresh">Retry</button></div>`
      : `<div class="ag-models-empty"><div class="ag-models-empty-title">Loading models…</div><div class="ag-models-hint">Scanning official DeepSeek &amp; local DSH channels.</div></div>`;
  }

  const locked = isModelsLocked();
  const policyModels = Array.isArray(sm.policy?.models) ? sm.policy.models : [];
  const policyByKey = new Map(
    policyModels.map((m): [string, SessionModelPolicyEntry] => [m.modelKey, m]),
  );
  const allModels = Array.isArray(sm.models) ? sm.models : [];
  const defaultKey = sm.policy?.defaultModelKey || sm.defaults?.modelKey || policyModels[0]?.modelKey || '';
  const q = state.modelsSearch.trim().toLowerCase();

  const filteredProviders = sm.providers
    .map((prov) => {
      const models = (prov.models || []).filter((m) => {
        if (state.modelsCheckedOnly && !policyByKey.has(modelKeyOf(m))) return false;
        if (!q) return true;
        return `${prov.provider} ${prov.displayName || ''} ${prov.source} ${m.id} ${m.name} ${m.api || ''}`
          .toLowerCase()
          .includes(q);
      });
      return { ...prov, models };
    })
    .filter((prov) => prov.models.length > 0);

  if (state.modelsProviderOrder.length === 0 && sm.providers.length > 0) {
    state.modelsProviderOrder = computeInitialProviderOrder(sm.providers, new Set(policyByKey.keys()));
  }
  const orderedProviders = orderModelProviders(filteredProviders, state.modelsProviderOrder);

  const sourceHint =
    sm.scope === 'global'
      ? '全局默认池'
      : sm.policySource === 'session'
        ? '当前 Session 独立模型池'
        : sm.policySource === 'global-default'
          ? '继承全局默认（修改仅影响本 Session）'
          : '内置默认（修改仅影响本 Session）';

  const scopeOptions = state.sessions
    .filter((s) => s.conversationId !== 'unassigned')
    .map(
      (s) =>
        `<option value="${esc(s.conversationId)}"${s.conversationId === state.modelsScopeConvId ? ' selected' : ''}>${esc(s.title)} (${esc(s.conversationId.slice(0, 8))})${s.activeCount > 0 ? ' · running' : ''}</option>`,
    )
    .join('');

  const providerCards =
    orderedProviders.length === 0
      ? `<div class="ag-models-empty"><div class="ag-models-empty-title">No matching models</div><div class="ag-models-hint">Try a different keyword or click Refresh.</div></div>`
      : orderedProviders
          .map((prov) => {
            const ready = prov.keyStatus === 'ready';
            const keyStatusHtml = ready
              ? '<span class="ag-key-ready-inline">Ready</span>'
              : `<span class="ag-key-pill missing" title="请在 DSH 配置密钥 ${esc(prov.apiKeyEnv || '')}">key=missing${prov.apiKeyEnv ? ` · ${esc(prov.apiKeyEnv)}` : ''}</span>`;
            const provName = prov.displayName?.trim() || prov.provider;
            const showProviderId =
              normalizeProviderKey(provName) !== normalizeProviderKey(prov.provider);
            const modelRows = prov.models
              .map((m) => {
                const mKey = modelKeyOf(m);
                const checked = policyByKey.has(mKey);
                const entry = policyByKey.get(mKey);
                const isDefault = mKey === defaultKey;
                const rowReady = m.keyStatus !== 'missing';
                const canToggle = !locked && rowReady;
                const canEdit = checked && !locked;
                const ctxK = Math.round((m.contextWindow || 1000000) / 1024);
                const outK = Math.round((m.defaultMaxTokens || 128000) / 1000);
                const efforts = m.reasoning?.efforts || [];
                const curEffort = entry?.reasoningEffort || m.reasoning?.defaultEffort || 'high';
                const starSvg = isDefault ? STAR_FILLED : STAR_OUTLINE;
                const effortControl =
                  m.supportsReasoning === false
                    ? '<span class="ag-effort-na" title="non-reasoning" aria-label="non-reasoning">—</span>'
                    : `<select class="ag-effort-select" data-effort-model="${esc(mKey)}" ${canEdit ? '' : 'disabled'} aria-label="Thinking effort for ${esc(mKey)}">${efforts
                        .map(
                          (ef) =>
                            `<option value="${esc(ef.id)}"${ef.id === curEffort ? ' selected' : ''}>${esc(ef.id)}</option>`,
                        )
                        .join('')}</select>`;
                const visionBadge = m.supportsMultimodal
                  ? '<span class="ag-vision-badge">Vision</span>'
                  : '';
                const missingWarn = rowReady
                  ? ''
                  : '<span class="ag-spec-chip warn">需在 DSH 配置密钥</span>';
                return `<div class="ag-model-row${isDefault ? ' is-default' : ''}${rowReady ? '' : ' is-missing-key'}" data-model-key="${esc(mKey)}"${m.api ? ` title="${esc(m.api)}"` : ''}><label class="ag-model-left"><input type="checkbox" class="ag-model-check" data-toggle-model="${esc(mKey)}" ${checked ? 'checked' : ''} ${canToggle ? '' : 'disabled'}><div class="ag-model-info"><div class="ag-model-name-row"><span class="ag-model-name">${esc(m.name)}</span><span class="ag-model-id">${esc(m.id)}</span>${visionBadge}</div><div class="ag-model-spec-row"><span class="ag-model-spec-line">${ctxK}K ctx · ${outK}K out</span>${missingWarn}</div></div></label><div class="ag-model-right">${effortControl}<button type="button" class="ag-star-btn${isDefault ? ' is-default' : ''}" data-action="models-set-default" data-model-key="${esc(mKey)}" ${canEdit ? '' : 'disabled'} title="${isDefault ? '当前默认首选模型' : '设为本 Session 默认首选'}" aria-label="Set default model">${starSvg}</button></div></div>`;
              })
              .join('');
            return `<section class="ag-provider-card${ready ? '' : ' is-missing-key'}" data-provider="${esc(prov.provider)}"><div class="ag-provider-head"><div class="ag-provider-title" title="${esc(prov.source)}"><span class="ag-provider-name">${esc(provName)}</span>${showProviderId ? `<span class="ag-provider-id">${esc(prov.provider)}</span>` : ''}</div><div>${keyStatusHtml}</div></div><div class="ag-provider-models">${modelRows}</div></section>`;
          })
          .join('');

  const lockBanner = locked
    ? `<div class="ag-models-lock-banner"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg><span>有任务运行中，完成后可修改（当前共 ${sm.activeCount || state.runsList.filter((r) => isActiveStatus(r.status)).length} 个活跃任务）</span></div>`
    : '';

  return `${lockBanner}<div class="ag-models-toolbar"><div class="ag-models-toolbar-left"><span class="ag-select"><select id="ag-models-scope" aria-label="Model pool scope"><option value="">Global Default (新会话默认池)</option>${scopeOptions}</select></span><label class="ag-models-search">${iconSearch(14)}<input id="ag-models-search" type="search" value="${esc(state.modelsSearch)}" placeholder="筛选渠道 / 模型..." aria-label="Search models" autocomplete="off"></label><button type="button" class="ag-checked-toggle${state.modelsCheckedOnly ? ' active' : ''}" data-action="models-toggle-checked" aria-pressed="${state.modelsCheckedOnly ? 'true' : 'false'}">仅看已勾选 (${policyModels.length})</button><span class="ag-models-summary">${esc(sourceHint)} · 已勾选 <strong>${policyModels.length}</strong> / ${allModels.length}</span></div><div class="ag-models-actions"><button type="button" class="ag-ghost-btn sm" data-action="models-refresh">刷新渠道</button>${state.modelsScopeConvId !== '' ? `<button type="button" class="ag-ghost-btn sm" data-action="models-save-global" ${locked || policyModels.length === 0 ? 'disabled' : ''} title="将当前勾选的组合与默认项保存为新开 Session 的全局默认">设为新会话默认</button>` : ''}</div></div><div class="ag-models-toast${state.modelToast ? '' : ' hidden'}">${esc(state.modelToast || '')}</div>${state.modelError ? `<div class="ag-models-err">${esc(state.modelError)}</div>` : ''}<div class="ag-models-providers">${providerCards}</div>`;
}

function renderBoard(): string {
  const { members, tasks } = flattenBoard();
  if (state.boardTab === 'tasks' && tasks.length === 0) {
    state.boardTab = 'runs';
  }
  if (state.boardTab === 'board' && state.boards.length === 0) {
    state.boardTab = 'runs';
  }

  if (state.boardTab !== 'models' && state.runsList.length === 0 && state.boards.length === 0 && !state.cwdFilter && !state.search && state.statusFilter === 'ALL') {
    return `
      <section class="ag-empty" data-testid="dsh-empty-state">
        <div class="ag-empty-card">
          ${pixelWhaleSvg(56)}
          <h2 class="ag-empty-title">No collaborative DSH runs yet</h2>
          <p class="ag-empty-body">Delegate a coding or team task to local <code>dsh</code> from chat to inspect live sessions, members, tasks, and diffs here.</p>
          ${state.notice ? `<div class="ag-notice ag-error-text">${esc(state.notice)}</div>` : ''}
          <p class="ag-empty-hint"><span class="ag-live-dot" aria-hidden="true"></span>Watching for DSH runs</p>
          <div style="display:flex;gap:8px;justify-content:center">
            <button type="button" class="ag-ghost-btn sm" data-action="board-tab" data-tab="models">Configure Models</button>
            <button type="button" class="ag-ghost-btn sm" data-action="refresh-board" ${state.busy ? 'disabled' : ''}>Refresh</button>
          </div>
        </div>
      </section>
    `;
  }

  const workspaces = [...new Set(state.runsList.map((r) => r.cwd).filter(Boolean))];
  const filteredRuns = getFilteredRuns();
  const hasCompleted = state.runsList.some((r) => !isActiveStatus(r.status));
  const filterActive = Boolean(state.cwdFilter) || state.statusFilter !== 'ALL';

  let selectBarHtml = '';
  if (state.boardTab === 'runs' && state.selectMode && state.runsList.length > 0) {
    const visibleDeletable = filteredRuns.filter((r) => !isActiveStatus(r.status));
    const allDeletable = state.runsList.filter((r) => !isActiveStatus(r.status));
    const selVisCount = visibleDeletable.filter((r) => state.selectedTaskIds.has(r.taskId)).length;
    const allChecked = visibleDeletable.length > 0 && selVisCount === visibleDeletable.length;
    const totalSel = state.selectedTaskIds.size;

    const actionsHtml =
      state.confirmKind === 'selected'
        ? `<span class="ag-confirm-group"><span class="ag-confirm-label">Delete ${totalSel} run${totalSel === 1 ? '' : 's'}?</span><button type="button" class="ag-btn-solid-danger" data-action="confirm-delete-selected">Confirm</button><button type="button" class="ag-ghost-btn sm" data-action="cancel-confirm">Cancel</button></span>`
        : state.confirmKind === 'completed'
          ? `<span class="ag-confirm-group"><span class="ag-confirm-label">Clean ${allDeletable.length} completed?</span><button type="button" class="ag-btn-solid-danger" data-action="confirm-clean">Confirm</button><button type="button" class="ag-ghost-btn sm" data-action="cancel-confirm">Cancel</button></span>`
          : `<div class="ag-select-actions">
              <button type="button" class="ag-btn-solid-danger" data-action="ask-delete-selected" ${totalSel === 0 ? 'disabled' : ''}>Delete selected (${totalSel})</button>
              ${allDeletable.length > 0 ? `<button type="button" class="ag-ghost-btn sm danger" data-action="ask-clean">Clean all completed</button>` : ''}
              <button type="button" class="ag-ghost-btn sm" data-action="exit-select">Done</button>
            </div>`;

    selectBarHtml = `
      <div class="ag-select-bar" role="region" aria-label="Bulk delete actions">
        <label class="ag-select-all-label">
          <input id="ag-select-all" type="checkbox" class="ag-run-check" ${allChecked ? 'checked' : ''} ${visibleDeletable.length === 0 ? 'disabled' : ''} />
          <span>${totalSel} selected</span>
        </label>
        <span class="ag-spacer"></span>
        ${actionsHtml}
      </div>
    `;
  }

  let bodyHtml = '';
  if (state.boardTab === 'runs') {
    const projectTree = groupHierarchy(filteredRuns, (r) => {
      const m = sessionMetaOfRun(r);
      return { ...m, active: isActiveStatus(r.status) };
    });

    const groupsHtml =
      filteredRuns.length === 0
        ? `<div class="ag-notice" style="text-align:center;padding:36px 12px">No matching collaborative DSH runs.</div>`
        : `<div class="ag-projects-stack">${projectTree
            .map((p) => {
              const pOpen = !state.collapsedProjects.has(p.projectId);
              const pCount = `${p.sessions.length} session${p.sessions.length === 1 ? '' : 's'} · ${p.items.length} run${p.items.length === 1 ? '' : 's'}`;
              const sessionsHtml = p.sessions
                .map((s) => {
                  const sOpen = !state.collapsedSessions.has(s.convId);
                  const memberCount = s.items.reduce(
                    (acc, r) => acc + Math.max(1, r.members?.length ?? 1),
                    0,
                  );
                  const sCount = `${s.items.length} run${s.items.length === 1 ? '' : 's'} · ${memberCount} member${memberCount === 1 ? '' : 's'}`;
                  const directHtml =
                    s.directItems.length > 0
                      ? `<div class="ag-runs-list">${s.directItems.map(renderRunRow).join('')}</div>`
                      : '';
                  const subagentsHtml = s.subagents
                    .map((sub) => {
                      const subOpen = !state.collapsedSubagents.has(sub.key);
                      const subCount = `${sub.items.length} run${sub.items.length === 1 ? '' : 's'}`;
                      return `
                        <div class="ag-subagent-group">
                          ${renderSubagentHeader(sub.key, sub.subLabel, subCount, sub.activeCount, sub.items)}
                          ${subOpen ? `<div class="ag-subagent-children"><div class="ag-runs-list">${sub.items.map(renderRunRow).join('')}</div></div>` : ''}
                        </div>
                      `;
                    })
                    .join('');
                  return `
                    <section class="ag-session-group">
                      ${renderSessionHeader(s.convId, s.title, sCount, s.activeCount, s.items)}
                      ${sOpen ? `<div class="ag-session-children">${directHtml}${subagentsHtml}</div>` : ''}
                    </section>
                  `;
                })
                .join('');
              return `
                <section class="ag-project-group">
                  ${renderProjectHeader(p.projectId, p.projectName, pCount, p.activeCount, p.items)}
                  ${pOpen ? `<div class="ag-project-children">${sessionsHtml}</div>` : ''}
                </section>
              `;
            })
            .join('')}</div>`;

    bodyHtml = `
      <div class="ag-toolbar">
        <div class="ag-searchbar">
          <label class="ag-search">
            ${iconSearch(14)}
            <input id="ag-search" type="search" placeholder="Search projects, sessions, or runs" value="${esc(state.search)}" autocomplete="off" />
          </label>
          <button type="button" class="ag-icon-btn${filterActive ? ' active' : ''}" data-action="toggle-filters" aria-expanded="${state.filtersOpen ? 'true' : 'false'}" title="Filters">
            ${iconFilter(16)}
            <span class="ag-filter-dot" aria-hidden="true"></span>
          </button>
        </div>
        <div class="ag-filters${state.filtersOpen ? '' : ' hidden'}">
          <span class="ag-select">
            <select id="ag-status-filter" class="${state.statusFilter !== 'ALL' ? 'set' : ''}">
              <option value="ALL"${state.statusFilter === 'ALL' ? ' selected' : ''}>All statuses</option>
              <option value="ACTIVE"${state.statusFilter === 'ACTIVE' ? ' selected' : ''}>Active</option>
              <option value="COMPLETED"${state.statusFilter === 'COMPLETED' ? ' selected' : ''}>Completed</option>
              <option value="FAILED"${state.statusFilter === 'FAILED' ? ' selected' : ''}>Failed</option>
            </select>
          </span>
          <span class="ag-select">
            <select id="ag-cwd-filter" class="${state.cwdFilter ? 'set' : ''}">
              <option value="">All workspaces</option>
              ${workspaces.map((ws) => `<option value="${esc(ws)}"${ws === state.cwdFilter ? ' selected' : ''}>${esc(workspaceShortName(ws))}</option>`).join('')}
            </select>
          </span>
        </div>
      </div>
      ${selectBarHtml}
      ${groupsHtml}
    `;
  } else if (state.boardTab === 'members') {
    const projectTree = groupHierarchy(members, (m) => ({
      projectId: m.agyProjectId,
      projectName: m.agyProjectName,
      convId: m.agyConversationId,
      title: m.agyConversationTitle,
      subId: m.subagentConversationId,
      subLabel: m.subagentLabel,
      active: m.status === 'running' || m.status === 'waiting',
    }));
    const renderMemberItem = (m: FlatMember) => {
      const wRole = resolveWhaleRole({
        name: m.name,
        role: m.role,
        kind: m.kind,
        lineageRole: m.lineageRole,
      });
      const roleText = appendDeptToRoleLabel(m.role, wRole.dept);
      const titleTip = wRole.deptLabel
        ? `${m.name}${roleText ? ` · ${roleText}` : ` · ${wRole.deptLabel}`}`
        : `${m.name}${m.role ? ` · ${m.role}` : ''}`;
      return `
      <div class="ag-run-row ag-member-row" data-action="open-run" data-task-id="${esc(m.taskId)}" title="${esc(titleTip)}">
        ${pixelWhaleTileHtml(m.name, wRole.whaleKind, m.status, 38)}
        <div class="ag-run-body">
          <div class="ag-run-top">
            <span class="ag-run-title${m.status === 'running' ? ' ag-shimmer' : ''}">${esc(m.name)}${roleText ? ` · ${esc(roleText)}` : ''}</span>
            <span class="ag-run-time">${esc(formatDuration(m.durationMs))}</span>
          </div>
          <div class="ag-run-meta">
            <span class="${statusPillClass(m.status)}">${esc(formatStatusLabel(m.status))}</span>
            <span class="${rolePillClass(m.kind)}">${esc(formatRoleKindLabel(m.kind))}</span>
            ${modelPillHtml(m.model, undefined, m.provider)}
            <span>${esc(workspaceShortName(m.cwd))}</span>
          </div>
        </div>
      </div>
    `;
    };
    bodyHtml = `<div class="ag-projects-stack">${projectTree
      .map((p) => {
        const pOpen = !state.collapsedProjects.has(p.projectId);
        const pCount = `${p.items.length} member${p.items.length === 1 ? '' : 's'}`;
        return `
          <section class="ag-project-group">
            ${renderProjectHeader(p.projectId, p.projectName, pCount, p.activeCount)}
            ${
              pOpen
                ? `<div class="ag-project-children">${p.sessions
                    .map((s) => {
                      const sOpen = !state.collapsedSessions.has(s.convId);
                      const sCount = `${s.items.length} member${s.items.length === 1 ? '' : 's'}`;
                      return `
                        <section class="ag-session-group">
                          ${renderSessionHeader(s.convId, s.title, sCount, s.activeCount)}
                          ${
                            sOpen
                              ? `<div class="ag-session-children">
                                  ${s.directItems.length > 0 ? `<div class="ag-runs-list">${s.directItems.map(renderMemberItem).join('')}</div>` : ''}
                                  ${s.subagents
                                    .map((sub) => {
                                      const subOpen = !state.collapsedSubagents.has(sub.key);
                                      return `<div class="ag-subagent-group">${renderSubagentHeader(sub.key, sub.subLabel, `${sub.items.length} member${sub.items.length === 1 ? '' : 's'}`, sub.activeCount)}${subOpen ? `<div class="ag-subagent-children"><div class="ag-runs-list">${sub.items.map(renderMemberItem).join('')}</div></div>` : ''}</div>`;
                                    })
                                    .join('')}
                                </div>`
                              : ''
                          }
                        </section>
                      `;
                    })
                    .join('')}</div>`
                : ''
            }
          </section>
        `;
      })
      .join('')}</div>`;
  } else if (state.boardTab === 'models') {
    bodyHtml = renderModelsTab();
  } else if (state.boardTab === 'board') {
    const cur = state.selectedBoardId
      ? state.boards.find((b) => b.boardId === state.selectedBoardId)
      : undefined;
    if (!cur) {
      const q = state.boardSearch.trim().toLowerCase();
      const filteredBoards = state.boards.filter((b) => {
        if (!q) return true;
        const meta = resolveBoardHierarchyMeta(b, state.runsList, state.sessions, state.projects);
        const memberNames = (b.members ?? []).map((m) => m.name).join(' ');
        const hay = `${b.boardId} ${meta.projectName} ${meta.title} ${meta.cwd} ${memberNames}`.toLowerCase();
        return hay.includes(q);
      });
      const boardTree = groupHierarchy(filteredBoards, (b) =>
        resolveBoardHierarchyMeta(b, state.runsList, state.sessions, state.projects),
      );
      const renderBoardDirRow = (b: BoardSummaryItem) => {
        const meta = resolveBoardHierarchyMeta(b, state.runsList, state.sessions, state.projects);
        const wsShort = meta.cwd ? workspaceShortName(meta.cwd) : '';
        const showWs = Boolean(wsShort && wsShort.toLowerCase() !== meta.projectName.toLowerCase());
        const membersList = b.members ?? [];
        const previewMembers = membersList
          .slice(0, 3)
          .map((m) => `@${m.name}`)
          .join(' ');
        const dotStatus =
          (b.activeHelpCount || 0) > 0
            ? 'WAITING_QUESTION'
            : meta.active
              ? 'RUNNING'
              : 'COMPLETED';
        const timeStr = formatBoardTime(b.updatedAt);
        return `
          <div class="ag-run-row ag-board-dir-row" data-action="open-board" data-board-id="${esc(b.boardId)}" role="button" tabindex="0">
            <span class="${statusDotClass(dotStatus)}" aria-hidden="true"></span>
            <div class="ag-run-body">
              <div class="ag-run-top">
                <span class="ag-run-title">#${esc(b.boardId)}${showWs ? ` <span class="ag-board-ws-pill">${esc(wsShort)}</span>` : ''}</span>
                <span class="ag-board-dir-right">${timeStr ? `<span class="ag-run-time">${esc(timeStr)}</span>` : ''}${iconChevron(false, 12)}</span>
              </div>
              <div class="ag-run-meta">
                ${(b.activeHelpCount || 0) > 0 ? `<span class="ag-meta-pill tag-help">${b.activeHelpCount} help</span>` : ''}
                <span>${membersList.length} member${membersList.length === 1 ? '' : 's'}</span>
                ${previewMembers ? `<span class="ag-board-dir-members">${esc(previewMembers)}${membersList.length > 3 ? ` +${membersList.length - 3}` : ''}</span>` : ''}
                <span class="ag-mono ag-tabular">${b.messageCount} msg${b.messageCount === 1 ? '' : 's'}</span>
              </div>
            </div>
          </div>
        `;
      };
      const boardGroupsHtml =
        filteredBoards.length === 0
          ? `<div class="ag-notice" style="text-align:center;padding:28px 12px">${state.boards.length === 0 ? 'No shared boards yet.' : 'No matching boards.'}</div>`
          : `<div class="ag-projects-stack">${boardTree
              .map((p) => {
                const pOpen = !state.collapsedProjects.has(p.projectId);
                const pMsgs = p.items.reduce((sum, b) => sum + (b.messageCount || 0), 0);
                const pCount = `${p.sessions.length} session${p.sessions.length === 1 ? '' : 's'} · ${p.items.length} board${p.items.length === 1 ? '' : 's'} · ${pMsgs} msg${pMsgs === 1 ? '' : 's'}`;
                return `
                  <section class="ag-project-group">
                    ${renderProjectHeader(p.projectId, p.projectName, pCount, p.activeCount)}
                    ${
                      pOpen
                        ? `<div class="ag-project-children">${p.sessions
                            .map((s) => {
                              const sOpen = !state.collapsedSessions.has(s.convId);
                              const sMsgs = s.items.reduce((sum, b) => sum + (b.messageCount || 0), 0);
                              const sCount = `${s.items.length} board${s.items.length === 1 ? '' : 's'} · ${sMsgs} msg${sMsgs === 1 ? '' : 's'}`;
                              return `
                                <section class="ag-session-group">
                                  ${renderSessionHeader(s.convId, s.title, sCount, s.activeCount)}
                                  ${sOpen ? `<div class="ag-session-children"><div class="ag-runs-list">${s.items.map(renderBoardDirRow).join('')}</div></div>` : ''}
                                </section>
                              `;
                            })
                            .join('')}</div>`
                        : ''
                    }
                  </section>
                `;
              })
              .join('')}</div>`;
      bodyHtml = `
        <div class="ag-toolbar">
          <div class="ag-searchbar">
            <label class="ag-search">
              ${iconSearch(14)}
              <input id="ag-board-search" type="search" placeholder="Search workspaces, sessions, or boards" value="${esc(state.boardSearch)}" autocomplete="off" />
            </label>
            ${
              workspaces.length > 0
                ? `<span class="ag-select"><select id="ag-board-cwd-filter" class="${state.cwdFilter ? 'set' : ''}"><option value="">All workspaces</option>${workspaces.map((ws) => `<option value="${esc(ws)}"${ws === state.cwdFilter ? ' selected' : ''}>${esc(workspaceShortName(ws))}</option>`).join('')}</select></span>`
                : ''
            }
          </div>
        </div>
        ${boardGroupsHtml}
      `;
    } else {
      const curMeta = resolveBoardHierarchyMeta(cur, state.runsList, state.sessions, state.projects);
      const siblingBoards = state.boards.filter((b) => {
        const m = resolveBoardHierarchyMeta(b, state.runsList, state.sessions, state.projects);
        return m.projectId === curMeta.projectId && m.convId === curMeta.convId;
      });
      const channels = [...new Set((cur.channels?.length ? cur.channels : ['main']).map((ch) => normalizeBoardChannel(ch)))];
      const msgCountText = state.boardMessages.length;
      const authorLookup = new Map<string, { role?: string; kind?: string; lineageRole?: string }>();
      const recordAuthor = (
        rawName: string | undefined,
        role: string | undefined,
        kind: string | undefined,
        lineageRole: string | undefined,
      ) => {
        const key = String(rawName ?? '').trim().replace(/^@+/, '').toLowerCase();
        if (!key) return;
        const prev = authorLookup.get(key) || {};
        authorLookup.set(key, {
          role: prev.role || role,
          kind: prev.kind || kind,
          lineageRole: prev.lineageRole || lineageRole,
        });
      };
      for (const bm of state.boardMembers.length ? state.boardMembers : cur.members ?? []) {
        recordAuthor(bm.name, bm.role, bm.kind, undefined);
      }
      for (const fm of members) {
        recordAuthor(fm.name, fm.role, fm.kind, fm.lineageRole);
      }
      for (const r of state.runsList) {
        recordAuthor(r.memberName, r.role, 'executor', r.lineageRole);
      }
      bodyHtml = `
        <div class="ag-board-detail-head">
          <button type="button" class="ag-ghost-btn sm ag-board-back-btn" data-action="back-board-list">${iconBack(13)}<span>All Boards</span></button>
          <div class="ag-board-breadcrumb" title="${esc(`${curMeta.projectName} / ${curMeta.title} / #${cur.boardId}`)}">
            <span>${esc(curMeta.projectName)}</span><span class="ag-board-crumb-sep">/</span><span>${esc(curMeta.title)}</span><span class="ag-board-crumb-sep">/</span><strong>#${esc(cur.boardId)}</strong>
          </div>
          ${
            siblingBoards.length > 1
              ? `<span class="ag-select"><select id="ag-board-select">${siblingBoards.map((b) => `<option value="${esc(b.boardId)}"${b.boardId === state.selectedBoardId ? ' selected' : ''}>#${esc(b.boardId)} (${b.messageCount})</option>`).join('')}</select></span>`
              : ''
          }
        </div>
        <div class="ag-board-controls">
          <span class="ag-select"><select id="ag-board-channel"><option value="">All channels</option>${channels.map((ch) => `<option value="${esc(ch)}"${ch === state.boardChannel ? ' selected' : ''}>#${esc(ch)}</option>`).join('')}</select></span>
          <div class="ag-members-strip" style="padding:0">${(state.boardMembers.length ? state.boardMembers : cur.members ?? [])
            .map(
              (m) => `<span class="ag-member-pill"><span class="${statusDotClass(m.status === 'needs_assistance' ? 'WAITING_QUESTION' : m.status === 'active' ? 'RUNNING' : m.status)}"></span>@${esc(m.name)} <span class="muted">${esc(m.kind)}</span></span>`,
            )
            .join('')}</div>
        </div>
        <div class="ag-board-feed">${
          state.boardLoading && msgCountText === 0
            ? `<div class="ag-notice">Loading messages…</div>`
            : msgCountText === 0
              ? `<div class="ag-notice">No messages on board yet.</div>`
              : [...state.boardMessages]
                  .sort((a, b) => (a.seq || 0) - (b.seq || 0))
                  .map((m) => {
                    const isHelp = m.kind === 'help';
                    const normCh = normalizeBoardChannel(m.channel);
                    const parsed = formatBoardMessageDisplay({ ...m, channel: normCh }, channels.length);
                    const expanded = state.expandedBoardSeqs.has(m.seq);
                    const timeStr = formatBoardTime(m.createdAt || m.timestamp);
                    const bodyHtml = esc(parsed.displayBody).replace(
                      /(^|[\s,;(])(@(?:#?[A-Za-z0-9][A-Za-z0-9._-]{0,63}))/g,
                      '$1<span class="ag-board-mention">$2</span>',
                    );
                    const authorKey = String(m.author ?? '').trim().replace(/^@+/, '').toLowerCase();
                    const authorInfo = authorLookup.get(authorKey);
                    const authorKind = whaleKindOf(
                      m.author,
                      authorInfo?.role,
                      m.authorKind || authorInfo?.kind,
                      authorInfo?.lineageRole,
                    );
                    return `
                      <div class="ag-board-msg${isHelp ? ' is-help' : ''}" data-seq="${esc(m.seq)}">
                        <div class="ag-board-avatar">${pixelWhaleTileHtml(m.author, authorKind, isHelp ? 'NEEDS_ASSISTANCE' : undefined, 32)}</div>
                        <div class="ag-board-main">
                          <div class="ag-board-head">
                            <span class="ag-board-who">
                              <strong class="ag-board-author">@${esc(m.author)}</strong>
                              ${parsed.recipients.length ? `<span class="ag-board-recipients">→ ${parsed.recipients.map((r) => `<span class="ag-board-mention">@${esc(r)}</span>`).join(' ')}</span>` : ''}
                              ${parsed.showChannel ? `<span class="ag-board-ch">#${esc(normCh)}</span>` : ''}
                              ${isHelp ? '<span class="ag-meta-pill tag-help">help</span>' : ''}
                            </span>
                            <span class="ag-board-meta">#${esc(m.seq)}${timeStr ? ` · ${esc(timeStr)}` : ''}</span>
                          </div>
                          <div class="ag-board-body${parsed.isLong && !expanded ? ' clamped' : ''}">${bodyHtml}</div>
                          ${parsed.isLong ? `<button type="button" class="ag-board-more-btn" data-action="toggle-board-msg" data-seq="${esc(m.seq)}">${expanded ? 'Show less' : 'Show more'}</button>` : ''}
                          ${isHelp && m.helpPayload ? `<div class="ag-notice"><strong>Blocker:</strong> ${esc(m.helpPayload.blocker)} | <strong>Tried:</strong> ${esc(m.helpPayload.tried)} | <strong>Need:</strong> ${esc(m.helpPayload.need)}</div>` : ''}
                        </div>
                      </div>
                    `;
                  })
                  .join('')
        }</div>
        ${msgCountText > 3 ? `<div class="ag-board-latest-wrap"><button type="button" class="ag-board-latest-btn" data-action="board-jump-latest">↓ Latest</button></div>` : ''}
      `;
    }
  } else {
    const projectTree = groupHierarchy(tasks, (t) => ({
      projectId: t.agyProjectId,
      projectName: t.agyProjectName,
      convId: t.agyConversationId,
      title: t.agyConversationTitle,
      subId: t.subagentConversationId,
      subLabel: t.subagentLabel,
      active: t.status === 'in_progress',
    }));
    const renderTaskItem = (t: FlatTask) => `
      <div class="ag-run-row" data-action="open-run" data-task-id="${esc(t.taskId)}">
        <span class="${statusDotClass(t.status)}" aria-hidden="true"></span>
        <div class="ag-run-body">
          <div class="ag-run-top">
            <span class="ag-run-title">${esc(t.subject)}</span>
            <span class="ag-run-time ag-mono">${esc(t.id)}</span>
          </div>
          <div class="ag-run-meta">
            <span class="${statusPillClass(t.status)}">${esc(formatStatusLabel(t.status))}</span>
            ${t.owner ? `<span>@${esc(t.owner)}</span>` : '<span>unowned</span>'}
            ${t.writeScopes?.length ? `<span class="ag-mono">${esc(t.writeScopes.join(', '))}</span>` : ''}
          </div>
        </div>
      </div>
    `;
    bodyHtml = `<div class="ag-projects-stack">${projectTree
      .map((p) => {
        const pOpen = !state.collapsedProjects.has(p.projectId);
        return `
          <section class="ag-project-group">
            ${renderProjectHeader(p.projectId, p.projectName, `${p.items.length} task${p.items.length === 1 ? '' : 's'}`, p.activeCount)}
            ${
              pOpen
                ? `<div class="ag-project-children">${p.sessions
                    .map((s) => {
                      const sOpen = !state.collapsedSessions.has(s.convId);
                      return `
                        <section class="ag-session-group">
                          ${renderSessionHeader(s.convId, s.title, `${s.items.length} task${s.items.length === 1 ? '' : 's'}`, s.activeCount)}
                          ${sOpen ? `<div class="ag-session-children"><div class="ag-runs-list">${s.items.map(renderTaskItem).join('')}</div></div>` : ''}
                        </section>
                      `;
                    })
                    .join('')}</div>`
                : ''
            }
          </section>
        `;
      })
      .join('')}</div>`;
  }

  const defaults = state.sessionModels?.defaults ?? FALLBACK_CATALOG.defaults;
  const activeProvider = defaults.provider || 'deepseek-official';
  const activeModel = defaults.model || 'deepseek-flash';
  const activeEffort = defaults.reasoningEffort || '';
  const activeRawModel = `${activeProvider ? `${activeProvider} / ` : ''}${activeModel}${activeEffort ? ` · ${activeEffort}` : ''}`;
  const activeCompactModel = formatCompactModel(activeProvider, activeModel, activeEffort);
  const locked = isModelsLocked();
  const modelsTab = state.boardTab === 'models';
  const lockSvg = locked
    ? `<svg class="ag-icon" width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`
    : '';

  return `
    <header class="ag-header">
      <div class="ag-header-row">
        ${pixelWhaleSvg(20, 'ag-pixel')}
        <h1 class="ag-board-title">DSH Collab</h1>
        <button type="button" class="ag-model-pill${modelsTab ? ' active' : ''}" data-action="toggle-model-menu" title="${esc(activeRawModel)}" aria-expanded="${modelsTab ? 'true' : 'false'}">
          ${lockSvg}<span>${esc(activeCompactModel)}</span>
          <span aria-hidden="true">${modelsTab ? '▴' : '▾'}</span>
        </button>
        <span class="ag-live"><span class="ag-live-dot" aria-hidden="true"></span><span>Live</span></span>
        <button type="button" class="ag-icon-btn" data-action="refresh-board" ${state.busy ? 'disabled' : ''} title="Refresh">${iconRefresh()}</button>
        ${
          hasCompleted
            ? `<button type="button" class="ag-icon-btn danger${state.selectMode ? ' active' : ''}" data-action="toggle-select" ${state.busy ? 'disabled' : ''} title="Select runs to delete or clean completed">${iconTrash()}</button>`
            : ''
        }
      </div>
      <nav class="ag-tabs" role="tablist">
        <button type="button" role="tab" class="ag-tab${state.boardTab === 'runs' ? ' active' : ''}" data-action="board-tab" data-tab="runs">Runs<span class="ag-tab-count">${state.runsList.length}</span></button>
        <button type="button" role="tab" class="ag-tab${state.boardTab === 'members' ? ' active' : ''}" data-action="board-tab" data-tab="members">Members<span class="ag-tab-count">${members.length}</span></button>
        <button type="button" role="tab" class="ag-tab${modelsTab ? ' active' : ''}" data-action="board-tab" data-tab="models">Models<span class="ag-tab-count">${state.sessionModels?.policy?.models?.length ?? 0}</span></button>
        ${tasks.length > 0 ? `<button type="button" role="tab" class="ag-tab${state.boardTab === 'tasks' ? ' active' : ''}" data-action="board-tab" data-tab="tasks">Team Tasks<span class="ag-tab-count">${tasks.length}</span></button>` : ''}
        ${state.boards.length > 0 ? `<button type="button" role="tab" class="ag-tab${state.boardTab === 'board' ? ' active' : ''}" data-action="board-tab" data-tab="board">Board<span class="ag-tab-count">${state.boards.reduce((acc, b) => acc + b.messageCount, 0) || state.boards.length}</span></button>` : ''}
      </nav>
    </header>
    <main class="ag-main">
      ${state.notice ? `<div class="ag-notice ag-error-text">${esc(state.notice)}</div>` : ''}
      ${bodyHtml}
    </main>
  `;
}

function renderTokenBarHtml(usage?: RunSummary['usage']): string {
  if (!usage || !usage.totalTokens || usage.totalTokens <= 0) return '';
  const inTok = usage.inputTokens ?? 0;
  const cacheTok = usage.cacheReadTokens ?? 0;
  const reasonTok = usage.reasoningTokens ?? 0;
  const outTok = usage.outputTokens ?? 0;
  const sum = Math.max(1, inTok + cacheTok + reasonTok + outTok);
  const cachePct = Math.round((cacheTok / Math.max(1, inTok + cacheTok)) * 100);
  const pct = (v: number): string => ((v / sum) * 100).toFixed(1);
  const barSegs: string[] = [];
  if (inTok > 0) barSegs.push(`<span class="ag-token-seg-in" style="width:${pct(inTok)}%"></span>`);
  if (cacheTok > 0)
    barSegs.push(`<span class="ag-token-seg-cache" style="width:${pct(cacheTok)}%"></span>`);
  if (reasonTok > 0)
    barSegs.push(`<span class="ag-token-seg-reason" style="width:${pct(reasonTok)}%"></span>`);
  if (outTok > 0)
    barSegs.push(`<span class="ag-token-seg-out" style="width:${pct(outTok)}%"></span>`);
  const legend: string[] = [];
  if (inTok > 0) legend.push(`In ${formatCompactTokens(inTok, { unit: false })}`);
  if (cacheTok > 0) legend.push(`Cache ${formatCompactTokens(cacheTok, { unit: false })}`);
  if (reasonTok > 0) legend.push(`Reason ${formatCompactTokens(reasonTok, { unit: false })}`);
  if (outTok > 0) legend.push(`Out ${formatCompactTokens(outTok, { unit: false })}`);
  return `<div class="ag-token-card">
    <span class="ag-token-total ag-mono ag-tabular"><strong>${esc(formatCompactTokens(usage.totalTokens))}</strong></span>
    <span class="ag-token-hit ag-mono ag-tabular">· ${cachePct}% cache</span>
    <div class="ag-token-bar" role="img" aria-label="Token distribution: in ${inTok}, cache read ${cacheTok}, reasoning ${reasonTok}, out ${outTok}">
      ${barSegs.join('')}
    </div>
    <div class="ag-token-legend ag-mono ag-tabular">${legend.map((part) => `<span>${esc(part)}</span>`).join('<span class="ag-token-sep"> · </span>')}</div>
  </div>`;
}

function effectiveLineageRoleOf(run?: RunSummary): string | undefined {
  if (run?.lineageRole) return run.lineageRole;
  if (
    run?.parentConversationId &&
    run?.agyConversationId &&
    run.parentConversationId !== run.agyConversationId
  ) {
    return 'subagent';
  }
  return undefined;
}

function renderSwarmView(): string {
  const wave = selectSwarmCardRuns(state.swarmRuns, state.swarmPlan);
  if (state.swarmCleared && !wave.length) {
    return '<div class="ag-swarm-card is-cleared"><span class="ag-swarm-heading">Swarm plan cleared.</span></div>';
  }
  const focus =
    wave.find((r) => r.status === 'WAITING_APPROVAL' || r.status === 'WAITING_QUESTION' || r.status === 'NEEDS_ASSISTANCE') ||
    (state.swarmInspectTaskId ? wave.find((r) => r.taskId === state.swarmInspectTaskId) : undefined);
  const activeCount = wave.filter((r) => isActiveStatus(r.status)).length;
  const doneCount = wave.filter((r) => r.status === 'COMPLETED').length;
  const planTitle = state.swarmPlan?.title || state.swarmPlan?.goal?.title || 'Swarm Nodes';
  const suffix = focus
    ? ` · @${focus.memberName || focus.role || 'worker'}`
    : activeCount
      ? ` · ${activeCount} active`
      : '';
  const progress = wave.length
    ? `${doneCount}/${wave.length}`
    : state.swarmPlan?.threads?.length
      ? `${state.swarmPlan.threads.length} planned`
      : '';
  const ctas: Record<string, string> = {
    approval: 'Needs approval →',
    question: 'Needs answer →',
    help: 'Needs help →',
    failed: 'Failed →',
  };
  let listHtml = '';
  if (wave.length) {
    const visible = state.swarmShowAll ? wave : wave.filter((r, i) => i < 6 || isActiveStatus(r.status));
    listHtml =
      visible
        .map((r) => {
          const sub = formatSwarmNodeSubtitle(r);
          const insp = Boolean(state.swarmInspectTaskId && r.taskId === state.swarmInspectTaskId);
          const wk = whaleKindOf(r.memberName, r.role, 'executor', effectiveLineageRoleOf(r));
          const tone =
            sub.ctaKind === 'approval' || sub.ctaKind === 'question'
              ? ' is-attention'
              : sub.ctaKind === 'help'
                ? ' is-help'
                : sub.ctaKind === 'failed'
                  ? ' is-failed'
                  : '';
          const cta = ctas[sub.ctaKind] || (insp ? 'Inspecting →' : sub.ctaKind === 'running' ? `${formatDuration(r.durationMs)} →` : '→');
          return `<button type="button" class="ag-swarm-row${tone}${insp ? ' is-inspecting' : ''}" data-action="open-swarm-run" data-task-id="${esc(r.taskId)}">${pixelWhaleTileHtml(r.memberName || r.role || 'dsh', wk, r.status, 34)}<span class="ag-swarm-row-main"><span class="ag-swarm-row-name">@${esc(r.memberName || r.role || 'worker')}</span><span class="ag-swarm-row-sub">${esc(sub.primary)}${sub.tokensText ? ` <span class="ag-inline-sep">·</span> <span class="ag-mono ag-tabular">${esc(sub.tokensText)}</span>` : ''}</span></span><span class="ag-swarm-row-cta ag-tabular">${esc(cta)}</span></button>`;
        })
        .join('') +
      (wave.length > visible.length || (state.swarmShowAll && wave.length > 6)
        ? `<button type="button" class="ag-swarm-more" data-action="toggle-swarm-show-all">${state.swarmShowAll ? 'Show fewer' : `Show all ${wave.length} workers`}</button>`
        : '');
  } else if (state.swarmPlan?.threads?.length) {
    listHtml = state.swarmPlan.threads
      .slice(0, 6)
      .map((t) => {
        const preview = t.goal || t.tasks?.slice(0, 2).join(', ') || '';
        return `<div class="ag-swarm-row is-queued">${pixelWhaleTileHtml(t.id || t.title, 'subagent', 'RUNNING', 34)}<span class="ag-swarm-row-main"><span class="ag-swarm-row-name">${esc(t.title)}</span>${preview ? `<span class="ag-swarm-row-sub">${esc(preview)}</span>` : ''}</span><span class="ag-swarm-row-cta ag-shimmer">Launching…</span></div>`;
      })
      .join('');
  } else {
    listHtml = '<div class="ag-swarm-row is-queued"><span class="ag-swarm-row-sub ag-shimmer">Starting swarm supervisor…</span></div>';
  }
  return `<section class="ag-swarm-card"><div class="ag-swarm-head"><span class="ag-swarm-heading" title="${esc(state.swarmPlan?.goal?.line || planTitle)}">${esc(planTitle)}${esc(suffix)}${progress ? ` <span class="ag-swarm-count ag-tabular">${esc(progress)}</span>` : ''}</span><button type="button" class="ag-icon-btn" data-action="refresh-swarm" ${state.busy ? 'disabled' : ''} title="Refresh">${iconRefresh()}</button></div>${state.notice ? `<div class="ag-notice ag-error-text">${esc(state.notice)}</div>` : ''}<div class="ag-swarm-list">${listHtml}</div></section>`;
}

function renderTaskView(): string {
  const run = state.run;
  const active = isActiveStatus(run?.status);
  const assistantEvents = state.events.filter((e) => e.kind === 'assistant');
  const activityEvents = state.events.filter((e) => e.kind !== 'assistant');
  const cleanedActivity = activityEvents.filter((e) => !isRedundantPermissionEvent(e));
  const baseTraceItems = buildTraceItems(cleanedActivity, state.traceFilter, {
    expandedThoughtIds: state.expandedThoughtIds,
    runningLatestThoughtId: active ? latestThoughtEvent()?.id : undefined,
  });
  const canCompact = state.traceFilter === 'all' && !active && baseTraceItems.length > 12;
  const traceItems = canCompact && !state.traceShowAll ? compactTraceItems(baseTraceItems) : baseTraceItems;
  const editCount = cleanedActivity.filter((e) => e.kind === 'edited').length;
  const cmdCount = cleanedActivity.filter((e) => e.kind === 'ran').length;
  const changedFiles = collectChangedFiles(run, state.events);
  const whaleName = run?.memberName || run?.role || 'dsh';
  const whaleKind = whaleKindOf(run?.memberName, run?.role, 'executor', effectiveLineageRoleOf(run));

  const memberStrip =
    run && ((run.members?.length ?? 0) > 1 || run.teamEnabled || (run.teamTasks?.length ?? 0) > 0)
      ? `<div class="ag-members-strip">
          ${(run.members ?? [])
            .map(
              (m) =>
                `<span class="ag-member-pill"><span class="${statusDotClass(m.status)}"></span><span>${esc(m.name)}</span><span style="color:var(--sw-fg-muted)">${esc(m.kind === 'subagent' ? 'DSH Subagent' : m.role || 'Executor')}</span></span>`,
            )
            .join('')}
          ${run.teamTasks?.length ? `<span class="ag-member-pill">Team ${run.teamTasks.filter((t) => t.status === 'completed').length}/${run.teamTasks.length}</span>` : ''}
        </div>`
      : '';

  const boardMetaPills = `
    ${run?.role && !isRedundantRole(run.role, run.memberName) ? `<span class="ag-meta-pill" title="${esc(run.role)}">${esc(run.role)}</span>` : ''}
    ${run ? `<span class="${statusPillClass(run.status)}">${esc(formatStatusLabel(run.status))}</span>` : ''}
    ${permPillHtml(run?.permissionMode)}
    ${run ? lineagePillHtml(run) : ''}
    ${run ? wtPillHtml(run) : ''}
    ${run && run.teamEnabled ? `<span class="${rolePillClass('team')}">${formatRoleKindLabel('team')}</span>` : ''}
    ${modelPillHtml(run?.model, run?.reasoningEffort, run?.provider)}
  `;
  const inlineRailPills = `
    ${run ? `<span class="${statusPillClass(run.status)}">${esc(formatStatusLabel(run.status))}</span>` : ''}
    ${permPillHtml(run?.permissionMode)}
    ${modelPillHtml(run?.model, run?.reasoningEffort, run?.provider)}
    ${run ? lineagePillHtml(run) : ''}
    ${run ? wtPillHtml(run) : ''}
    ${run && run.teamEnabled ? `<span class="${rolePillClass('team')}">${formatRoleKindLabel('team')}</span>` : ''}
  `;

  const headerActions = `<div class="ag-detail-actions">
    <button type="button" class="ag-icon-btn" data-action="refresh-task" ${state.busy ? 'disabled' : ''} title="Refresh">${iconRefresh()}</button>
    ${
      run && !active
        ? state.confirmKind === 'single'
          ? `<span class="ag-confirm-group"><span class="ag-confirm-label">Delete run?</span><button type="button" class="ag-btn-solid-danger" data-action="confirm-delete">Confirm</button><button type="button" class="ag-ghost-btn sm" data-action="cancel-confirm">Cancel</button></span>`
          : `<button type="button" class="ag-icon-btn danger" data-action="ask-delete" ${state.busy ? 'disabled' : ''} title="Delete run and isolated DSH session">${iconTrash()}</button>`
        : ''
    }
  </div>`;

  const backBtn = state.enteredFromSwarm
    ? `<button type="button" class="ag-ghost-btn sm ag-board-back-btn" data-action="back-swarm" title="Back to Swarm">${iconBack(13)}<span>Back to Swarm</span></button>`
    : `<button type="button" class="ag-icon-btn" data-action="back-board" title="Back to board">${iconBack()}</button>`;

  const boardHeader = `<div class="ag-detail-head">
    <div class="ag-detail-head-row ag-detail-head-top">
      ${backBtn}
      ${pixelWhaleTileHtml(whaleName, whaleKind, run?.status, 36)}
      <h1 class="ag-detail-title" title="${esc(run?.title ?? '')}">${esc(cleanRunTitle(run) || 'Run')}</h1>
    </div>
    <div class="ag-detail-head-row ag-detail-head-meta">
      ${run?.memberName ? `<span class="ag-detail-member">@${esc(run.memberName)}</span><span class="ag-detail-dot" aria-hidden="true">·</span>` : ''}
      <div class="ag-detail-capsules">${boardMetaPills}</div>
      <span class="ag-spacer"></span>
      <span class="ag-detail-duration ag-tabular">${esc(formatDuration(run?.durationMs ?? 0))}</span>
      ${headerActions}
    </div>
  </div>`;

  const collapsedSummary = formatInlineCollapsedSummary(run, state.events, changedFiles);
  const collapsedModelText = formatCompactModel('', run?.model, run?.reasoningEffort);
  const rawModelTitle = run?.model
    ? `${run.provider ? `${run.provider} / ` : ''}${run.model}${run.reasoningEffort ? ` · ${run.reasoningEffort}` : ''}`
    : '';
  const collapsedActions = `<div class="ag-detail-actions"><button type="button" class="ag-icon-btn" data-action="refresh-task" ${state.busy ? 'disabled' : ''} title="Refresh">${iconRefresh()}</button></div>`;

  const inlineHeader = state.collapsed
    ? `<div class="ag-task-head is-inline-collapsed">
    <div class="ag-task-head-left">
      ${inlineWhaleSvg(whaleName, whaleKind, run?.status, 18, 15)}
      ${active ? `<span class="ag-live-dot${run?.status === 'WAITING_APPROVAL' || run?.status === 'WAITING_QUESTION' ? ' warn' : ''}"></span>` : ''}
      <button type="button" class="ag-collapse-btn" data-action="toggle-collapse" aria-expanded="false">
        <span>${active ? 'Working' : 'Worked'} for ${esc(formatDuration(run?.durationMs ?? 0))}</span>
        ${iconChevron(false)}
      </button>
      <span class="ag-inline-summary" title="${esc(collapsedSummary.tooltip || collapsedSummary.actionText)}">
        ${run?.memberName ? `<span class="ag-inline-member">@${esc(run.memberName)}</span><span class="ag-inline-sep" aria-hidden="true">·</span>` : ''}
        <span class="${collapsedSummary.isLive ? 'ag-live-activity ag-shimmer' : 'ag-inline-action'}">${esc(collapsedSummary.actionText)}</span>
        ${collapsedSummary.stats ? `<span class="ag-inline-stats ag-mono ag-tabular"><span class="ag-stat-add">+${collapsedSummary.stats.additions}</span><span class="ag-stat-del">-${collapsedSummary.stats.deletions}</span></span>` : ''}
      </span>
    </div>
    <div class="ag-inline-right">
      ${collapsedModelText ? `<span class="ag-inline-model ag-mono" title="${esc(rawModelTitle)}">${esc(collapsedModelText)}</span>` : ''}
      ${collapsedActions}
    </div>
  </div>`
    : `<div class="ag-task-head is-inline-expanded">
    <div class="ag-task-head-left">
      ${inlineWhaleSvg(whaleName, whaleKind, run?.status, 18, 15)}
      ${active ? `<span class="ag-live-dot${run?.status === 'WAITING_APPROVAL' || run?.status === 'WAITING_QUESTION' ? ' warn' : ''}"></span>` : ''}
      <button type="button" class="ag-collapse-btn" data-action="toggle-collapse" aria-expanded="true">
        <span>${active ? 'Working' : 'Worked'} for ${esc(formatDuration(run?.durationMs ?? 0))}</span>
        ${iconChevron(true)}
      </button>
    </div>
    ${headerActions}
  </div>`;

  const traceTabs = (
    [
      ['all', 'All'],
      ['edits', `Edits (${editCount})`],
      ['commands', `Commands (${cmdCount})`],
    ] as Array<[TraceFilter, string]>
  )
    .map(
      ([filter, label]) =>
        `<button type="button" class="ag-trace-tab${state.traceFilter === filter ? ' active' : ''}" data-action="trace-filter" data-filter="${filter}">${esc(label)}</button>`,
    )
    .join('');
  const subagentStats = run?.stats?.subagents
    ? `${run.stats.subagents} DSH subagent${run.stats.subagents === 1 ? '' : 's'}`
    : '';

  let activityHtml = '';
  if (state.events.length === 0 && !run?.summary && !run?.error) {
    activityHtml = `<div class="ag-notice">Waiting for DSH session events…</div>`;
  } else if (cleanedActivity.length > 0) {
    const traceBody =
      traceItems.length > 0
        ? `<div class="ag-timeline">${renderTraceItemsHtml(traceItems)}</div>`
        : `<div class="ag-trace-empty">${
            state.traceFilter === 'edits'
              ? 'No file edits yet.'
              : state.traceFilter === 'commands'
                ? 'No commands yet.'
                : 'No trace steps yet.'
          }</div>`;
    activityHtml = `<section class="ag-trace-card">
      <div class="ag-trace-head">
        <button type="button" class="ag-summary-toggle ag-trace-toggle" data-action="toggle-group" aria-expanded="${state.groupOpen ? 'true' : 'false'}">
          <span>Execution Trace · ${traceItems.length} step${traceItems.length === 1 ? '' : 's'}</span>
          ${iconChevron(state.groupOpen)}
        </button>
        <span class="ag-summary-stats">${esc(subagentStats)}</span>
        ${canCompact ? `<button type="button" class="ag-trace-density-btn" data-action="toggle-trace-show-all" aria-pressed="${state.traceShowAll ? 'true' : 'false'}">${state.traceShowAll ? 'Concise' : 'Show all'}</button>` : ''}
        <div class="ag-trace-tabs" role="tablist" aria-label="Trace filter">${traceTabs}</div>
      </div>
      ${state.groupOpen ? traceBody : ''}
    </section>`;
  }

  const replyParts: string[] = [];
  for (const ev of assistantEvents) {
    const text = ev.detail || ev.title || '';
    if (text.trim()) {
      replyParts.push(`<div class="ag-assistant-reply">${renderMarkdownProse(text)}</div>`);
    }
  }
  if (replyParts.length === 0 && run?.summary && run.status === 'COMPLETED') {
    replyParts.push(`<div class="ag-assistant-reply">${renderMarkdownProse(run.summary)}</div>`);
  }
  if (run?.status === 'FAILED' && run.error) {
    const rawError = String(run.error).trim();
    const cleanError = cleanPreviewText(run.error) || rawError;
    const isNoisy = cleanError !== rawError.replace(/\s+/g, ' ').trim();
    replyParts.push(
      isNoisy
        ? `<div class="ag-error-callout"><div>${esc(cleanError)}</div><details><summary>Raw error</summary><pre>${esc(rawError)}</pre></details></div>`
        : `<div class="ag-error-callout">${esc(cleanError)}</div>`,
    );
  }
  const replyHtml = replyParts.length > 0 ? `<div class="ag-detail-reply">${replyParts.join('')}</div>` : '';

  const expandedBody = `
    ${memberStrip}
    ${run?.prompt?.trim() ? promptBlockHtml(undefined, 'Message from Parent Agent', run!.prompt!, state.promptOpen) : ''}
    ${renderTokenBarHtml(run?.usage)}
    ${renderChangedFilesDrawer(changedFiles)}
    ${activityHtml}
    ${
      run?.status === 'WAITING_APPROVAL' || run?.status === 'WAITING_QUESTION'
        ? `<div class="ag-waiting-banner">${
            run.status === 'WAITING_APPROVAL'
              ? `Waiting approval (${esc(run.pendingApproval?.toolName ?? 'tool')}${(run.pendingApprovals?.length ?? 1) > 1 ? ` · +${(run.pendingApprovals?.length ?? 1) - 1} queued` : ''}) — confirm in the chat card.`
              : `Waiting for answer${(run.pendingQuestions?.length ?? 1) > 1 ? ` (+${(run.pendingQuestions?.length ?? 1) - 1} queued)` : ''} — reply in the Antigravity chat card.`
          }</div>`
        : ''
    }
    ${
      run?.status === 'NEEDS_ASSISTANCE' && run.pendingAssistance
        ? `<div class="ag-help-banner"><div><strong>Needs Assistance</strong>${run.pendingAssistance.target ? ` -> @${esc(run.pendingAssistance.target)}` : ''}${run.pendingAssistance.seq ? ` · Board #${esc(run.pendingAssistance.seq)}` : ''}</div><div><strong>Blocker:</strong> ${esc(run.pendingAssistance.blocker)}</div><div><strong>Tried:</strong> ${esc(run.pendingAssistance.tried)}</div><div><strong>Need:</strong> ${esc(run.pendingAssistance.need)}</div></div>`
        : run?.status === 'INTERRUPTED'
          ? `<div class="ag-interrupted-banner"><strong>Interrupted</strong> — Resume session <code>${esc(run.dshSessionId ?? '')}</code> via <code>dsh_send_message</code> or delete run.</div>`
          : ''
    }
    ${replyHtml}
  `;

  const useDetailHeader = state.enteredFromBoard || state.enteredFromSwarm;
  return `
    <div class="ag-task-shell${state.enteredFromBoard ? ' from-board' : state.enteredFromSwarm ? ' from-swarm' : ''}">
      ${useDetailHeader ? boardHeader : inlineHeader}
      ${state.notice ? `<div class="ag-notice ag-error-text">${esc(state.notice)}</div>` : ''}
      ${
        state.collapsed
          ? ''
          : useDetailHeader
            ? expandedBody
            : `<div class="ag-inline-rail">
                <div class="ag-inline-meta-row">
                  ${run?.memberName ? `<span class="ag-inline-meta-member">@${esc(run.memberName)}</span>` : ''}
                  ${run?.role && !isRedundantRole(run.role, run.memberName) ? `${run?.memberName ? '<span class="ag-inline-sep" aria-hidden="true">·</span>' : ''}<span class="ag-inline-meta-role">${esc(run.role)}</span>` : ''}
                  <span class="ag-inline-meta-pills">${inlineRailPills}</span>
                </div>
                ${expandedBody}
              </div>`
      }
    </div>
  `;
}

function render(): void {
  if (state.loading) return;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle(
      'is-inline-task',
      (state.mode === 'task' && !state.enteredFromBoard) || state.mode === 'swarm',
    );
  }
  const focusId = document.activeElement?.id;
  const selStart =
    document.activeElement instanceof HTMLInputElement ? document.activeElement.selectionStart : null;
  const selEnd =
    document.activeElement instanceof HTMLInputElement ? document.activeElement.selectionEnd : null;

  root.innerHTML =
    state.mode === 'board'
      ? renderBoard()
      : state.mode === 'swarm'
        ? renderSwarmView()
        : renderTaskView();

  if (focusId === 'ag-search' || focusId === 'ag-models-search' || focusId === 'ag-board-search') {
    const inp = document.getElementById(focusId) as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      if (selStart !== null && selEnd !== null) inp.setSelectionRange(selStart, selEnd);
    }
  }
}

async function loadSelectedBoard(): Promise<void> {
  const reqBoardId = state.selectedBoardId;
  if (!reqBoardId) {
    state.boardLoading = false;
    state.boardMembers = [];
    state.boardMessages = [];
    return;
  }
  state.boardLoading = true;
  try {
    const res = await bridge.callTool<{
      boardId?: string;
      members?: BoardMemberItem[];
      messages?: BoardMessageItem[];
    }>('dsh_app_get_board', {
      boardId: reqBoardId,
      ...(state.boardChannel ? { channel: state.boardChannel } : {}),
    });
    if (state.selectedBoardId !== reqBoardId) return;
    state.boardMembers = Array.isArray(res.members) ? res.members : [];
    state.boardMessages = Array.isArray(res.messages) ? res.messages : [];
  } catch (err) {
    if (state.selectedBoardId !== reqBoardId) return;
    state.notice = err instanceof Error ? err.message : String(err);
  } finally {
    if (state.selectedBoardId === reqBoardId) state.boardLoading = false;
  }
}

function openTaskDetail(taskId: string, run: RunSummary | undefined, fromSwarm: boolean): void {
  state.mode = 'task';
  state.enteredFromBoard = !fromSwarm;
  state.enteredFromSwarm = fromSwarm;
  state.collapsed = false;
  state.promptOpen = false;
  state.expandedThoughtIds.clear();
  state.thoughtCollapsedIds.clear();
  state.traceFilter = 'all';
  state.traceShowAll = false;
  state.changedFilesOpen = true;
  state.expandedChangedPaths.clear();
  state.expandedExploreGroups.clear();
  state.expandedThoughtGroups.clear();
  state.expandedEditGroups.clear();
  state.diffsByPath.clear();
  state.diffPathErrors.clear();
  state.loadingPaths.clear();
  state.activeTaskId = taskId;
  state.run = run;
  state.events = [];
  state.lastSeq = -1;
  state.confirmKind = '';
  state.expandedIds.clear();
  render();
  void loadTimeline(taskId, true);
}

let boardLoadingInFlight = false;
let lastBoardSignature = '';
let swarmLoadingInFlight = false;
let lastSwarmSignature = '';

function computeSwarmSignature(): string {
  return JSON.stringify([
    state.swarmCleared,
    state.swarmPlan?.title ?? '',
    state.swarmPlan?.updatedAt ?? '',
    state.swarmPlan?.threads?.length ?? 0,
    state.swarmRuns.map((r) => [
      r.taskId,
      r.status,
      r.durationMs,
      r.usage?.totalTokens ?? 0,
      r.changedFiles?.length ?? 0,
      r.summary ?? '',
      r.pendingApproval?.requestId ?? '',
      r.pendingQuestion?.requestId ?? '',
      r.pendingAssistance?.blocker ?? '',
    ]),
    state.notice ?? '',
  ]);
}

async function loadSwarmRuns(silent = false): Promise<void> {
  if (swarmLoadingInFlight) return;
  swarmLoadingInFlight = true;
  if (!silent) state.busy = true;
  const wasLoading = state.loading;
  try {
    const res = await bridge.callTool<{
      rev?: number;
      conversationWidth?: string;
      runs?: RunSummary[];
      scopedRuns?: RunSummary[];
      plan?: SwarmPlanSummary | null;
    }>('dsh_app_list_runs', {
      ...(state.swarmRootConvId ? { rootConversationId: state.swarmRootConvId } : {}),
      ...(state.swarmPlan?.boardId ? { boardId: state.swarmPlan.boardId } : {}),
      limit: 100,
    });
    if (typeof res.rev === 'number' && res.rev > state.rev) state.rev = res.rev;
    applyConversationWidth(res.conversationWidth);
    if (Array.isArray(res.scopedRuns)) state.swarmRuns = res.scopedRuns;
    else if (Array.isArray(res.runs) && !state.swarmRootConvId) state.swarmRuns = res.runs;
    if (res.plan) {
      state.swarmPlan = res.plan;
      state.swarmCleared = false;
    }
    state.notice = undefined;
  } catch (err) {
    state.notice = err instanceof Error ? err.message : String(err);
  } finally {
    swarmLoadingInFlight = false;
    state.loading = false;
    if (!silent) state.busy = false;
    const sig = computeSwarmSignature();
    if (!silent || wasLoading || sig !== lastSwarmSignature) {
      lastSwarmSignature = sig;
      render();
    }
  }
}

function computeBoardSignature(): string {
  return JSON.stringify([
    state.runsList.map((r) => [r.taskId, r.status, r.durationMs, r.usage?.totalTokens ?? 0]),
    state.boards.map((b) => [b.boardId, b.lastSeq, b.messageCount]),
    state.boardMessages.length,
    state.notice ?? '',
  ]);
}

function renderWithModelAnchor(anchorKey?: string): void {
  const findRow = (): HTMLElement | null => {
    if (!anchorKey || typeof document === 'undefined') return null;
    const rows = root.querySelectorAll<HTMLElement>('.ag-model-row[data-model-key]');
    for (const row of rows) {
      if (row.dataset.modelKey === anchorKey) return row;
    }
    return null;
  };
  const beforeRow = findRow();
  const beforeTop = beforeRow ? beforeRow.getBoundingClientRect().top : null;
  render();
  if (beforeTop !== null) {
    const afterRow = findRow();
    if (afterRow) {
      const delta = afterRow.getBoundingClientRect().top - beforeTop;
      if (Math.abs(delta) > 0.5 && typeof window !== 'undefined') window.scrollBy(0, delta);
    }
  }
}

async function loadSessionModels(refresh = false): Promise<void> {
  state.modelsLoading = true;
  if (!state.sessionModels && state.boardTab === 'models') render();
  try {
    const res = await bridge.callTool<SessionModelsResponse>('dsh_app_get_session_models', {
      ...(state.modelsScopeConvId ? { conversationId: state.modelsScopeConvId } : {}),
      ...(refresh ? { refresh: true } : {}),
    });
    if (refresh) state.modelsProviderOrder = [];
    state.sessionModels = res;
    state.modelError = undefined;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const hint = /unknown tool|not found|404|not available|-32601/i.test(msg)
      ? ' Reload the agy-dsh-collab plugin to sync this backend.'
      : '';
    state.modelError = `Failed to load models (${msg}).${hint}`;
  } finally {
    state.modelsLoading = false;
    render();
  }
}

const MODELS_SAVE_DEBOUNCE_MS = 350;
let pendingModelsSave: {
  models: SessionModelPolicyEntry[];
  defaultModelKey: string;
  saveAsGlobalDefault: boolean;
  convId: string;
} | null = null;
let modelsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let modelsSaveInFlight = false;
let modelsSaveGen = 0;
let modelsEchoSuppressUntil = 0;

function syncModelsDomInPlace(opts?: { uncheckedKey?: string; anchorKey?: string }): void {
  const sm = state.sessionModels;
  if (!sm || typeof document === 'undefined') return;
  if (state.modelsCheckedOnly && opts?.uncheckedKey) {
    renderWithModelAnchor(opts.anchorKey);
    return;
  }
  const locked = isModelsLocked();
  const policyModels = sm.policy?.models ?? [];
  const policyByKey = new Map(policyModels.map((m) => [m.modelKey, m]));
  const modelsByKey = new Map((sm.models ?? []).map((m) => [modelKeyOf(m), m]));
  const defaultKey = sm.policy?.defaultModelKey || sm.defaults?.modelKey || policyModels[0]?.modelKey || '';

  for (const row of root.querySelectorAll<HTMLElement>('.ag-model-row[data-model-key]')) {
    const key = row.dataset.modelKey || '';
    const entry = policyByKey.get(key);
    const checked = Boolean(entry);
    const isDef = key === defaultKey;
    const spec = modelsByKey.get(key);
    const rowReady = spec?.keyStatus !== 'missing';
    row.classList.toggle('is-default', isDef);
    const cb = row.querySelector<HTMLInputElement>('input[data-toggle-model]');
    if (cb) {
      cb.checked = checked;
      cb.disabled = locked || !rowReady;
    }
    const sel = row.querySelector<HTMLSelectElement>('select[data-effort-model]');
    if (sel) {
      sel.disabled = !checked || locked;
      const eff = entry?.reasoningEffort || spec?.reasoning?.defaultEffort || 'high';
      if (eff && sel.value !== eff) sel.value = eff;
    }
    const star = row.querySelector<HTMLButtonElement>('[data-action="models-set-default"]');
    if (star) {
      star.disabled = !checked || locked;
      star.classList.toggle('is-default', isDef);
      star.title = isDef ? '当前默认首选模型' : '设为本 Session 默认首选';
      star.innerHTML = isDef ? STAR_FILLED : STAR_OUTLINE;
    }
  }
  const countEl = root.querySelector('.ag-tab[data-tab="models"] .ag-tab-count');
  if (countEl) countEl.textContent = String(policyModels.length);
  const checkedBtn = root.querySelector('[data-action="models-toggle-checked"]');
  if (checkedBtn) checkedBtn.textContent = `仅看已勾选 (${policyModels.length})`;
  const sumStrong = root.querySelector('.ag-models-summary strong');
  if (sumStrong) sumStrong.textContent = String(policyModels.length);
  const saveGlobalBtn = root.querySelector<HTMLButtonElement>('[data-action="models-save-global"]');
  if (saveGlobalBtn) saveGlobalBtn.disabled = locked || policyModels.length === 0;
  const toastEl = root.querySelector('.ag-models-toast');
  if (toastEl) {
    toastEl.textContent = state.modelToast || '';
    toastEl.classList.toggle('hidden', !state.modelToast);
  }
  const pill = root.querySelector<HTMLButtonElement>('.ag-model-pill');
  if (pill && sm.defaults) {
    const p = sm.defaults.provider || 'deepseek-official';
    const m = sm.defaults.model || 'deepseek-flash';
    const ef = sm.defaults.reasoningEffort || '';
    pill.title = `${p} / ${m}${ef ? ` · ${ef}` : ''}`;
    const span = pill.querySelector('span');
    if (span) span.textContent = formatCompactModel(p, m, ef);
  }
}

async function flushModelsSave(): Promise<void> {
  if (modelsSaveTimer !== null) {
    clearTimeout(modelsSaveTimer);
    modelsSaveTimer = null;
  }
  if (modelsSaveInFlight || !pendingModelsSave) return;
  const batch = pendingModelsSave;
  pendingModelsSave = null;
  const sentGen = modelsSaveGen;
  modelsSaveInFlight = true;
  state.modelSaving = true;
  try {
    const res = await bridge.callTool<SessionModelsResponse>('dsh_app_set_session_models', {
      ...(batch.convId ? { conversationId: batch.convId } : {}),
      models: batch.models,
      defaultModelKey: batch.defaultModelKey,
      ...(batch.saveAsGlobalDefault ? { saveAsGlobalDefault: true } : {}),
    });
    if (typeof res.rev === 'number' && res.rev > state.rev) state.rev = res.rev;
    modelsEchoSuppressUntil = Date.now() + 2000;
    if (sentGen === modelsSaveGen && !pendingModelsSave && batch.convId === state.modelsScopeConvId) {
      state.sessionModels = res;
      state.modelError = undefined;
      state.modelToast = batch.saveAsGlobalDefault
        ? `已设为新会话默认模型池 (首选 ${res.defaults?.modelKey || batch.defaultModelKey})`
        : `已保存 (${batch.models.length} 个可用)`;
      syncModelsDomInPlace();
    }
  } catch (err) {
    pendingModelsSave = null;
    modelsEchoSuppressUntil = 0;
    const msg = err instanceof Error ? err.message : String(err);
    state.modelError = msg;
    state.modelToast = /SESSION_LOCKED|409/.test(msg) ? '有任务运行中，完成后可修改' : undefined;
    void loadSessionModels(false);
  } finally {
    modelsSaveInFlight = false;
    state.modelSaving = false;
    if (pendingModelsSave) void flushModelsSave();
  }
}

function queueModelsSave(
  models: SessionModelPolicyEntry[],
  defaultModelKey: string,
  opts: {
    immediate?: boolean;
    saveAsGlobalDefault?: boolean;
    anchorKey?: string;
    uncheckedKey?: string;
  } = {},
): void {
  if (models.length === 0) {
    state.modelToast = '至少保留 1 个可用模型';
    syncModelsDomInPlace(opts);
    return;
  }
  if (state.sessionModels?.locked) {
    state.modelToast = '有任务运行中，完成后可修改';
    syncModelsDomInPlace(opts);
    return;
  }
  if (state.sessionModels) {
    state.sessionModels = applyOptimisticModelPolicy(state.sessionModels, models, defaultModelKey);
  }
  modelsSaveGen += 1;
  pendingModelsSave = {
    models: models.map((m) => ({ ...m })),
    defaultModelKey: state.sessionModels?.policy?.defaultModelKey || defaultModelKey,
    saveAsGlobalDefault: Boolean(
      (pendingModelsSave?.convId === state.modelsScopeConvId && pendingModelsSave.saveAsGlobalDefault) ||
        opts.saveAsGlobalDefault,
    ),
    convId: state.modelsScopeConvId,
  };
  state.modelToast = '保存中…';
  syncModelsDomInPlace(opts);
  if (modelsSaveTimer !== null) {
    clearTimeout(modelsSaveTimer);
    modelsSaveTimer = null;
  }
  if (opts.immediate) void flushModelsSave();
  else modelsSaveTimer = setTimeout(() => void flushModelsSave(), MODELS_SAVE_DEBOUNCE_MS);
}

async function loadBoard(cwd?: string, silent = false): Promise<void> {
  if (boardLoadingInFlight) return;
  boardLoadingInFlight = true;
  if (!silent) state.busy = true;
  const wasLoading = state.loading;
  try {
    const res = await bridge.callTool<{
      rev?: number;
      conversationWidth?: string;
      runs?: RunSummary[];
      projects?: ProjectGroupSummary[];
      sessions?: SessionGroupSummary[];
      boards?: BoardSummaryItem[];
    }>('dsh_app_list_runs', { ...(cwd ? { cwd } : {}), limit: 100 });
    if (typeof res.rev === 'number' && res.rev > state.rev) state.rev = res.rev;
    applyConversationWidth(res.conversationWidth);
    state.runsList = Array.isArray(res.runs) ? res.runs : [];
    state.projects = Array.isArray(res.projects) ? res.projects : [];
    state.sessions = Array.isArray(res.sessions) ? res.sessions : [];
    state.boards = Array.isArray(res.boards) ? res.boards : [];
    if (state.selectedBoardId && !state.boards.some((b) => b.boardId === state.selectedBoardId)) {
      state.selectedBoardId = '';
      state.boardChannel = '';
      state.boardMembers = [];
      state.boardMessages = [];
      state.boardLoading = false;
    }
    if (state.boardTab === 'board' && state.selectedBoardId) {
      await loadSelectedBoard();
    }
    const validIds = new Set(state.runsList.map((r) => r.taskId));
    for (const id of [...state.selectedTaskIds]) {
      if (!validIds.has(id)) state.selectedTaskIds.delete(id);
    }
    state.notice = undefined;
  } catch (err) {
    state.notice = err instanceof Error ? err.message : String(err);
  } finally {
    boardLoadingInFlight = false;
    state.loading = false;
    if (!silent) state.busy = false;
    const sig = computeBoardSignature();
    if (!silent || wasLoading || sig !== lastBoardSignature) {
      lastBoardSignature = sig;
      render();
    }
  }
}

async function loadTimeline(taskId: string, reset = false): Promise<void> {
  const afterSeq = reset ? -1 : state.lastSeq;
  try {
    const res = await bridge.callTool<{
      rev?: number;
      conversationWidth?: string;
      run?: RunSummary;
      events?: TimelineEventItem[];
    }>('dsh_app_get_timeline', { taskId, afterSeq });
    if (typeof res.rev === 'number' && res.rev > state.rev) state.rev = res.rev;
    applyConversationWidth(res.conversationWidth);
    if (res.run) state.run = res.run;
    const incoming = Array.isArray(res.events) ? res.events : [];
    if (reset) {
      state.events = incoming;
      state.lastSeq = incoming.length > 0 ? incoming[incoming.length - 1]!.seq : -1;
    } else if (incoming.length > 0) {
      const seen = new Set(state.events.map((e) => e.id));
      for (const item of incoming) {
        if (!seen.has(item.id)) state.events.push(item);
      }
      state.lastSeq = state.events[state.events.length - 1]!.seq;
    }
    state.notice = undefined;
  } catch (err) {
    state.notice = err instanceof Error ? err.message : String(err);
  } finally {
    state.loading = false;
    render();
    prefetchLatestThought();
  }
}

async function openFile(filePath: string): Promise<void> {
  const resolved = resolveWorkspaceFilePath(state.run?.cwd, filePath);
  const outcome = await bridge.openWorkspaceFile(resolved);
  if (!outcome.ok && outcome.note) {
    state.notice = outcome.note;
    render();
  }
}

async function loadEventDetail(ev: TimelineEventItem): Promise<void> {
  if (!state.activeTaskId || ev.detail || state.detailsById.has(ev.id) || !ev.hasDetail) {
    return render();
  }
  state.loadingIds.add(ev.id);
  render();
  try {
    const res = await bridge.callTool<{ event?: TimelineEventItem }>('dsh_app_get_event_detail', {
      taskId: state.activeTaskId,
      eventId: ev.id,
    });
    state.detailsById.set(ev.id, res.event?.detail ?? ev.subtitle ?? '(no additional detail)');
  } catch (err) {
    state.detailsById.set(ev.id, `Failed to load detail: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.loadingIds.delete(ev.id);
    render();
  }
}

function prefetchLatestThought(): void {
  if (state.run?.status !== 'RUNNING') return;
  const latest = latestThoughtEvent();
  if (!latest || !latest.hasDetail || latest.detail) return;
  if (state.detailsById.has(latest.id) || state.loadingIds.has(latest.id)) return;
  if (state.thoughtCollapsedIds.has(latest.id)) return;
  void loadEventDetail(latest);
}

async function toggleThought(ev: TimelineEventItem): Promise<void> {
  const expandedNow = isThoughtExpanded(ev);
  if (expandedNow) {
    state.expandedThoughtIds.delete(ev.id);
    const latest = latestThoughtEvent();
    if (state.run?.status === 'RUNNING' && latest && latest.id === ev.id) {
      state.thoughtCollapsedIds.add(ev.id);
    }
    render();
    return;
  }
  state.thoughtCollapsedIds.delete(ev.id);
  state.expandedThoughtIds.add(ev.id);
  await loadEventDetail(ev);
}

async function toggleChangedFile(relPath: string): Promise<void> {
  const entry = collectChangedFiles(state.run, state.events).find(
    (item) => item.relPath === relPath || item.filePath === relPath,
  );
  if (!entry) return;
  const key = entry.relPath;
  if (state.expandedChangedPaths.has(key)) {
    state.expandedChangedPaths.delete(key);
    render();
    return;
  }
  state.expandedChangedPaths.add(key);
  if (state.activeTaskId && !state.diffsByPath.has(key) && !state.loadingPaths.has(key)) {
    state.loadingPaths.add(key);
    state.diffPathErrors.delete(key);
    render();
    try {
      const diff = await bridge.callTool<FileDiffData>('dsh_app_get_diff', {
        taskId: state.activeTaskId,
        filePath: entry.filePath,
      });
      state.diffsByPath.set(key, diff);
    } catch (err) {
      state.diffPathErrors.set(key, err instanceof Error ? err.message : String(err));
    } finally {
      state.loadingPaths.delete(key);
      render();
    }
    return;
  }
  render();
}

async function toggleEvent(ev: TimelineEventItem): Promise<void> {
  if (ev.kind === 'analyzed' && ev.filePath && !isGlobReadEvent(ev)) {
    await openFile(ev.filePath);
    return;
  }
  if (ev.kind === 'thought') {
    await toggleThought(ev);
    return;
  }
  if (ev.kind === 'prompt') {
    if (state.expandedThoughtIds.has(ev.id)) {
      state.expandedThoughtIds.delete(ev.id);
      render();
    } else {
      state.expandedThoughtIds.add(ev.id);
      await loadEventDetail(ev);
    }
    return;
  }
  if (!ev.hasDetail && ev.kind !== 'edited') return;
  if (state.expandedIds.has(ev.id)) {
    state.expandedIds.delete(ev.id);
    render();
    return;
  }
  state.expandedIds.add(ev.id);
  if (!state.activeTaskId) {
    render();
    return;
  }
  const primaryPath = ev.kind === 'edited' ? ev.filePath || ev.changedFiles?.[0]?.path || '' : '';
  if (ev.kind === 'edited' && primaryPath && !state.diffsByEventId.has(ev.id)) {
    state.loadingIds.add(ev.id);
    render();
    try {
      const diff = await bridge.callTool<FileDiffData>('dsh_app_get_diff', {
        taskId: state.activeTaskId,
        filePath: primaryPath,
        eventId: ev.id,
      });
      state.diffsByEventId.set(ev.id, diff);
    } catch (err) {
      state.diffErrors.set(ev.id, err instanceof Error ? err.message : String(err));
    } finally {
      state.loadingIds.delete(ev.id);
      render();
    }
    return;
  }
  if (ev.hasDetail && !state.detailsById.has(ev.id)) {
    await loadEventDetail(ev);
    return;
  }
  render();
}

root.addEventListener('click', (e) => {
  const rawEl = e.target as HTMLElement | null;
  if (rawEl?.closest('input[type="checkbox"]')) return;

  const target = rawEl?.closest<HTMLElement>('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  switch (action) {
    case 'board-tab': {
      const tab = target.dataset.tab as typeof state.boardTab;
      if (tab) {
        if (state.boardTab === 'models' && tab !== 'models') {
          void flushModelsSave();
          state.modelsProviderOrder = [];
        }
        state.boardTab = tab;
        if (tab === 'models') {
          render();
          void loadSessionModels(false);
        } else if (tab === 'board' && state.selectedBoardId) {
          void loadSelectedBoard().then(() => render());
        } else {
          render();
        }
      }
      break;
    }
    case 'toggle-project': {
      const pid = target.dataset.projectId;
      if (!pid) break;
      if (state.collapsedProjects.has(pid)) state.collapsedProjects.delete(pid);
      else state.collapsedProjects.add(pid);
      render();
      break;
    }
    case 'toggle-session': {
      const convId = target.dataset.sessionId;
      if (!convId) break;
      if (state.collapsedSessions.has(convId)) state.collapsedSessions.delete(convId);
      else state.collapsedSessions.add(convId);
      render();
      break;
    }
    case 'toggle-subagent': {
      const subKey = target.dataset.subagentKey;
      if (!subKey) break;
      if (state.collapsedSubagents.has(subKey)) state.collapsedSubagents.delete(subKey);
      else state.collapsedSubagents.add(subKey);
      render();
      break;
    }
    case 'toggle-filters':
      state.filtersOpen = !state.filtersOpen;
      render();
      break;
    case 'toggle-model-menu':
      if (state.boardTab === 'models') {
        void flushModelsSave();
        state.modelsProviderOrder = [];
      }
      state.boardTab = state.boardTab === 'models' ? 'runs' : 'models';
      if (state.boardTab === 'models') void loadSessionModels(false);
      render();
      break;
    case 'models-refresh':
      void flushModelsSave().then(() => loadSessionModels(true));
      break;
    case 'models-toggle-checked':
      state.modelsCheckedOnly = !state.modelsCheckedOnly;
      render();
      break;
    case 'models-save-global': {
      const sm = state.sessionModels;
      const entries = (sm?.policy?.models ?? []).map((m) => ({ ...m }));
      queueModelsSave(entries, sm?.policy?.defaultModelKey || entries[0]?.modelKey || '', {
        immediate: true,
        saveAsGlobalDefault: true,
      });
      break;
    }
    case 'models-set-default': {
      const key = target.dataset.modelKey;
      const sm = state.sessionModels;
      const entries = (sm?.policy?.models ?? []).map((m) => ({ ...m }));
      if (key && entries.some((m) => m.modelKey === key)) {
        queueModelsSave(entries, key, { anchorKey: key });
      }
      break;
    }
    case 'refresh-board':
      void flushModelsSave().then(() => loadSessionModels(true));
      void loadBoard(state.cwdFilter || undefined);
      break;
    case 'toggle-select':
      state.selectMode = !state.selectMode;
      state.confirmKind = '';
      if (state.selectMode) state.boardTab = 'runs';
      else state.selectedTaskIds.clear();
      render();
      break;
    case 'exit-select':
      state.selectMode = false;
      state.confirmKind = '';
      state.selectedTaskIds.clear();
      render();
      break;
    case 'ask-delete-selected':
      if (state.selectedTaskIds.size > 0) {
        state.confirmKind = 'selected';
        render();
      }
      break;
    case 'confirm-delete-selected': {
      const ids = [...state.selectedTaskIds];
      state.confirmKind = '';
      if (ids.length === 0) break;
      state.busy = true;
      render();
      void bridge
        .callTool('dsh_app_delete_runs', { taskIds: ids })
        .then(() => {
          state.selectedTaskIds.clear();
          state.selectMode = false;
          return loadBoard(state.cwdFilter || undefined);
        })
        .catch((err) => {
          state.notice = err instanceof Error ? err.message : String(err);
          state.busy = false;
          render();
        });
      break;
    }
    case 'open-run': {
      const taskId = target.dataset.taskId;
      if (!taskId) break;
      if (state.selectMode && state.boardTab === 'runs') {
        const run = state.runsList.find((r) => r.taskId === taskId);
        if (run && !isActiveStatus(run.status)) {
          if (state.selectedTaskIds.has(taskId)) state.selectedTaskIds.delete(taskId);
          else state.selectedTaskIds.add(taskId);
          render();
        }
        break;
      }
      openTaskDetail(taskId, state.runsList.find((r) => r.taskId === taskId), false);
      break;
    }
    case 'open-swarm-run': {
      const taskId = target.dataset.taskId;
      if (!taskId) break;
      state.swarmInspectTaskId = taskId;
      openTaskDetail(taskId, state.swarmRuns.find((r) => r.taskId === taskId), true);
      break;
    }
    case 'back-swarm':
      state.mode = 'swarm';
      state.enteredFromSwarm = false;
      state.confirmKind = '';
      render();
      void loadSwarmRuns(true).then(() => {
        if (!isTerminalSwarmCard()) void runEventWaitLoop();
      });
      break;
    case 'refresh-swarm':
      void loadSwarmRuns(false).then(() => {
        if (!isTerminalSwarmCard()) void runEventWaitLoop();
      });
      break;
    case 'toggle-swarm-show-all':
      state.swarmShowAll = !state.swarmShowAll;
      render();
      break;
    case 'back-board':
      state.mode = 'board';
      state.enteredFromSwarm = false;
      state.confirmKind = '';
      render();
      void loadBoard(state.cwdFilter || undefined);
      break;
    case 'refresh-task':
      if (state.activeTaskId) {
        void loadTimeline(state.activeTaskId, true).then(() => {
          if (!isTerminalInlineTask()) void runEventWaitLoop();
        });
      }
      break;
    case 'toggle-collapse':
      state.collapsed = !state.collapsed;
      render();
      break;
    case 'toggle-group':
      state.groupOpen = !state.groupOpen;
      render();
      break;
    case 'toggle-prompt':
      state.promptOpen = !state.promptOpen;
      render();
      break;
    case 'toggle-changed':
      state.changedFilesOpen = !state.changedFilesOpen;
      render();
      break;
    case 'toggle-changed-file':
      if (target.dataset.path) void toggleChangedFile(target.dataset.path);
      break;
    case 'toggle-explore-group': {
      const groupId = target.dataset.groupId;
      if (!groupId) break;
      if (state.expandedExploreGroups.has(groupId)) state.expandedExploreGroups.delete(groupId);
      else state.expandedExploreGroups.add(groupId);
      render();
      break;
    }
    case 'toggle-thought-group': {
      const groupId = target.dataset.groupId;
      if (!groupId) break;
      if (state.expandedThoughtGroups.has(groupId)) state.expandedThoughtGroups.delete(groupId);
      else state.expandedThoughtGroups.add(groupId);
      render();
      break;
    }
    case 'toggle-edit-group': {
      const groupId = target.dataset.groupId;
      if (!groupId) break;
      if (state.expandedEditGroups.has(groupId)) state.expandedEditGroups.delete(groupId);
      else state.expandedEditGroups.add(groupId);
      render();
      break;
    }
    case 'toggle-trace-show-all': {
      state.traceShowAll = !state.traceShowAll;
      render();
      break;
    }
    case 'expand-trace-middle': {
      state.traceShowAll = true;
      render();
      break;
    }
    case 'open-board': {
      const boardId = target.dataset.boardId;
      if (!boardId) break;
      state.selectedBoardId = boardId;
      state.boardChannel = '';
      state.boardMembers = [];
      state.boardMessages = [];
      state.expandedBoardSeqs.clear();
      state.boardLoading = true;
      render();
      void loadSelectedBoard().then(() => render());
      break;
    }
    case 'back-board-list': {
      state.selectedBoardId = '';
      state.boardChannel = '';
      state.boardMembers = [];
      state.boardMessages = [];
      state.expandedBoardSeqs.clear();
      state.boardLoading = false;
      render();
      break;
    }
    case 'toggle-board-msg': {
      const seq = Number(target.dataset.seq);
      if (!Number.isFinite(seq)) break;
      if (state.expandedBoardSeqs.has(seq)) state.expandedBoardSeqs.delete(seq);
      else state.expandedBoardSeqs.add(seq);
      render();
      break;
    }
    case 'board-jump-latest': {
      const rows = root.querySelectorAll('.ag-board-msg');
      const last = rows.length > 0 ? rows[rows.length - 1] : null;
      if (last && typeof last.scrollIntoView === 'function') {
        last.scrollIntoView({ behavior: 'smooth', block: 'end' });
      } else if (typeof window !== 'undefined') {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
      }
      break;
    }
    case 'trace-filter': {
      const filter = target.dataset.filter as TraceFilter | undefined;
      if (filter === 'all' || filter === 'edits' || filter === 'commands') {
        state.traceFilter = filter;
        render();
      }
      break;
    }
    case 'toggle-thought': {
      const ev = state.events.find((item) => item.id === target.dataset.eventId);
      if (ev) void toggleThought(ev);
      break;
    }
    case 'open-file':
      e.preventDefault();
      if (target.dataset.file) void openFile(target.dataset.file);
      break;
    case 'toggle-event': {
      const ev = state.events.find((item) => item.id === target.dataset.eventId);
      if (ev) void toggleEvent(ev);
      break;
    }
    case 'ask-clean':
      state.confirmKind = 'completed';
      render();
      break;
    case 'ask-delete':
      state.confirmKind = 'single';
      render();
      break;
    case 'cancel-confirm':
      state.confirmKind = '';
      render();
      break;
    case 'confirm-clean':
      state.confirmKind = '';
      state.busy = true;
      render();
      void bridge
        .callTool('dsh_app_delete_runs', { mode: 'completed' })
        .then(() => {
          state.selectedTaskIds.clear();
          state.selectMode = false;
          return loadBoard(state.cwdFilter || undefined);
        })
        .catch((err) => {
          state.notice = err instanceof Error ? err.message : String(err);
          state.busy = false;
          render();
        });
      break;
    case 'confirm-delete':
      state.confirmKind = '';
      if (!state.activeTaskId) break;
      state.busy = true;
      render();
      void bridge
        .callTool('dsh_app_delete_runs', { taskIds: [state.activeTaskId] })
        .then(() => {
          state.run = undefined;
          state.events = [];
          state.activeTaskId = '';
          state.mode = 'board';
          return loadBoard(state.cwdFilter || undefined);
        })
        .catch((err) => {
          state.notice = err instanceof Error ? err.message : String(err);
          state.busy = false;
          render();
        });
      break;
  }
});

root.addEventListener('input', (e) => {
  const el = e.target as HTMLElement | null;
  if (el?.id === 'ag-search' && el instanceof HTMLInputElement) {
    state.search = el.value;
    render();
  } else if (el?.id === 'ag-models-search' && el instanceof HTMLInputElement) {
    state.modelsSearch = el.value;
    render();
  } else if (el?.id === 'ag-board-search' && el instanceof HTMLInputElement) {
    state.boardSearch = el.value;
    render();
  }
});

root.addEventListener('change', (e) => {
  const el = e.target as HTMLElement | null;
  if (el instanceof HTMLInputElement && el.type === 'checkbox') {
    if (el.id === 'ag-select-all') {
      const deletable = getFilteredRuns().filter((r) => !isActiveStatus(r.status));
      if (el.checked) {
        for (const r of deletable) state.selectedTaskIds.add(r.taskId);
      } else {
        for (const r of deletable) state.selectedTaskIds.delete(r.taskId);
      }
      render();
      return;
    }
    const checkTask = el.dataset.checkTask;
    if (checkTask) {
      if (el.checked) state.selectedTaskIds.add(checkTask);
      else state.selectedTaskIds.delete(checkTask);
      render();
      return;
    }
    const checkProject = el.dataset.checkProject;
    if (checkProject) {
      const projRuns = getFilteredRuns().filter(
        (r) => sessionMetaOfRun(r).projectId === checkProject && !isActiveStatus(r.status),
      );
      if (el.checked) {
        for (const r of projRuns) state.selectedTaskIds.add(r.taskId);
      } else {
        for (const r of projRuns) state.selectedTaskIds.delete(r.taskId);
      }
      render();
      return;
    }
    const checkSession = el.dataset.checkSession;
    if (checkSession) {
      const sessRuns = getFilteredRuns().filter(
        (r) => sessionMetaOfRun(r).convId === checkSession && !isActiveStatus(r.status),
      );
      if (el.checked) {
        for (const r of sessRuns) state.selectedTaskIds.add(r.taskId);
      } else {
        for (const r of sessRuns) state.selectedTaskIds.delete(r.taskId);
      }
      render();
      return;
    }
    const checkSubagent = el.dataset.checkSubagent;
    if (checkSubagent) {
      const subRuns = getFilteredRuns().filter((r) => {
        const meta = sessionMetaOfRun(r);
        return `${meta.convId}::${meta.subId || ''}` === checkSubagent && !isActiveStatus(r.status);
      });
      if (el.checked) {
        for (const r of subRuns) state.selectedTaskIds.add(r.taskId);
      } else {
        for (const r of subRuns) state.selectedTaskIds.delete(r.taskId);
      }
      render();
      return;
    }
    const toggleModel = el.dataset.toggleModel;
    if (toggleModel) {
      const sm = state.sessionModels;
      const current = (sm?.policy?.models ?? []).map((m) => ({ ...m }));
      const spec = (sm?.models ?? []).find((m) => modelKeyOf(m) === toggleModel);
      if (!spec) return;
      const key = modelKeyOf(spec);
      if (el.checked) {
        if (!current.some((m) => m.modelKey === key)) {
          current.push({
            modelKey: key,
            provider: spec.provider,
            model: spec.id,
            reasoningEffort:
              spec.supportsReasoning && spec.reasoning?.defaultEffort
                ? spec.reasoning.defaultEffort
                : 'off',
          });
        }
        queueModelsSave(current, sm?.policy?.defaultModelKey || key, { anchorKey: key });
      } else {
        const next = current.filter((m) => m.modelKey !== key);
        if (next.length === 0) {
          el.checked = true;
          state.modelToast = '至少保留 1 个可用模型';
          syncModelsDomInPlace({ anchorKey: key });
          return;
        }
        const existingDefault = sm?.policy?.defaultModelKey || '';
        const defKey =
          existingDefault && next.some((m) => m.modelKey === existingDefault)
            ? existingDefault
            : next[0]!.modelKey;
        queueModelsSave(next, defKey, { anchorKey: key, uncheckedKey: key });
      }
      return;
    }
  }
  if (el instanceof HTMLSelectElement && el.dataset.effortModel) {
    const key = el.dataset.effortModel;
    const sm = state.sessionModels;
    const entries = (sm?.policy?.models ?? []).map((m) =>
      m.modelKey === key ? { ...m, reasoningEffort: el.value } : { ...m },
    );
    queueModelsSave(entries, sm?.policy?.defaultModelKey || entries[0]?.modelKey || '', { anchorKey: key });
    return;
  }
  if (el?.id === 'ag-status-filter' && el instanceof HTMLSelectElement) {
    state.statusFilter = el.value as typeof state.statusFilter;
    render();
  } else if (el?.id === 'ag-cwd-filter' && el instanceof HTMLSelectElement) {
    state.cwdFilter = el.value;
    void loadBoard(state.cwdFilter || undefined);
  } else if (el?.id === 'ag-board-cwd-filter' && el instanceof HTMLSelectElement) {
    state.cwdFilter = el.value;
    void loadBoard(state.cwdFilter || undefined);
  } else if (el?.id === 'ag-board-select' && el instanceof HTMLSelectElement) {
    state.selectedBoardId = el.value;
    state.boardChannel = '';
    void loadSelectedBoard().then(() => render());
  } else if (el?.id === 'ag-board-channel' && el instanceof HTMLSelectElement) {
    state.boardChannel = el.value;
    void loadSelectedBoard().then(() => render());
  } else if (el?.id === 'ag-models-scope' && el instanceof HTMLSelectElement) {
    const nextScope = el.value;
    void flushModelsSave().then(() => {
      state.modelsScopeConvId = nextScope;
      state.modelsProviderOrder = [];
      state.sessionModels = undefined;
      state.modelError = undefined;
      state.modelToast = undefined;
      void loadSessionModels(false);
    });
  }
});

let waitLoopActive = false;
let waitErrorStreak = 0;

function isTerminalInlineTask(): boolean {
  return (
    state.mode === 'task' &&
    !state.enteredFromBoard &&
    !state.enteredFromSwarm &&
    isTerminalTaskStatus(state.run?.status)
  );
}

function isTerminalSwarmCard(): boolean {
  if (state.swarmCleared) return true;
  const waveRuns = selectSwarmCardRuns(state.swarmRuns, state.swarmPlan);
  if (waveRuns.length > 0) {
    return waveRuns.every((r) => isTerminalTaskStatus(r.status));
  }
  const updatedMs = state.swarmPlan?.updatedAt ? Date.parse(state.swarmPlan.updatedAt) : NaN;
  return Number.isFinite(updatedMs) && Date.now() - updatedMs > 10 * 60 * 1000;
}

function isTerminalCurrentView(): boolean {
  return isTerminalInlineTask() || (state.mode === 'swarm' && isTerminalSwarmCard());
}

async function runEventWaitLoop(): Promise<void> {
  if (waitLoopActive) return;
  waitLoopActive = true;
  try {
    while (typeof document === 'undefined' || !document.hidden) {
      if (isTerminalCurrentView()) break;
      try {
        const res = await bridge.callWaitTool<{ changed?: boolean; rev?: number; scope?: string }>(
          'dsh_app_wait_change',
          { sinceRev: state.rev, timeoutMs: 25_000 },
        );
        waitErrorStreak = 0;
        if (!res) break;
        if (typeof res.rev === 'number' && res.rev > state.rev) {
          state.rev = res.rev;
        }
        if (typeof document !== 'undefined' && document.hidden) break;
        if (res.changed) {
          if (state.mode === 'task' && state.activeTaskId) {
            await loadTimeline(state.activeTaskId, false);
            if (isTerminalInlineTask()) break;
          } else if (state.mode === 'swarm') {
            await loadSwarmRuns(true);
            if (isTerminalSwarmCard()) break;
          } else if (state.mode === 'board' && !state.confirmKind) {
            await loadBoard(state.cwdFilter || undefined, true);
          }
          if (
            state.mode === 'board' &&
            state.boardTab === 'models' &&
            !pendingModelsSave &&
            !modelsSaveInFlight &&
            Date.now() >= modelsEchoSuppressUntil
          ) {
            await loadSessionModels(false);
          }
        }
      } catch {
        waitErrorStreak = Math.min(waitErrorStreak + 1, 3);
        const delayMs = waitErrorStreak === 1 ? 3000 : waitErrorStreak === 2 ? 8000 : 15000;
        await new Promise((r) => setTimeout(r, delayMs));
        if (typeof document !== 'undefined' && document.hidden) break;
      }
    }
  } finally {
    waitLoopActive = false;
  }
}

function wakeRefreshAndLoop(): void {
  if (typeof document !== 'undefined' && document.hidden) return;
  if (isTerminalCurrentView()) return;
  if (state.mode === 'task' && state.activeTaskId) {
    void loadTimeline(state.activeTaskId, false);
  } else if (state.mode === 'swarm') {
    void loadSwarmRuns(true);
  } else if (state.mode === 'board' && !state.confirmKind) {
    void loadBoard(state.cwdFilter || undefined, true);
  }
  void runEventWaitLoop();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wakeRefreshAndLoop();
  });
}
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    wakeRefreshAndLoop();
  });
}

void bridge
  .connect({
    onToolInput: (args) => {
      if (typeof args.taskId === 'string' && args.taskId) {
        state.mode = 'task';
        state.enteredFromBoard = false;
        state.enteredFromSwarm = false;
        state.collapsed = true;
        state.traceShowAll = false;
        state.expandedThoughtGroups.clear();
        state.expandedEditGroups.clear();
        state.activeTaskId = args.taskId;
        state.lastSeq = -1;
        void loadTimeline(args.taskId, true);
      } else if (typeof args.prompt === 'string') {
        const parentConvId =
          typeof args.parentConversationId === 'string' ? args.parentConversationId.trim() : '';
        const convId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
        state.mode = 'task';
        state.enteredFromBoard = false;
        state.enteredFromSwarm = false;
        state.collapsed = true;
        state.run = {
          taskId: 'pending',
          title: args.prompt.slice(0, 64),
          cwd: typeof args.cwd === 'string' ? args.cwd : '',
          memberName: typeof args.name === 'string' ? args.name : undefined,
          role: typeof args.role === 'string' ? args.role : undefined,
          agyConversationId: convId || undefined,
          parentConversationId: parentConvId || undefined,
          lineageRole: parentConvId && parentConvId !== convId ? 'subagent' : undefined,
          status: 'RUNNING',
          durationMs: 0,
        };
        state.loading = false;
        render();
      } else if (args.goal || args.title || args.threads || args.clear) {
        state.mode = 'swarm';
        state.enteredFromBoard = false;
        state.enteredFromSwarm = false;
        state.swarmCleared = Boolean(args.clear);
        if (!args.clear) {
          const goalObj =
            args.goal && typeof args.goal === 'object'
              ? (args.goal as { title?: string; line?: string })
              : undefined;
          state.swarmPlan = {
            title:
              typeof args.title === 'string' && args.title.trim()
                ? args.title.trim()
                : goalObj?.title || 'Swarm Nodes',
            ...(goalObj?.title ? { goal: { title: goalObj.title, line: goalObj.line } } : {}),
            ...(Array.isArray(args.threads)
              ? { threads: args.threads as SwarmPlanSummary['threads'] }
              : {}),
            ...(typeof args.boardId === 'string' ? { boardId: args.boardId } : {}),
          };
        } else {
          state.swarmPlan = null;
        }
        state.loading = false;
        render();
      }
    },
    onToolResult: (result) => {
      const sc = (result.structuredContent ?? {}) as {
        view?: string;
        rev?: number;
        conversationWidth?: string;
        taskId?: string;
        cwdFilter?: string | null;
        rootConversationId?: string;
        plan?: SwarmPlanSummary | null;
        cleared?: boolean;
        runs?: RunSummary[];
        projects?: ProjectGroupSummary[];
        sessions?: SessionGroupSummary[];
        boards?: BoardSummaryItem[];
      };
      if (typeof sc.rev === 'number' && sc.rev > state.rev) state.rev = sc.rev;
      applyConversationWidth(sc.conversationWidth);
      if (sc.view === 'board') {
        state.mode = 'board';
        if (sc.cwdFilter) state.cwdFilter = sc.cwdFilter;
        if (Array.isArray(sc.runs)) state.runsList = sc.runs;
        if (Array.isArray(sc.projects)) state.projects = sc.projects;
        if (Array.isArray(sc.sessions)) state.sessions = sc.sessions;
        if (Array.isArray(sc.boards)) state.boards = sc.boards;
        state.loading = false;
        lastBoardSignature = computeBoardSignature();
        render();
        void loadSessionModels(false);
        void loadBoard(sc.cwdFilter ?? undefined, true);
        void runEventWaitLoop();
      } else if (sc.view === 'swarm') {
        state.mode = 'swarm';
        state.enteredFromBoard = false;
        state.enteredFromSwarm = false;
        state.swarmShowAll = false;
        state.swarmRootConvId = sc.rootConversationId || '';
        state.swarmPlan = sc.plan ?? null;
        state.swarmCleared = Boolean(sc.cleared);
        state.swarmRuns = Array.isArray(sc.runs) ? sc.runs : [];
        state.loading = false;
        lastSwarmSignature = computeSwarmSignature();
        render();
        if (!isTerminalSwarmCard()) {
          if (state.swarmRootConvId && !Array.isArray(sc.runs)) {
            void loadSwarmRuns(true);
          }
          void runEventWaitLoop();
        }
      } else if (sc.taskId) {
        state.mode = 'task';
        state.enteredFromBoard = false;
        state.enteredFromSwarm = false;
        if (state.activeTaskId !== sc.taskId) {
          state.collapsed = true;
          state.promptOpen = false;
          state.expandedThoughtIds.clear();
          state.thoughtCollapsedIds.clear();
          state.traceFilter = 'all';
          state.changedFilesOpen = true;
          state.expandedChangedPaths.clear();
          state.expandedExploreGroups.clear();
          state.diffsByPath.clear();
          state.diffPathErrors.clear();
          state.loadingPaths.clear();
        }
        state.activeTaskId = sc.taskId;
        state.lastSeq = -1;
        void loadTimeline(sc.taskId, true).then(() => {
          if (!isTerminalInlineTask()) void runEventWaitLoop();
        });
      }
    },
    onToolCancelled: () => {
      state.notice = 'Tool call was cancelled.';
      state.loading = false;
      render();
    },
  })
  .then(() => {
    if (state.mode === 'board') {
      void loadSessionModels(false);
      void loadBoard().then(() => runEventWaitLoop());
    } else if (!isTerminalCurrentView()) {
      void runEventWaitLoop();
    }
  })
  .catch((err) => {
    state.notice = err instanceof Error ? err.message : String(err);
    state.loading = false;
    render();
  });
