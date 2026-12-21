import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileTypeIcon } from './file-icons';
import { ensureCollabStyles } from './styles';
import {
  buildTraceItems,
  cleanPreviewText,
  cleanRunTitle,
  collectChangedFiles,
  compactTraceItems,
  DSH_CONTENT_WIDTH_DEFAULT_MAX,
  DSH_CONTENT_WIDTH_PREF_KEY,
  formatBoardMessageDisplay,
  formatCompactModel,
  formatDuration,
  formatFilePathParts,
  formatRelativeTime,
  formatTokens,
  groupMembersByProject,
  isGlobReadEvent,
  isPseudoPermissionEvent,
  parseMarkdownBlocks,
  parseUnifiedDiff,
  readDshContentWidthPreference,
  resolveDshContentWidth,
  shortCwd,
  splitMentionSegments,
  summarizeExploreGroup,
  type ChangedFileEntry,
  type TraceFilter,
  type TraceNode,
} from './ui-utils';
import {
  BrandWhaleEmblem,
  PixelWhaleSvg,
  PixelWhaleTile,
  appendDeptToRoleLabel,
  resolveWhaleRole,
  whaleKindFor,
} from './whales';

const NS = 'agy-collab';
const PANEL_ID = 'agy-collab';

const zh = {
  panel: 'AGY 协同',
  brandShort: 'DSH Collab',
  title: 'Antigravity × DSH 协同展示板',
  allWorkspaces: '全部工作区',
  allStatus: '全部状态',
  running: '运行/待处理',
  completed: '已完成',
  failed: '失败/中断',
  refresh: '刷新',
  live: '实时同步',
  paused: '已暂停',
  selectMode: '批量管理',
  done: '完成',
  selectAll: '全选',
  deleteSelected: '删除所选',
  cleanCompleted: '清理已完成',
  confirmClean: '清理所有已完成记录与隔离会话？',
  deleteRun: '删除记录',
  confirmDelete: '确认删除此任务及其 DSH 会话？',
  confirm: '确认',
  cancel: '取消',
  emptyTitle: '准备就绪 · 等待 Antigravity 协同任务',
  emptyDesc: '在 Antigravity 主会话或子代理中调用 dsh_dispatch 派发编程与协作任务后，这里将实时展示执行轨迹、变更 Diff、成员角色与共享消息板。所有运行产物与会话与个人工作区完全隔离。',
  watching: '持续监听隔离协同目录…',
  featPermTitle: '四档原生权限门',
  featPermDesc: 'read-only / workspace-write / auto EXP / 受控 full-access 与多审批队列。',
  featWtTitle: '可选 Git Worktree 隔离',
  featWtDesc: '并行改动互不冲突，支持 Diff 审阅、安全 Merge / Cherry-pick 与防误删保护。',
  featBoardTitle: '0-Token 共享消息板',
  featBoardDesc: '支持 #seq、频道过滤、@mention 唤醒与标准化 NEEDS_ASSISTANCE 向上求助。',
  featHealTitle: '血缘聚合与崩溃自愈',
  featHealDesc: '自动汇聚主/子会话任务，宿主退出自动标为 INTERRUPTED 并支持一键续跑。',
  selectPrompt: '请在左侧列表选择一条任务，查看完整思考轨迹、文件 Diff、Token 分布与执行总结。',
  tokens: 'Token 用量分布',
  turns: '轮次明细',
  timeline: '执行时间线',
  changedFiles: '变更文件',
  assistantReply: '执行总结',
  isolatedDir: '隔离目录',
  copied: '已复制到剪贴板',
  copyPath: '已复制文件路径',
  tabRuns: '任务',
  tabMembers: '成员',
  tabTeamTasks: '团队任务',
  tabBoard: '共享板',
  searchPlaceholder: '搜索任务、成员、模型…',
  kpiActive: '活跃',
  kpiCompleted: '已完成',
  kpiMembers: '协同成员',
  kpiTokens: '累计 Tokens',
  wsUnit: '工作区',
  cacheHit: '缓存命中',
  cacheShort: '缓存',
  tokIn: '输入',
  tokCache: '缓存',
  tokReason: '推理',
  tokOut: '输出',
  waitingTitle: '等待人工交互',
  waitingDesc: '请在 Antigravity 对话卡片中确认审批或回答提问。',
  needsAssistance: '需要上级协助',
  interrupted: '宿主中断（保留会话可续跑）',
  allChannels: '全部频道',
  boardEmpty: '该消息板暂无消息。',
  noMatches: '没有匹配的协同任务。',
  noDiff: '暂无记录的 Diff 行。',
  loadingDiff: '加载 Diff 中…',
  noMembers: '暂无协同成员记录。',
  noTimeline: '暂无时间线事件。',
  queuedMore: '条排队中',
  promptFromParent: '来自主会话的指令',
  idsToggle: '标识 ID',
  openFile: '打开文件',
  showMoreFiles: '展开其余',
  fileUnit: '文件',
  filesUnit: '个文件',
  filterAll: '全部',
  filterEdits: '编辑',
  filterCommands: '命令',
  stepsUnit: '步',
  exploredVerb: '探索了',
  thoughtVerb: '思考',
  quickNotes: '条简短记录',
  editedVerb: '编辑',
  analyzedVerb: '查看',
  ranVerb: '运行',
  listedWorkspace: '列出工作区文件',
  showIntermediate: '展开其余',
  intermediateSteps: '个中间步骤',
  conciseView: '收起中间步骤',
  showAllSteps: '展开全部步骤',
  statusRunning: '运行中',
  statusWaiting: '等待处理',
  statusHelp: '需要协助',
  statusInterrupted: '已中断',
  statusFailed: '失败',
  statusCancelled: '已取消',
  helpBlocker: '阻塞项：',
  helpTried: '已尝试：',
  helpNeed: '需要协助：',
  helpBadge: '求助',
  boardShowMore: '展开全文',
  boardShowLess: '收起',
  boardLatest: '最新',
  allProjects: '全部项目',
  membersUnit: '位成员',
  runsCountSuffix: '次运行',
  activeShort: '活跃',
  resizeWidthHint: '拖动调整内容宽度，双击恢复默认',
};

const en: typeof zh = {
  panel: 'AGY Collab',
  brandShort: 'DSH Collab',
  title: 'Antigravity × DSH Collab Board',
  allWorkspaces: 'All Workspaces',
  allStatus: 'All Statuses',
  running: 'Active / Waiting',
  completed: 'Completed',
  failed: 'Failed / Interrupted',
  refresh: 'Refresh',
  live: 'Live',
  paused: 'Paused',
  selectMode: 'Select',
  done: 'Done',
  selectAll: 'Select all',
  deleteSelected: 'Delete selected',
  cleanCompleted: 'Clean Completed',
  confirmClean: 'Delete all completed runs and isolated sessions?',
  deleteRun: 'Delete Run',
  confirmDelete: 'Delete this run and its isolated DSH session?',
  confirm: 'Confirm',
  cancel: 'Cancel',
  emptyTitle: 'Ready · Waiting for Antigravity Collab Runs',
  emptyDesc: 'Dispatch coding tasks or Agent Teams via dsh_dispatch from Antigravity to inspect live thinking, inline diffs, member status, and shared boards here. Completely isolated from your personal DSH sessions.',
  watching: 'Watching isolated collaboration directory…',
  featPermTitle: '4-Tier Permission Presets',
  featPermDesc: 'read-only / workspace-write / auto EXP / gated full-access with FIFO queues.',
  featWtTitle: 'Optional Git Worktree Isolation',
  featWtDesc: 'Safe parallel edits with diff inspection, merge / cherry-pick, and cleanup guard.',
  featBoardTitle: '0-Token Shared Message Board',
  featBoardDesc: 'Monotonic #seq, channels, @mention auto-wake & standardized NEEDS_ASSISTANCE.',
  featHealTitle: 'Lineage & Crash Self-Heal',
  featHealDesc: 'Aggregates child subagent runs and heals orphaned processes to INTERRUPTED.',
  selectPrompt: 'Select a run on the left to inspect its thinking trace, diffs, token breakdown, and summary.',
  tokens: 'Token Distribution',
  turns: 'Turns',
  timeline: 'Execution Trace',
  changedFiles: 'Changed Files',
  assistantReply: 'Summary',
  isolatedDir: 'Isolated Home',
  copied: 'Copied to clipboard',
  copyPath: 'Copied file path',
  tabRuns: 'Runs',
  tabMembers: 'Members',
  tabTeamTasks: 'Tasks',
  tabBoard: 'Board',
  searchPlaceholder: 'Search runs, members, models…',
  kpiActive: 'Active',
  kpiCompleted: 'Completed',
  kpiMembers: 'Members',
  kpiTokens: 'Total Tokens',
  wsUnit: 'ws',
  cacheHit: 'cache hit',
  cacheShort: 'cache',
  tokIn: 'In',
  tokCache: 'Cache',
  tokReason: 'Reason',
  tokOut: 'Out',
  waitingTitle: 'Action Required',
  waitingDesc: 'Confirm the approval or answer the question in the Antigravity chat card.',
  needsAssistance: 'Needs Assistance',
  interrupted: 'Interrupted (Resumable)',
  allChannels: 'All Channels',
  boardEmpty: 'No messages on this board yet.',
  noMatches: 'No matching collaborative runs.',
  noDiff: 'No diff lines recorded for this file.',
  loadingDiff: 'Loading diff…',
  noMembers: 'No collaborative members recorded yet.',
  noTimeline: 'No timeline events recorded.',
  queuedMore: 'queued',
  promptFromParent: 'Message from Parent Agent',
  idsToggle: 'Run IDs',
  openFile: 'Open file',
  showMoreFiles: 'Show remaining',
  fileUnit: 'file',
  filesUnit: 'files',
  filterAll: 'All',
  filterEdits: 'Edits',
  filterCommands: 'Commands',
  stepsUnit: 'steps',
  exploredVerb: 'Explored',
  thoughtVerb: 'Thought',
  quickNotes: 'quick notes',
  editedVerb: 'Edited',
  analyzedVerb: 'Analyzed',
  ranVerb: 'Ran',
  listedWorkspace: 'Listed workspace files',
  showIntermediate: 'Show',
  intermediateSteps: 'intermediate steps',
  conciseView: 'Concise view',
  showAllSteps: 'Show all steps',
  statusRunning: 'Running',
  statusWaiting: 'Waiting',
  statusHelp: 'Needs Help',
  statusInterrupted: 'Interrupted',
  statusFailed: 'Failed',
  statusCancelled: 'Cancelled',
  helpBlocker: 'Blocker:',
  helpTried: 'Tried:',
  helpNeed: 'Need:',
  helpBadge: 'help',
  boardShowMore: 'Show more',
  boardShowLess: 'Show less',
  boardLatest: 'Latest',
  allProjects: 'All Projects',
  membersUnit: 'members',
  runsCountSuffix: 'runs',
  activeShort: 'active',
  resizeWidthHint: 'Drag to resize content width, double-click to reset',
};

interface RunMember {
  id: string;
  name: string;
  role?: string;
  kind: 'executor' | 'subagent';
  sessionId: string;
  provider?: string;
  model?: string;
  status: string;
  activity?: string;
}

interface TeamTask {
  id: string;
  subject: string;
  status: string;
  owner?: string;
  writeScopes?: string[];
}

interface RunItem {
  taskId: string;
  title: string;
  prompt: string;
  cwd: string;
  dshSessionId: string;
  childSessionIds?: string[];
  provider?: string;
  model: string;
  reasoningEffort?: string;
  permissionMode?: string;
  workspaceMode?: string;
  worktree?: { repoRoot?: string; branch: string; status: string; worktreePath?: string };
  lineageRole?: string;
  lineageLabel?: string;
  boardId?: string;
  memberName?: string;
  role?: string;
  teamEnabled?: boolean;
  members?: RunMember[];
  teamTasks?: TeamTask[];
  stats?: { exploredFiles: number; commandsRun: number; editedFiles: number; thoughts: number; subagents: number };
  pendingApproval?: { requestId: string; toolName: string; reason?: string; command?: string };
  pendingApprovals?: Array<{ requestId: string }>;
  pendingQuestion?: { requestId: string; questions: Array<{ id: string; question: string }> };
  pendingQuestions?: Array<{ requestId: string }>;
  pendingAssistance?: { blocker: string; tried: string; need: string; target?: string; seq?: number };
  status: string;
  createdAt: string;
  updatedAt?: string;
  durationMs: number;
  summary?: string;
  error?: string;
  changedFiles?: Array<{ path: string; status: string; additions: number; deletions: number }>;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    reasoningTokens: number;
    totalTokens: number;
  };
}

interface TimelineItem {
  id: string;
  seq: number;
  kind: string;
  title: string;
  subtitle?: string;
  toolName?: string;
  filePath?: string;
  lineRange?: string;
  command?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: Array<{ path: string; status?: string; additions?: number; deletions?: number }>;
  status?: 'running' | 'ok' | 'error';
  durationMs?: number;
  detail?: string;
}

interface DiffData {
  filePath: string;
  additions: number;
  deletions: number;
  diff: string;
  truncated: boolean;
  error?: string;
}

interface SessionTokenTurn {
  turn: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
}

interface BoardSummaryItem {
  boardId: string;
  messageCount: number;
  lastSeq: number;
  channels: string[];
  activeHelpCount: number;
  members: Array<{ name: string; kind: string; role?: string; channel: string; status: string }>;
}

interface BoardMessageItem {
  seq: number;
  id: string;
  author: string;
  authorKind: string;
  channel: string;
  kind: string;
  body: string;
  mentions?: string[];
  createdAt?: string;
  timestamp?: string;
  helpPayload?: { blocker: string; tried: string; need: string };
}

function CollabSidebarIcon({ size = 18 }: { size?: number; active?: boolean }) {
  return <PixelWhaleSvg name="brand" kind="boss" width={size} height={Math.max(12, Math.round((size * 18) / 22))} />;
}

function IconRefresh() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 8a5 5 0 1 1-1.46-3.54" />
      <path d="M13 3v3h-3" />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4.2h11" />
      <path d="M5.8 4.2V3a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1v1.2" />
      <path d="M4.2 4.2l.6 8.3a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-8.3" />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.3" />
      <path d="m10.4 10.4 3 3" />
    </svg>
  );
}

function IconFolder() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3.1l1.4 1.6h5.1A1.2 1.2 0 0 1 14 5.8v6a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8Z" />
    </svg>
  );
}

const CONTENT_WIDTH_SYNC_EVENT = 'agcb:content-width-sync';
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;
const FALLBACK_WHEEL_LINE_PX = 16;

function wheelDeltaY(event: React.WheelEvent, scrollport: HTMLElement): number {
  if (event.deltaMode === WHEEL_DELTA_LINE) {
    const lh = Number.parseFloat(getComputedStyle(scrollport).lineHeight);
    return event.deltaY * (Number.isFinite(lh) ? lh : FALLBACK_WHEEL_LINE_PX);
  }
  if (event.deltaMode === WHEEL_DELTA_PAGE) {
    return event.deltaY * scrollport.clientHeight;
  }
  return event.deltaY;
}

function ContentWidthHandle({
  side,
  hint,
  scrollRef,
  onStart,
  onDrag,
  onCommit,
  onEnd,
  onReset,
}: {
  side: 'left' | 'right';
  hint?: string;
  scrollRef: React.RefObject<HTMLElement | null>;
  onStart: () => number;
  onDrag: (width: number) => void;
  onCommit: (width: number) => void;
  onEnd: () => void;
  onReset: () => void;
}) {
  const draggingRef = useRef(false);
  const widthRef = useRef(0);
  const originRef = useRef(0);
  const latestRef = useRef(0);
  const appliedRef = useRef(0);
  const frameRef = useRef<number | null>(null);
  const callbacksRef = useRef({ side, onStart, onDrag, onCommit, onEnd, onReset });
  callbacksRef.current = { side, onStart, onDrag, onCommit, onEnd, onReset };

  const outwardWidth = () => {
    const dx = latestRef.current - appliedRef.current;
    appliedRef.current = latestRef.current;
    const outward = callbacksRef.current.side === 'right' ? dx : -dx;
    widthRef.current += outward * 2;
    return widthRef.current;
  };

  const cancelFrame = () => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  };

  const updatePointerY = (el: HTMLDivElement, clientY: number) => {
    const box = el.getBoundingClientRect();
    el.style.setProperty('--dsh-width-handle-pointer-y', `${clientY - box.top}px`);
  };

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    updatePointerY(event.currentTarget, event.clientY);
    originRef.current = event.clientX;
    latestRef.current = event.clientX;
    appliedRef.current = event.clientX;
    widthRef.current = callbacksRef.current.onStart();
    draggingRef.current = true;
    event.currentTarget.toggleAttribute('data-dragging', true);
  }, []);

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    updatePointerY(event.currentTarget, event.clientY);
    if (!draggingRef.current) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    latestRef.current = event.clientX;
    if (frameRef.current === null) {
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        callbacksRef.current.onDrag(outwardWidth());
      });
    }
  }, []);

  const onPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    draggingRef.current = false;
    event.currentTarget.toggleAttribute('data-dragging', false);
    event.currentTarget.releasePointerCapture(event.pointerId);
    cancelFrame();
    latestRef.current = event.clientX;
    if (latestRef.current !== originRef.current) {
      callbacksRef.current.onCommit(outwardWidth());
    }
    callbacksRef.current.onEnd();
  }, []);

  const onPointerCancel = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    event.currentTarget.toggleAttribute('data-dragging', false);
    cancelFrame();
    callbacksRef.current.onEnd();
  }, []);

  const onDoubleClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    callbacksRef.current.onReset();
  }, []);

  const onWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      const scrollport = scrollRef.current;
      if (!scrollport || event.ctrlKey || event.deltaY === 0) return;
      scrollport.scrollBy({ top: wheelDeltaY(event, scrollport) });
    },
    [scrollRef],
  );

  return (
    <div
      className="agcb-width-handle"
      data-side={side}
      data-width-handle={side}
      title={hint}
      role="separator"
      aria-orientation="vertical"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onDoubleClick={onDoubleClick}
      onWheel={onWheel}
    />
  );
}

function ResizableContentHost({
  as = 'div',
  scrollClassName,
  enabled = true,
  defaultMaxWidth = DSH_CONTENT_WIDTH_DEFAULT_MAX,
  hint,
  scrollRefOut,
  onScroll,
  children,
}: {
  as?: 'main' | 'div';
  scrollClassName: string;
  enabled?: boolean;
  defaultMaxWidth?: number;
  hint?: string;
  scrollRefOut?: React.MutableRefObject<HTMLElement | null>;
  onScroll?: React.UIEventHandler<HTMLElement>;
  children: React.ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLElement | null>(null);
  const setScrollNode = useCallback(
    (node: HTMLElement | null) => {
      scrollRef.current = node;
      if (scrollRefOut) scrollRefOut.current = node;
    },
    [scrollRefOut],
  );

  const publishWidth = useCallback(
    (columnWidth?: number) => {
      const el = hostRef.current;
      if (!el) return;
      const col = typeof columnWidth === 'number' && columnWidth > 0 ? columnWidth : el.offsetWidth;
      const resolved = resolveDshContentWidth(col, readDshContentWidthPreference(), defaultMaxWidth);
      el.style.setProperty('--agcb-content-width', `${resolved}px`);
    },
    [defaultMaxWidth],
  );

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    publishWidth(el.offsetWidth);
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            for (const entry of entries) {
              const size = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
              if (size > 0) publishWidth(Math.round(size));
            }
          })
        : null;
    observer?.observe(el, { box: 'border-box' });

    const onStorage = (e: StorageEvent) => {
      if (e.key === DSH_CONTENT_WIDTH_PREF_KEY || e.key === null) publishWidth();
    };
    const onSync = () => publishWidth();
    window.addEventListener('storage', onStorage);
    window.addEventListener(CONTENT_WIDTH_SYNC_EVENT, onSync);

    return () => {
      observer?.disconnect();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(CONTENT_WIDTH_SYNC_EVENT, onSync);
    };
  }, [publishWidth]);

  const onStart = useCallback(() => {
    const el = hostRef.current;
    if (!el) return defaultMaxWidth;
    return resolveDshContentWidth(el.offsetWidth, readDshContentWidthPreference(), defaultMaxWidth);
  }, [defaultMaxWidth]);

  const onDrag = useCallback(
    (width: number) => {
      const el = hostRef.current;
      if (!el) return;
      const resolved = resolveDshContentWidth(el.offsetWidth, width, defaultMaxWidth);
      el.style.setProperty('--agcb-content-width', `${resolved}px`);
    },
    [defaultMaxWidth],
  );

  const onCommit = useCallback(
    (width: number) => {
      const el = hostRef.current;
      if (!el) return;
      const resolved = resolveDshContentWidth(el.offsetWidth, width, defaultMaxWidth);
      try {
        localStorage.setItem(DSH_CONTENT_WIDTH_PREF_KEY, String(resolved));
      } catch {
        // ignore storage errors
      }
      window.dispatchEvent(new Event(CONTENT_WIDTH_SYNC_EVENT));
    },
    [defaultMaxWidth],
  );

  const onReset = useCallback(() => {
    try {
      localStorage.removeItem(DSH_CONTENT_WIDTH_PREF_KEY);
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(new Event(CONTENT_WIDTH_SYNC_EVENT));
    publishWidth();
  }, [publishWidth]);

  const onEnd = useCallback(() => {
    publishWidth();
  }, [publishWidth]);

  const Tag = as;
  return (
    <div ref={hostRef} className="agcb-width-host">
      <Tag ref={setScrollNode as React.Ref<any>} className={scrollClassName} onScroll={onScroll}>
        {children}
      </Tag>
      {enabled && (
        <>
          <ContentWidthHandle
            side="left"
            hint={hint}
            scrollRef={scrollRef}
            onStart={onStart}
            onDrag={onDrag}
            onCommit={onCommit}
            onEnd={onEnd}
            onReset={onReset}
          />
          <ContentWidthHandle
            side="right"
            hint={hint}
            scrollRef={scrollRef}
            onStart={onStart}
            onDrag={onDrag}
            onCommit={onCommit}
            onEnd={onEnd}
            onReset={onReset}
          />
        </>
      )}
    </div>
  );
}

function IconChat() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.6L3.4 14v-2.5H2.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" />
    </svg>
  );
}

function IconTasksTab() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="2.5" width="10" height="11" rx="1.6" />
      <path d="M5.5 6h5M5.5 9h5M5.5 11.5h3" />
    </svg>
  );
}

function IconMembersTab() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6" cy="5.5" r="2.2" />
      <path d="M2 13c0-2.1 1.8-3.6 4-3.6s4 1.5 4 3.6" />
      <circle cx="11.5" cy="6.2" r="1.6" />
      <path d="M11 9.8c1.7.2 3 1.4 3 3.2" />
    </svg>
  );
}

function statusKind(status: string | undefined): string {
  const s = String(status ?? '').toUpperCase();
  if (s === 'RUNNING') return 'running';
  if (s === 'WAITING_APPROVAL' || s === 'WAITING_QUESTION' || s === 'WAITING' || s === 'IN_PROGRESS') return 'waiting';
  if (s === 'NEEDS_ASSISTANCE') return 'help';
  if (s === 'INTERRUPTED') return 'interrupted';
  if (s === 'COMPLETED') return 'completed';
  if (s === 'FAILED' || s === 'CANCELLED') return 'failed';
  return 'completed';
}

function localizedStatus(status: string | undefined, t: (k: keyof typeof zh) => string): string {
  const s = String(status ?? '').toUpperCase();
  if (s === 'RUNNING' || s === 'IN_PROGRESS') return t('statusRunning');
  if (s === 'WAITING_APPROVAL' || s === 'WAITING_QUESTION' || s === 'WAITING') return t('statusWaiting');
  if (s === 'NEEDS_ASSISTANCE') return t('statusHelp');
  if (s === 'INTERRUPTED') return t('statusInterrupted');
  if (s === 'CANCELLED') return t('statusCancelled');
  if (s === 'FAILED') return t('statusFailed');
  return t('completed');
}

function isRunActive(status: string | undefined): boolean {
  const s = String(status ?? '').toUpperCase();
  return s === 'RUNNING' || s === 'WAITING_APPROVAL' || s === 'WAITING_QUESTION' || s === 'NEEDS_ASSISTANCE';
}

function permClass(mode: string | undefined): string {
  if (mode === 'read-only') return 'agcb-pill perm-read';
  if (mode === 'auto') return 'agcb-pill perm-auto';
  if (mode === 'danger-full-access') return 'agcb-pill perm-full';
  return 'agcb-pill perm-ws';
}

function permLabel(mode: string | undefined): string {
  if (mode === 'read-only') return 'read-only';
  if (mode === 'auto') return 'auto EXP';
  if (mode === 'danger-full-access') return 'full-access';
  return 'ws-write';
}

function isSafeExternalLink(url: string): boolean {
  return /^(?:https?:\/\/|mailto:)/i.test(url.trim());
}

function isLocalFileLink(url: string): boolean {
  const inner = url.trim().replace(/^<([^>]+)>$/, '$1').trim();
  if (!inner || /[\u0000-\u001f]/.test(inner)) return false;
  if (/^file:\/\//i.test(inner)) return true;
  if (/^[A-Za-z]:[/\\]/.test(inner)) return true;
  if (/^\\\\[^\\]+\\/.test(inner)) return true;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(inner)) return false;
  if (/^\/(?!\/)/.test(inner) || /^\.\.?[/\\]/.test(inner)) return true;
  const noLine = inner.replace(/#(?:L?\d+(?:-L?\d+)?)$/i, '').replace(/:\d+(?::\d+)?(?:-\d+)?$/, '');
  return !/\s/.test(noLine) && (noLine.includes('/') || /^[\w.-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(noLine));
}

function renderInlineCodeAndBold(line: string): React.ReactNode {
  const tokenRe =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[(?:[^\[\]\n]|\[[^\[\]\n]*\])+\]\((?:<[^>\n]+>|[^)\n]+(?:\([^)\n]*\)[^)\n]*)*)\))/g;
  const parts = line.split(tokenRe);
  return parts.map((part, i) => {
    if (!part) return null;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return <code key={i}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    const linkMatch = /^\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\((?:<([^>\n]+)>|([^)\n]+(?:\([^)\n]*\)[^)\n]*)*))\)$/.exec(
      part,
    );
    if (linkMatch) {
      const label = linkMatch[1]!;
      const rawUrl = (linkMatch[2] ?? linkMatch[3] ?? '').trim();
      if (isSafeExternalLink(rawUrl)) {
        return (
          <a key={i} href={rawUrl} target="_blank" rel="noopener noreferrer">
            {renderInlineCodeAndBold(label)}
          </a>
        );
      }
      if (isLocalFileLink(rawUrl)) {
        return (
          <span key={i} className="agcb-file-link" title={rawUrl}>
            {renderInlineCodeAndBold(label)}
          </span>
        );
      }
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function MarkdownProse({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  if (blocks.length === 0) return null;
  return (
    <div className="agcb-prose">
      {blocks.map((blk, i) => {
        if (blk.kind === 'heading') {
          const Tag = blk.level <= 2 ? 'h3' : 'h4';
          return <Tag key={i}>{renderInlineCodeAndBold(blk.text)}</Tag>;
        }
        if (blk.kind === 'ul') {
          return (
            <ul key={i}>
              {blk.items.map((it, j) => (
                <li key={j}>{renderInlineCodeAndBold(it)}</li>
              ))}
            </ul>
          );
        }
        if (blk.kind === 'ol') {
          return (
            <ol key={i}>
              {blk.items.map((it, j) => (
                <li key={j}>{renderInlineCodeAndBold(it)}</li>
              ))}
            </ol>
          );
        }
        if (blk.kind === 'table') {
          return (
            <div key={i} className="agcb-md-table-wrap">
              <table className="agcb-md-table">
                <thead>
                  <tr>
                    {blk.headers.map((h, ci) => (
                      <th key={ci} style={blk.aligns[ci] ? { textAlign: blk.aligns[ci] } : undefined}>
                        {renderInlineCodeAndBold(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                {blk.rows.length > 0 && (
                  <tbody>
                    {blk.rows.map((row, ri) => (
                      <tr key={ri}>
                        {blk.headers.map((_, ci) => (
                          <td key={ci} style={blk.aligns[ci] ? { textAlign: blk.aligns[ci] } : undefined}>
                            {renderInlineCodeAndBold(row[ci] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                )}
              </table>
            </div>
          );
        }
        if (blk.kind === 'code') {
          return (
            <pre key={i}>
              <code>{blk.text}</code>
            </pre>
          );
        }
        return (
          <p key={i}>
            {blk.lines.map((ln, j) => (
              <React.Fragment key={j}>
                {j > 0 && <br />}
                {renderInlineCodeAndBold(ln)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function DiffViewer({
  diffData,
  noDiffText,
  openFileLabel,
  onOpenFile,
}: {
  diffData: DiffData;
  noDiffText: string;
  openFileLabel?: string;
  onOpenFile?: () => void;
}) {
  if (diffData.error) {
    return (
      <div className="agcb-diff-frame">
        <div className="agcb-detail-pre" style={{ color: 'var(--agcb-error)', margin: 0, border: 0 }}>
          {diffData.error}
        </div>
      </div>
    );
  }
  if (!diffData.diff.trim()) {
    return (
      <div className="agcb-diff-frame">
        <div className="agcb-detail-pre" style={{ margin: 0, border: 0 }}>{noDiffText}</div>
      </div>
    );
  }
  const lines = parseUnifiedDiff(diffData.diff);
  return (
    <div className="agcb-diff-frame">
      {openFileLabel && onOpenFile && (
        <div className="agcb-diff-bar">
          <span>{diffData.filePath}</span>
          <button
            type="button"
            className="agcb-btn-ghost"
            style={{ height: 22, fontSize: 11.5 }}
            onClick={(e) => {
              e.stopPropagation();
              onOpenFile();
            }}
          >
            {openFileLabel}
          </button>
        </div>
      )}
      <div className="agcb-diff-scroll">
        {lines.map((ln, idx) => (
          <div key={idx} className={`agcb-diff-ln agcb-diff-${ln.type}`}>
            {ln.text || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}

function effectiveWorkspaceOf(r: { cwd: string; worktree?: { repoRoot?: string } }): string {
  return (r.worktree?.repoRoot || r.cwd || '').trim();
}

function normWsKey(p: string): string {
  return String(p || '').trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function CollabBoardPage({ t }: { t: (key: keyof typeof zh) => string }) {
  const isZh = t('refresh') === '刷新';
  const [homeDir, setHomeDir] = useState<string>('');
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [search, setSearch] = useState<string>('');
  const [cwdFilter, setCwdFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [viewMode, setViewMode] = useState<'runs' | 'members' | 'tasks' | 'board'>('runs');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailRun, setDetailRun] = useState<RunItem | null>(null);
  const [events, setEvents] = useState<TimelineItem[]>([]);
  const [turns, setTurns] = useState<SessionTokenTurn[]>([]);
  const [showTurns, setShowTurns] = useState(false);
  const [idsOpen, setIdsOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [changedOpen, setChangedOpen] = useState(true);
  const [changedShowAll, setChangedShowAll] = useState(false);
  const [traceFilter, setTraceFilter] = useState<TraceFilter>('all');
  const [traceShowAll, setTraceShowAll] = useState(false);
  const [expandedEventIds, setExpandedEventIds] = useState<Record<string, boolean>>({});
  const [expandedExploreIds, setExpandedExploreIds] = useState<Record<string, boolean>>({});
  const [expandedThoughtGroupIds, setExpandedThoughtGroupIds] = useState<Record<string, boolean>>({});
  const [expandedEditGroupIds, setExpandedEditGroupIds] = useState<Record<string, boolean>>({});
  const [diffsByPath, setDiffsByPath] = useState<Record<string, DiffData>>({});
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
  const [loadingDiffPath, setLoadingDiffPath] = useState<Record<string, boolean>>({});

  const [boards, setBoards] = useState<BoardSummaryItem[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string>('');
  const [boardChannel, setBoardChannel] = useState<string>('');
  const [boardMessages, setBoardMessages] = useState<BoardMessageItem[]>([]);
  const [expandedBoardSeqs, setExpandedBoardSeqs] = useState<Record<number, boolean>>({});
  const [boardAtBottom, setBoardAtBottom] = useState(true);
  const boardScrollRef = useRef<HTMLElement | null>(null);
  const boardFollowRef = useRef(true);
  const lastBoardMaxSeqRef = useRef(0);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Record<string, boolean>>({});
  const [confirmMode, setConfirmMode] = useState<'clean' | 'single' | 'selected' | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    ensureCollabStyles();
  }, []);

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  }, []);

  const copyText = useCallback(
    (text: string, prefix?: string) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(() => flashToast(`${prefix || t('copied')}: ${text}`));
      } else {
        flashToast(text);
      }
    },
    [flashToast, t],
  );

  const resolveAbsFile = useCallback((cwd: string | undefined, filePath: string): string => {
    if (/^[A-Za-z]:[/\\]/.test(filePath) || filePath.startsWith('\\\\') || filePath.startsWith('/')) return filePath;
    if (!cwd) return filePath;
    const sep = /^[A-Za-z]:[/\\]/.test(cwd) || cwd.includes('\\') ? '\\' : '/';
    return `${cwd.replace(/[/\\]+$/, '')}${sep}${filePath.replace(/^(?:\.?[/\\])+/, '')}`;
  }, []);

  const fetchRuns = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [res, bRes] = await Promise.all([
        fetch('/agy-collab/api/runs'),
        fetch('/agy-collab/api/boards').catch(() => null),
      ]);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { home: string; workspaces: string[]; runs: RunItem[] };
      setHomeDir(data.home);
      const nextRuns = data.runs ?? [];
      const wsMap = new Map<string, string>();
      const rawWsList =
        nextRuns.length > 0 ? nextRuns.map((r) => effectiveWorkspaceOf(r)) : (data.workspaces ?? []);
      for (const ws of rawWsList) {
        if (!ws) continue;
        const key = normWsKey(ws);
        if (key && !wsMap.has(key)) wsMap.set(key, ws);
      }
      setWorkspaces(
        [...wsMap.values()].sort((a, b) => shortCwd(a).localeCompare(shortCwd(b)) || a.localeCompare(b)),
      );
      setRuns(nextRuns);
      setSelectedId((prev) => {
        if (prev && nextRuns.some((r) => r.taskId === prev)) return prev;
        return nextRuns[0]?.taskId ?? null;
      });
      if (bRes && bRes.ok) {
        const bData = (await bRes.json()) as { boards?: BoardSummaryItem[] };
        const nextBoards = bData.boards ?? [];
        setBoards(nextBoards);
        if (nextBoards.length === 0) {
          setSelectedBoardId('');
          setViewMode((vm) => (vm === 'board' ? 'runs' : vm));
        } else {
          setSelectedBoardId((prev) =>
            prev && nextBoards.some((b) => b.boardId === prev) ? prev : nextBoards[0]!.boardId,
          );
        }
      }
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const fetchBoardDetail = useCallback(async (boardId: string, channel: string) => {
    if (!boardId) {
      setBoardMessages([]);
      return;
    }
    try {
      const qs = new URLSearchParams();
      if (channel) qs.set('channel', channel);
      const res = await fetch(
        `/agy-collab/api/boards/${encodeURIComponent(boardId)}${qs.toString() ? `?${qs.toString()}` : ''}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { messages?: BoardMessageItem[] };
      setBoardMessages(data.messages ?? []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const fetchDetail = useCallback(async (taskId: string) => {
    try {
      const res = await fetch(`/agy-collab/api/runs/${encodeURIComponent(taskId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        run: RunItem;
        events: TimelineItem[];
        sessionTokens?: { turns?: SessionTokenTurn[] } | null;
      };
      setDetailRun(data.run);
      setEvents(data.events ?? []);
      setTurns(data.sessionTokens?.turns ?? []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const toggleFileDiff = useCallback(
    async (taskId: string, filePath: string) => {
      const key = `${taskId}:${filePath}`;
      const opening = !expandedFiles[key];
      setExpandedFiles((p) => ({ ...p, [key]: opening }));
      if (!opening || diffsByPath[key] || loadingDiffPath[key]) return;
      setLoadingDiffPath((p) => ({ ...p, [key]: true }));
      try {
        const res = await fetch(
          `/agy-collab/api/runs/${encodeURIComponent(taskId)}/diff?filePath=${encodeURIComponent(filePath)}`,
        );
        const data = (await res.json()) as DiffData & { error?: string };
        if (!res.ok) {
          setDiffsByPath((p) => ({
            ...p,
            [key]: { filePath, additions: 0, deletions: 0, diff: '', truncated: false, error: data.error || `HTTP ${res.status}` },
          }));
        } else {
          setDiffsByPath((p) => ({ ...p, [key]: data }));
        }
      } catch (err) {
        setDiffsByPath((p) => ({
          ...p,
          [key]: { filePath, additions: 0, deletions: 0, diff: '', truncated: false, error: err instanceof Error ? err.message : String(err) },
        }));
      } finally {
        setLoadingDiffPath((p) => ({ ...p, [key]: false }));
      }
    },
    [diffsByPath, expandedFiles, loadingDiffPath],
  );

  useEffect(() => {
    void fetchRuns();
  }, [fetchRuns]);

  useEffect(() => {
    setIdsOpen(false);
    setPromptOpen(false);
    setShowTurns(false);
    setChangedOpen(true);
    setChangedShowAll(false);
    setTraceFilter('all');
    setTraceShowAll(false);
    setExpandedEventIds({});
    setExpandedExploreIds({});
    setExpandedThoughtGroupIds({});
    setExpandedEditGroupIds({});
    setConfirmMode(null);
    if (selectedId) {
      void fetchDetail(selectedId);
    } else {
      setDetailRun(null);
      setEvents([]);
      setTurns([]);
    }
  }, [selectedId, fetchDetail]);

  useEffect(() => {
    if (viewMode === 'board' && selectedBoardId) {
      boardFollowRef.current = true;
      lastBoardMaxSeqRef.current = 0;
      setExpandedBoardSeqs({});
      void fetchBoardDetail(selectedBoardId, boardChannel);
    }
  }, [viewMode, selectedBoardId, boardChannel, fetchBoardDetail]);

  const sortedBoardMessages = useMemo(
    () => [...boardMessages].sort((a, b) => (a.seq || 0) - (b.seq || 0)),
    [boardMessages],
  );

  const handleBoardScroll = useCallback((e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 64;
    boardFollowRef.current = nearBottom;
    setBoardAtBottom(nearBottom);
  }, []);

  const jumpBoardToLatest = useCallback((smooth = true) => {
    const el = boardScrollRef.current;
    if (!el) return;
    boardFollowRef.current = true;
    setBoardAtBottom(true);
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    } catch {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    if (viewMode !== 'board') return;
    const el = boardScrollRef.current;
    if (!el) return;
    const maxSeq = sortedBoardMessages.reduce((acc, m) => Math.max(acc, m.seq || 0), 0);
    const hasNew = maxSeq > lastBoardMaxSeqRef.current;
    lastBoardMaxSeqRef.current = maxSeq;
    if (hasNew && boardFollowRef.current) {
      requestAnimationFrame(() => {
        if (!boardScrollRef.current) return;
        boardScrollRef.current.scrollTop = boardScrollRef.current.scrollHeight;
        setBoardAtBottom(true);
      });
    } else {
      const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 64;
      setBoardAtBottom(nearBottom);
    }
  }, [viewMode, sortedBoardMessages]);

  const syncStateRef = useRef({
    fetchRuns,
    fetchDetail,
    fetchBoardDetail,
    selectedId,
    viewMode,
    selectedBoardId,
    boardChannel,
  });
  syncStateRef.current = {
    fetchRuns,
    fetchDetail,
    fetchBoardDetail,
    selectedId,
    viewMode,
    selectedBoardId,
    boardChannel,
  };

  useEffect(() => {
    if (!liveEnabled || typeof window === 'undefined') return;
    let disposed = false;
    let es: EventSource | null = null;
    let fallbackTimer: number | null = null;
    let debounceTimer: number | null = null;
    let errorCount = 0;

    const triggerRefresh = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const cur = syncStateRef.current;
      void cur.fetchRuns(true);
      if (cur.selectedId) void cur.fetchDetail(cur.selectedId);
      if (cur.viewMode === 'board' && cur.selectedBoardId) {
        void cur.fetchBoardDetail(cur.selectedBoardId, cur.boardChannel);
      }
    };

    const scheduleCoalescedRefresh = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        triggerRefresh();
      }, 120);
    };

    const startFallbackTimer = () => {
      if (fallbackTimer !== null) return;
      fallbackTimer = window.setInterval(triggerRefresh, 10000);
    };

    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/agy-collab/api/events');
      es.addEventListener('dirty', () => {
        errorCount = 0;
        scheduleCoalescedRefresh();
      });
      es.addEventListener('ready', () => {
        errorCount = 0;
      });
      es.onerror = () => {
        errorCount += 1;
        if (errorCount >= 3) {
          es?.close();
          es = null;
          startFallbackTimer();
        }
      };
    } else {
      startFallbackTimer();
    }

    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) triggerRefresh();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      disposed = true;
      es?.close();
      if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [liveEnabled]);

  const flatMembers = useMemo(() => {
    const out: Array<
      RunMember & {
        taskId: string;
        cwd: string;
        permissionMode?: string;
        reasoningEffort?: string;
        lineageRole?: string;
        runStatus: string;
        durationMs: number;
        createdAt: string;
      }
    > = [];
    for (const r of runs) {
      const list: RunMember[] =
        r.members && r.members.length > 0
          ? r.members
          : [
              {
                id: r.dshSessionId,
                name: r.memberName || 'dsh-lead',
                role: r.role,
                kind: 'executor',
                sessionId: r.dshSessionId,
                provider: r.provider,
                model: r.model,
                status: statusKind(r.status),
                activity: r.summary,
              },
            ];
      for (const m of list) {
        out.push({
          ...m,
          provider: m.provider || r.provider,
          model: m.model || r.model,
          reasoningEffort: r.reasoningEffort,
          taskId: r.taskId,
          cwd: effectiveWorkspaceOf(r),
          permissionMode: r.permissionMode,
          lineageRole: r.lineageRole,
          runStatus: r.status,
          durationMs: r.durationMs,
          createdAt: r.createdAt,
        });
      }
    }
    return out;
  }, [runs]);

  const memberProjectGroups = useMemo(() => groupMembersByProject(flatMembers), [flatMembers]);
  const uniqueMemberCount = useMemo(
    () => memberProjectGroups.reduce((s, g) => s + g.members.length, 0),
    [memberProjectGroups],
  );
  const visibleMemberGroups = useMemo(() => {
    if (!cwdFilter) return memberProjectGroups;
    const key = normWsKey(cwdFilter);
    return memberProjectGroups.filter((g) => g.projectKey === key);
  }, [memberProjectGroups, cwdFilter]);

  const flatTeamTasks = useMemo(() => {
    const out: Array<TeamTask & { taskId: string; runTitle: string; cwd: string }> = [];
    for (const r of runs) {
      for (const tk of r.teamTasks ?? []) {
        if (tk.status === 'deleted') continue;
        out.push({ ...tk, taskId: r.taskId, runTitle: r.title, cwd: effectiveWorkspaceOf(r) });
      }
    }
    return out;
  }, [runs]);

  useEffect(() => {
    if (viewMode === 'tasks' && flatTeamTasks.length === 0) setViewMode('runs');
  }, [viewMode, flatTeamTasks.length]);

  const visibleRuns = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filterWsKey = cwdFilter ? normWsKey(cwdFilter) : '';
    return runs.filter((r) => {
      if (filterWsKey && normWsKey(effectiveWorkspaceOf(r)) !== filterWsKey) return false;
      if (statusFilter === 'RUNNING' && !isRunActive(r.status)) return false;
      if (statusFilter === 'COMPLETED' && r.status !== 'COMPLETED') return false;
      if (statusFilter === 'FAILED' && r.status !== 'FAILED' && r.status !== 'CANCELLED' && r.status !== 'INTERRUPTED') {
        return false;
      }
      if (q) {
        const hay = `${r.title} ${cleanRunTitle(r)} ${r.memberName || ''} ${r.role || ''} ${r.provider || ''} ${r.model} ${r.permissionMode || ''} ${effectiveWorkspaceOf(r)} ${r.cwd}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [runs, cwdFilter, search, statusFilter]);

  useEffect(() => {
    setSelectedId((prev) => {
      if (prev && visibleRuns.some((r) => r.taskId === prev)) return prev;
      return visibleRuns[0]?.taskId ?? null;
    });
  }, [visibleRuns]);

  const kpi = useMemo(() => {
    let active = 0;
    let completed = 0;
    let totalTok = 0;
    let cacheTok = 0;
    for (const r of runs) {
      if (isRunActive(r.status)) active += 1;
      if (r.status === 'COMPLETED') completed += 1;
      totalTok += r.usage?.totalTokens ?? 0;
      cacheTok += r.usage?.cacheReadTokens ?? 0;
    }
    const cachePct = totalTok > 0 ? Math.round((cacheTok / totalTok) * 100) : 0;
    return { active, completed, total: runs.length, members: uniqueMemberCount, totalTok, cachePct };
  }, [runs, uniqueMemberCount]);

  const doDelete = async (payload: { taskIds?: string[]; mode?: 'completed' }) => {
    setConfirmMode(null);
    setLoading(true);
    try {
      const res = await fetch('/agy-collab/api/runs/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (payload.taskIds?.includes(selectedId ?? '') || payload.mode === 'completed') {
        setSelectedId(null);
        setDetailRun(null);
        setEvents([]);
      }
      setSelectedTaskIds({});
      setSelectMode(false);
      await fetchRuns();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const selectedDeletableIds = useMemo(
    () => visibleRuns.filter((r) => !isRunActive(r.status) && selectedTaskIds[r.taskId]).map((r) => r.taskId),
    [visibleRuns, selectedTaskIds],
  );
  const hasDeletable = runs.some((r) => !isRunActive(r.status));
  const totalBoardMsgs = boards.reduce((a, b) => a + b.messageCount, 0);
  const totalBoardHelps = boards.reduce((a, b) => a + b.activeHelpCount, 0);
  const showHeroEmpty = runs.length === 0 && boards.length === 0 && !cwdFilter && !search && statusFilter === 'ALL';

  const assistantEvents = useMemo(() => events.filter((e) => e.kind === 'assistant'), [events]);
  const activityEvents = useMemo(
    () => events.filter((e) => e.kind !== 'assistant' && !isPseudoPermissionEvent(e)),
    [events],
  );
  const changedFiles = useMemo<ChangedFileEntry[]>(
    () => collectChangedFiles(detailRun, events),
    [detailRun, events],
  );
  const totalChangedAdd = useMemo(() => changedFiles.reduce((s, f) => s + f.additions, 0), [changedFiles]);
  const totalChangedDel = useMemo(() => changedFiles.reduce((s, f) => s + f.deletions, 0), [changedFiles]);

  const editStepCount = useMemo(
    () => activityEvents.filter((e) => e.kind === 'edited').length,
    [activityEvents],
  );
  const cmdStepCount = useMemo(
    () => activityEvents.filter((e) => e.kind === 'ran').length,
    [activityEvents],
  );
  const rawTraceNodes = useMemo(
    () => buildTraceItems(activityEvents, traceFilter),
    [activityEvents, traceFilter],
  );
  const compactedTraceNodes = useMemo(
    () => (traceFilter === 'all' && !traceShowAll ? compactTraceItems(rawTraceNodes) : rawTraceNodes),
    [rawTraceNodes, traceFilter, traceShowAll],
  );
  const hasCollapsedMiddle = useMemo(
    () => compactedTraceNodes.some((n) => n.type === 'collapsed-middle'),
    [compactedTraceNodes],
  );
  const rawVisibleCount = useMemo(
    () => rawTraceNodes.length,
    [rawTraceNodes],
  );

  const renderStepNode = (ev: TimelineItem, nested = false): React.ReactNode => {
    const open = Boolean(expandedEventIds[ev.id]);
    const globRead = ev.kind === 'analyzed' && isGlobReadEvent(ev);
    const primaryPath = ev.kind === 'edited' ? ev.filePath || ev.changedFiles?.[0]?.path || '' : ev.filePath || '';
    const fileParts = primaryPath ? formatFilePathParts(primaryPath, detailRun?.cwd) : null;
    const diffKey = detailRun && primaryPath ? `${detailRun.taskId}:${primaryPath}` : '';
    const loadedDiff = diffKey ? diffsByPath[diffKey] : undefined;
    const changedMatch =
      ev.kind === 'edited' && fileParts
        ? changedFiles.find((cf) => cf.relPath.toLowerCase() === fileParts.relPath.toLowerCase() || cf.baseName.toLowerCase() === fileParts.baseName.toLowerCase())
        : undefined;
    const editAdd = ev.additions ?? loadedDiff?.additions ?? changedMatch?.additions;
    const editDel = ev.deletions ?? loadedDiff?.deletions ?? changedMatch?.deletions;
    const expandable = Boolean(ev.detail || (ev.kind === 'edited' && primaryPath));
    const isOpen = open || Boolean(diffKey && expandedFiles[diffKey] && !ev.detail);

    const onClickRow = () => {
      if (!expandable) return;
      if (ev.kind === 'edited' && primaryPath && detailRun && !ev.detail) {
        void toggleFileDiff(detailRun.taskId, primaryPath);
      } else {
        setExpandedEventIds((p) => ({ ...p, [ev.id]: !p[ev.id] }));
      }
    };

    const extraFiles =
      ev.kind === 'edited' && Array.isArray(ev.changedFiles) && ev.changedFiles.length > 1
        ? ` +${ev.changedFiles.length - 1}`
        : '';

    return (
      <div key={ev.id} className={`agcb-tl-row${ev.status === 'error' ? ' is-error' : ''}${nested ? ' is-nested' : ''}`}>
        <button
          type="button"
          className={`agcb-tl-btn${expandable ? '' : ' is-static'}`}
          onClick={onClickRow}
        >
          {globRead ? (
            <>
              <span className="agcb-tl-verb">{t('listedWorkspace')}</span>
              {ev.lineRange && <span className="agcb-tl-range">{ev.lineRange}</span>}
            </>
          ) : ev.kind === 'analyzed' && fileParts && primaryPath ? (
            <>
              <span className="agcb-tl-verb">{t('analyzedVerb')}</span>
              <FileTypeIcon filePath={primaryPath} size={14} />
              <span className="agcb-tl-strong" title={fileParts.relPath}>{fileParts.baseName}</span>
              {ev.lineRange && <span className="agcb-tl-range">{ev.lineRange}</span>}
            </>
          ) : ev.kind === 'edited' && fileParts && primaryPath ? (
            <>
              <span className="agcb-tl-verb">{t('editedVerb')}</span>
              <FileTypeIcon filePath={primaryPath} size={14} />
              <span className="agcb-tl-strong" title={fileParts.relPath}>{fileParts.baseName}{extraFiles}</span>
              {(editAdd !== undefined || editDel !== undefined) && (
                <span className="agcb-diff-stats">
                  <span className="agcb-stat-add">+{editAdd ?? 0}</span>
                  <span className="agcb-stat-del">-{editDel ?? 0}</span>
                </span>
              )}
            </>
          ) : ev.kind === 'ran' && ev.command ? (
            <>
              <span className="agcb-tl-verb">{t('ranVerb')}</span>
              <code className="agcb-tl-cmd">{ev.command}</code>
            </>
          ) : (
            <span className="agcb-tl-strong">{cleanPreviewText(ev.title) || ev.kind}</span>
          )}
          {expandable && <span className="agcb-tl-chev">{isOpen ? '⌄' : '›'}</span>}
        </button>
        {open && ev.detail && <pre className="agcb-detail-pre">{ev.detail}</pre>}
        {!ev.detail && diffKey && expandedFiles[diffKey] && diffsByPath[diffKey] && detailRun && (
          <DiffViewer
            diffData={diffsByPath[diffKey]!}
            noDiffText={t('noDiff')}
            openFileLabel={t('openFile')}
            onOpenFile={() => copyText(resolveAbsFile(detailRun.cwd, primaryPath), t('copyPath'))}
          />
        )}
      </div>
    );
  };

  const renderThoughtNode = (ev: TimelineItem, micro: boolean, nested = false): React.ReactNode => {
    const open = Boolean(expandedEventIds[ev.id]);
    const raw = ev.detail || ev.subtitle || '';
    const preview = cleanPreviewText(raw);
    const secsLabel = (() => {
      const m = /for\s+(<?\d+(?:\.\d+)?s)/i.exec(ev.title || '');
      if (m?.[1]) return `${t('thoughtVerb')} ${m[1]}`;
      if (ev.durationMs && ev.durationMs >= 1000) return `${t('thoughtVerb')} ${Math.round(ev.durationMs / 1000)}s`;
      return ev.title || t('thoughtVerb');
    })();
    return (
      <div key={ev.id} className={`agcb-tl-row${micro ? ' is-micro' : ''}${nested ? ' is-nested' : ''}`}>
        <button
          type="button"
          className="agcb-tl-btn"
          onClick={() => setExpandedEventIds((p) => ({ ...p, [ev.id]: !p[ev.id] }))}
        >
          <span className="agcb-tl-verb">{secsLabel}</span>
          <span className="agcb-tl-chev">{open ? '⌄' : '›'}</span>
          {!open && preview && <span className="agcb-tl-preview">{preview}</span>}
        </button>
        {open && (
          <div className="agcb-tl-thought-body">
            <MarkdownProse text={raw || '(no thought text)'} />
          </div>
        )}
      </div>
    );
  };

  const renderTraceNode = (node: TraceNode): React.ReactNode => {
    if (node.type === 'explore-group') {
      const open = Boolean(expandedExploreIds[node.id]);
      const summary = summarizeExploreGroup(node.events, detailRun?.cwd);
      const countText = isZh
        ? `${summary.uniqueFileCount} ${t('filesUnit')}`
        : `${summary.uniqueFileCount} ${summary.uniqueFileCount === 1 ? t('fileUnit') : t('filesUnit')}`;
      return (
        <div key={node.id} className="agcb-tl-row">
          <button
            type="button"
            className="agcb-tl-btn"
            onClick={() => setExpandedExploreIds((p) => ({ ...p, [node.id]: !p[node.id] }))}
          >
            <span className="agcb-tl-verb">{t('exploredVerb')}</span>
            <span className="agcb-tl-strong">{countText}</span>
            {summary.preview && (
              <span className="agcb-tl-preview" title={summary.tooltip}>
                {summary.preview}
              </span>
            )}
            <span className="agcb-tl-chev">{open ? '⌄' : '›'}</span>
          </button>
          {open && (
            <div className="agcb-tl-children">
              {node.events.map((ev) =>
                ev.kind === 'thought'
                  ? renderThoughtNode(ev as TimelineItem, true, true)
                  : renderStepNode(ev as TimelineItem, true),
              )}
            </div>
          )}
        </div>
      );
    }

    if (node.type === 'thought') {
      return renderThoughtNode(node.ev as TimelineItem, node.micro);
    }

    if (node.type === 'thought-group') {
      const open = Boolean(expandedThoughtGroupIds[node.id]);
      const secs = Math.max(1, Math.round(node.totalDurationMs / 1000));
      const label = `${t('thoughtVerb')} · ${node.count} ${t('quickNotes')} (${secs}s)`;
      return (
        <div key={node.id} className="agcb-tl-row is-micro">
          <button
            type="button"
            className="agcb-tl-btn"
            onClick={() => setExpandedThoughtGroupIds((p) => ({ ...p, [node.id]: !p[node.id] }))}
          >
            <span className="agcb-tl-verb">{label}</span>
            <span className="agcb-tl-chev">{open ? '⌄' : '›'}</span>
          </button>
          {open && (
            <div className="agcb-tl-children">
              {node.events.map((ev) => renderThoughtNode(ev as TimelineItem, true, true))}
            </div>
          )}
        </div>
      );
    }

    if (node.type === 'edit-group') {
      const open = Boolean(expandedEditGroupIds[node.id]);
      const parts = formatFilePathParts(node.filePath, detailRun?.cwd);
      return (
        <div key={node.id} className="agcb-tl-row">
          <button
            type="button"
            className="agcb-tl-btn"
            onClick={() => setExpandedEditGroupIds((p) => ({ ...p, [node.id]: !p[node.id] }))}
          >
            <span className="agcb-tl-verb">{t('editedVerb')}</span>
            <FileTypeIcon filePath={node.filePath} size={14} />
            <span className="agcb-tl-strong" title={parts.relPath}>{parts.baseName}</span>
            <span className="agcb-tl-range">×{node.editCount}</span>
            <span className="agcb-diff-stats">
              <span className="agcb-stat-add">+{node.additions}</span>
              <span className="agcb-stat-del">-{node.deletions}</span>
            </span>
            <span className="agcb-tl-chev">{open ? '⌄' : '›'}</span>
          </button>
          {open && (
            <div className="agcb-tl-children">
              {node.events.map((ev) =>
                ev.kind === 'thought'
                  ? renderThoughtNode(ev as TimelineItem, true, true)
                  : renderStepNode(ev as TimelineItem, true),
              )}
            </div>
          )}
        </div>
      );
    }

    if (node.type === 'collapsed-middle') {
      return (
        <div key={node.id} className="agcb-tl-row is-micro agcb-tl-mid">
          <button
            type="button"
            className="agcb-tl-mid-btn"
            onClick={() => setTraceShowAll(true)}
          >
            {t('showIntermediate')} {node.count} {t('intermediateSteps')}
          </button>
        </div>
      );
    }

    return renderStepNode(node.ev as TimelineItem);
  };

  const visibleChangedFiles = changedFiles.length > 8 && !changedShowAll ? changedFiles.slice(0, 8) : changedFiles;

  return (
    <div className="agcb-root">
      {/* Minimal 52px Header */}
      <header className="agcb-header">
        <div className="agcb-brand">
          <BrandWhaleEmblem size={28} />
          <h1 className="agcb-title" title={t('title')}>{t('brandShort')}</h1>
          {homeDir && (
            <button
              type="button"
              className="agcb-home-chip"
              onClick={() => copyText(homeDir)}
              title={`${t('isolatedDir')}: ${homeDir}`}
            >
              {shortCwd(homeDir) || '.dsh-agy-collab'}
            </button>
          )}
        </div>

        <nav className="agcb-nav" role="tablist">
          <button
            type="button"
            className={`agcb-tab${viewMode === 'runs' ? ' active' : ''}`}
            onClick={() => setViewMode('runs')}
          >
            <span className="agcb-tab-icon"><IconTasksTab /></span>
            <span>{t('tabRuns')}</span>
            <span className="agcb-tab-count">{runs.length}</span>
          </button>
          <button
            type="button"
            className={`agcb-tab${viewMode === 'members' ? ' active' : ''}`}
            onClick={() => setViewMode('members')}
          >
            <span className="agcb-tab-icon"><IconMembersTab /></span>
            <span>{t('tabMembers')}</span>
            <span className="agcb-tab-count">{uniqueMemberCount}</span>
          </button>
          {flatTeamTasks.length > 0 && (
            <button
              type="button"
              className={`agcb-tab${viewMode === 'tasks' ? ' active' : ''}`}
              onClick={() => setViewMode('tasks')}
            >
              <span>{t('tabTeamTasks')}</span>
              <span className="agcb-tab-count">{flatTeamTasks.length}</span>
            </button>
          )}
          {boards.length > 0 && (
            <button
              type="button"
              className={`agcb-tab${viewMode === 'board' ? ' active' : ''}`}
              onClick={() => setViewMode('board')}
            >
              {totalBoardHelps > 0 && <span className="agcb-help-dot" />}
              <span>{t('tabBoard')}</span>
              <span className="agcb-tab-count">{totalBoardMsgs}</span>
            </button>
          )}
        </nav>

        <div className="agcb-actions">
          <button
            type="button"
            className="agcb-live-pill"
            onClick={() => setLiveEnabled((v) => !v)}
          >
            <span className={`agcb-live-dot${liveEnabled ? '' : ' paused'}`} />
            <span>{liveEnabled ? t('live') : t('paused')}</span>
          </button>

          <button
            type="button"
            className="agcb-icon-btn"
            disabled={loading}
            title={t('refresh')}
            aria-label={t('refresh')}
            onClick={() => {
              void fetchRuns();
            }}
          >
            <IconRefresh />
          </button>

          {hasDeletable && viewMode === 'runs' && (
            <button
              type="button"
              className={`agcb-ghost-action${selectMode ? ' active' : ''}`}
              onClick={() => {
                setSelectMode((v) => !v);
                setSelectedTaskIds({});
                setConfirmMode(null);
              }}
            >
              {selectMode ? t('done') : t('selectMode')}
            </button>
          )}

          {hasDeletable && (confirmMode === 'clean' ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--agcb-error)' }}>{t('confirmClean')}</span>
              <button type="button" className="agcb-btn-solid-danger" onClick={() => void doDelete({ mode: 'completed' })}>
                {t('confirm')}
              </button>
              <button type="button" className="agcb-btn-ghost" onClick={() => setConfirmMode(null)}>
                {t('cancel')}
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="agcb-ghost-action danger"
              disabled={loading}
              onClick={() => setConfirmMode('clean')}
            >
              {t('cleanCompleted')}
            </button>
          ))}
        </div>
      </header>

      {errorMsg && (
        <div style={{ padding: '8px 18px', color: 'var(--agcb-error)', background: 'color-mix(in srgb, var(--agcb-error) 6%, transparent)', fontSize: 12 }}>
          Error: {errorMsg}
        </div>
      )}

      {/* 38px Equal-Spaced Inline KPI Bar */}
      {runs.length > 0 && (viewMode === 'runs' || viewMode === 'members') && (
        <div className="agcb-kpi-bar">
          <div className="agcb-kpi-item">
            <span className="agcb-kpi-label">{t('kpiActive')}</span>
            <span className="agcb-kpi-val">{kpi.active} / {kpi.total}</span>
          </div>
          <div className="agcb-kpi-item">
            <span className="agcb-kpi-label">{t('kpiCompleted')}</span>
            <span className="agcb-kpi-val">
              {kpi.completed}
              <span className="agcb-kpi-sep">·</span>
              {kpi.total > 0 ? `${Math.round((kpi.completed / kpi.total) * 100)}%` : '0%'}
            </span>
          </div>
          <div className="agcb-kpi-item">
            <span className="agcb-kpi-label">{t('kpiMembers')}</span>
            <span className="agcb-kpi-val">
              {kpi.members}
              <span className="agcb-kpi-sep">·</span>
              {workspaces.length} {t('wsUnit')}
            </span>
          </div>
          <div className="agcb-kpi-item">
            <span className="agcb-kpi-label">{t('kpiTokens')}</span>
            <span className="agcb-kpi-val">
              {formatTokens(kpi.totalTok)}
              <span className="agcb-kpi-sep">·</span>
              {t('cacheHit')} {kpi.cachePct}%
            </span>
          </div>
        </div>
      )}

      {/* Hero Empty State vs Views */}
      {showHeroEmpty ? (
        <section className="agcb-empty-wrap">
          <div className="agcb-empty-hero">
            <div className="agcb-empty-icon">
              <CollabSidebarIcon size={44} />
            </div>
            <h2 className="agcb-empty-title">{t('emptyTitle')}</h2>
            <p className="agcb-empty-sub">{t('emptyDesc')}</p>
            <div className="agcb-feature-grid">
              <div className="agcb-feature-card">
                <div className="agcb-feature-title">{t('featPermTitle')}</div>
                <div className="agcb-feature-desc">{t('featPermDesc')}</div>
              </div>
              <div className="agcb-feature-card">
                <div className="agcb-feature-title">{t('featWtTitle')}</div>
                <div className="agcb-feature-desc">{t('featWtDesc')}</div>
              </div>
              <div className="agcb-feature-card">
                <div className="agcb-feature-title">{t('featBoardTitle')}</div>
                <div className="agcb-feature-desc">{t('featBoardDesc')}</div>
              </div>
              <div className="agcb-feature-card">
                <div className="agcb-feature-title">{t('featHealTitle')}</div>
                <div className="agcb-feature-desc">{t('featHealDesc')}</div>
              </div>
            </div>
            <div className="agcb-watching">
              <span className={`agcb-live-dot${liveEnabled ? '' : ' paused'}`} />
              <span>{t('watching')}</span>
            </div>
          </div>
        </section>
      ) : viewMode === 'board' ? (
        <ResizableContentHost
          as="div"
          scrollClassName="agcb-page-scroll"
          defaultMaxWidth={900}
          hint={t('resizeWidthHint')}
          scrollRefOut={boardScrollRef}
          onScroll={handleBoardScroll}
        >
          <div className="agcb-board-wrap">
            {(() => {
              const activeBoard = boards.find((b) => b.boardId === selectedBoardId);
              const boardChannels = activeBoard?.channels?.length ? activeBoard.channels : ['main'];
              return (
                <>
                  <div className="agcb-board-toolbar">
                    <div className="agcb-channel-bar">
                      {boards.length > 1 && (
                        <select
                          className="agcb-select"
                          style={{ width: 'auto' }}
                          value={selectedBoardId}
                          onChange={(e) => {
                            setSelectedBoardId(e.target.value);
                            setBoardChannel('');
                          }}
                        >
                          {boards.map((b) => (
                            <option key={b.boardId} value={b.boardId}>
                              {b.boardId} ({b.messageCount})
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        className={`agcb-ch-btn${boardChannel === '' ? ' active' : ''}`}
                        onClick={() => setBoardChannel('')}
                      >
                        {t('allChannels')}
                      </button>
                      {boardChannels.map((ch) => (
                        <button
                          key={ch}
                          type="button"
                          className={`agcb-ch-btn${boardChannel === ch ? ' active' : ''}`}
                          onClick={() => setBoardChannel(ch)}
                        >
                          #{ch}
                        </button>
                      ))}
                    </div>
                    <div className="agcb-badge-row">
                      {(activeBoard?.members ?? []).map((m) => (
                        <span key={m.name} className="agcb-pill">
                          <span className={`agcb-dot ${m.status === 'needs_assistance' ? 'help' : m.status === 'active' ? 'running' : 'completed'}`} />
                          <span>@{m.name}</span>
                          <span style={{ opacity: 0.7 }}>{m.kind}</span>
                        </span>
                      ))}
                    </div>
                  </div>

                  {sortedBoardMessages.length === 0 ? (
                    <div className="agcb-card" style={{ textAlign: 'center', color: 'var(--agcb-fg-3)' }}>
                      {t('boardEmpty')}
                    </div>
                  ) : (
                    <div className="agcb-board-stream">
                      {(() => {
                        const authorMeta = new Map<string, { role?: string; kind?: string; lineageRole?: string }>();
                        const rec = (name?: string, role?: string, kind?: string, lineageRole?: string) => {
                          const key = String(name ?? '').trim().replace(/^@+/, '').toLowerCase();
                          if (!key) return;
                          const prev = authorMeta.get(key) || {};
                          authorMeta.set(key, {
                            role: prev.role || role,
                            kind: prev.kind || kind,
                            lineageRole: prev.lineageRole || lineageRole,
                          });
                        };
                        for (const bm of activeBoard?.members ?? []) rec(bm.name, bm.role, bm.kind, undefined);
                        for (const fm of flatMembers) rec(fm.name, fm.role, fm.kind, fm.lineageRole);
                        for (const r of runs) rec(r.memberName, r.role, 'executor', r.lineageRole);
                        return sortedBoardMessages.map((m) => {
                          const isHelp = m.kind === 'help';
                          const parsed = formatBoardMessageDisplay(m, boardChannels.length);
                          const expanded = Boolean(expandedBoardSeqs[m.seq]);
                          const relTime = formatRelativeTime(m.createdAt || m.timestamp, isZh);
                          const meta = authorMeta.get(String(m.author ?? '').trim().replace(/^@+/, '').toLowerCase());
                          return (
                            <div key={m.id} className={`agcb-board-row${isHelp ? ' is-help' : ''}`} data-seq={m.seq}>
                              <div className="agcb-board-avatar">
                                <PixelWhaleTile
                                  name={m.author}
                                  kind={whaleKindFor(m.author, meta?.role, meta?.lineageRole, m.authorKind || meta?.kind)}
                                  status={isHelp ? 'NEEDS_ASSISTANCE' : ''}
                                  size={32}
                                />
                              </div>
                            <div className="agcb-board-main">
                              <div className="agcb-board-head">
                                <span className="agcb-board-who">
                                  <strong className="agcb-board-author">@{m.author}</strong>
                                  {parsed.recipients.length > 0 && (
                                    <span className="agcb-board-recipients">
                                      {'→ '}
                                      {parsed.recipients.map((r, ri) => (
                                        <React.Fragment key={r}>
                                          {ri > 0 && ' '}
                                          <span className="agcb-board-recipient">@{r}</span>
                                        </React.Fragment>
                                      ))}
                                    </span>
                                  )}
                                  {parsed.showChannel && (
                                    <span className="agcb-board-ch">#{m.channel || 'main'}</span>
                                  )}
                                  {isHelp && <span className="agcb-pill help">{t('helpBadge')}</span>}
                                </span>
                                <span className="agcb-board-meta">
                                  #{m.seq}
                                  {relTime ? ` · ${relTime}` : ''}
                                </span>
                              </div>
                              <div className={`agcb-board-body${parsed.isLong && !expanded ? ' clamped' : ''}`}>
                                {splitMentionSegments(parsed.displayBody).map((seg, i) =>
                                  seg.isMention ? (
                                    <span key={i} className="agcb-mention">{seg.text}</span>
                                  ) : (
                                    <React.Fragment key={i}>{seg.text}</React.Fragment>
                                  ),
                                )}
                              </div>
                              {parsed.isLong && (
                                <button
                                  type="button"
                                  className="agcb-board-more-btn"
                                  onClick={() =>
                                    setExpandedBoardSeqs((prev) => ({ ...prev, [m.seq]: !prev[m.seq] }))
                                  }
                                >
                                  {expanded ? t('boardShowLess') : t('boardShowMore')}
                                </button>
                              )}
                              {isHelp && m.helpPayload && (
                                <div className="agcb-callout help" style={{ marginTop: 6 }}>
                                  <div><strong>{t('helpBlocker')}</strong> {m.helpPayload.blocker}</div>
                                  <div><strong>{t('helpTried')}</strong> {m.helpPayload.tried}</div>
                                  <div><strong>{t('helpNeed')}</strong> {m.helpPayload.need}</div>
                                </div>
                              )}
                            </div>
                          </div>
                          );
                        });
                      })()}
                    </div>
                  )}

                  {!boardAtBottom && sortedBoardMessages.length > 0 && (
                    <button
                      type="button"
                      className="agcb-jump-latest"
                      onClick={() => jumpBoardToLatest(true)}
                    >
                      {'↓ '}
                      {t('boardLatest')}
                    </button>
                  )}
                </>
              );
            })()}
          </div>
        </ResizableContentHost>
      ) : viewMode === 'members' ? (
        <ResizableContentHost
          as="div"
          scrollClassName="agcb-page-scroll"
          defaultMaxWidth={1140}
          hint={t('resizeWidthHint')}
        >
          {memberProjectGroups.length === 0 ? (
            <div className="agcb-card" style={{ maxWidth: 520, margin: '24px auto', textAlign: 'center', color: 'var(--agcb-fg-3)' }}>
              {t('noMembers')}
            </div>
          ) : (
            <div className="agcb-members-wrap">
              {memberProjectGroups.length > 1 && (
                <div className="agcb-proj-filter-bar">
                  <button
                    type="button"
                    className={`agcb-ch-btn${!cwdFilter ? ' active' : ''}`}
                    onClick={() => setCwdFilter('')}
                  >
                    {t('allProjects')} ({uniqueMemberCount})
                  </button>
                  {memberProjectGroups.map((g) => {
                    const active = Boolean(cwdFilter) && normWsKey(cwdFilter) === g.projectKey;
                    return (
                      <button
                        key={g.projectKey}
                        type="button"
                        className={`agcb-ch-btn${active ? ' active' : ''}`}
                        title={g.projectPath}
                        onClick={() => setCwdFilter(active ? '' : g.projectPath)}
                      >
                        {g.projectName} ({g.members.length})
                      </button>
                    );
                  })}
                </div>
              )}

              {visibleMemberGroups.map((g) => {
                const collapsed = Boolean(collapsedProjects[g.projectKey]);
                return (
                  <section key={g.projectKey} className="agcb-proj-sec">
                    <button
                      type="button"
                      className="agcb-proj-head"
                      onClick={() =>
                        setCollapsedProjects((prev) => ({
                          ...prev,
                          [g.projectKey]: !prev[g.projectKey],
                        }))
                      }
                      title={g.projectPath}
                    >
                      <span className="agcb-proj-icon"><IconFolder /></span>
                      <span className="agcb-proj-name">{g.projectName}</span>
                      {g.projectPath && <span className="agcb-proj-path">{g.projectPath}</span>}
                      <span className="agcb-proj-meta">
                        {g.activeCount > 0 && (
                          <span style={{ color: 'var(--agcb-success)', fontWeight: 500 }}>
                            {g.activeCount} {t('activeShort')}
                          </span>
                        )}
                        <span>{g.members.length} {t('membersUnit')}</span>
                        <span className={`agcb-proj-chev${collapsed ? ' collapsed' : ''}`}>▾</span>
                      </span>
                    </button>
                    {!collapsed && (
                      <div className="agcb-grid">
                        {g.members.map((m) => {
                          const wRole = resolveWhaleRole({
                            name: m.name,
                            role: m.role,
                            kind: m.kind,
                            lineageRole: m.lineageRole,
                          });
                          const subBase = m.role || g.projectName;
                          const subText = appendDeptToRoleLabel(subBase, wRole.dept);
                          const modelTitle = m.model
                            ? `${m.provider && !m.model.startsWith(`${m.provider}/`) ? `${m.provider} / ` : ''}${m.model}${m.reasoningEffort ? ` · ${m.reasoningEffort}` : ''}`
                            : '';
                          return (
                          <div
                            key={`${g.projectKey}:${m.name}:${m.id}`}
                            className="agcb-member-card"
                            onClick={() => {
                              if (cwdFilter && normWsKey(cwdFilter) !== g.projectKey) setCwdFilter('');
                              setSelectedId(m.taskId);
                              setViewMode('runs');
                            }}
                          >
                            <div className="agcb-member-top">
                              <PixelWhaleTile name={m.name} kind={wRole.whaleKind} status={m.status} size={36} />
                              <div className="agcb-member-info">
                                <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                  <span className="agcb-member-name">@{m.name}</span>
                                  {m.runCount > 1 && (
                                    <span
                                      className="agcb-member-run-count"
                                      title={`${m.runCount} ${t('runsCountSuffix')}`}
                                    >
                                      ×{m.runCount}
                                    </span>
                                  )}
                                </span>
                                <span className="agcb-member-sub" title={subText}>{subText}</span>
                              </div>
                              <span className="agcb-run-dur">{formatDuration(m.durationMs)}</span>
                            </div>
                            <div className="agcb-badge-row">
                              <span className={`agcb-pill ${statusKind(m.status)}`}>{localizedStatus(m.status, t)}</span>
                              <span className={permClass(m.permissionMode)}>{permLabel(m.permissionMode)}</span>
                              {m.model && (
                                <span
                                  className="agcb-pill model"
                                  title={modelTitle}
                                >
                                  {formatCompactModel(m.provider, m.model, m.reasoningEffort)}
                                </span>
                              )}
                            </div>
                            {m.activity && (
                              <div style={{ fontSize: 12, color: 'var(--agcb-fg-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {cleanPreviewText(m.activity)}
                              </div>
                            )}
                          </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </ResizableContentHost>
      ) : viewMode === 'tasks' ? (
        <div className="agcb-page-scroll">
          <div className="agcb-grid">
            {flatTeamTasks.map((tk) => (
              <div
                key={`${tk.taskId}:${tk.id}`}
                className="agcb-member-card"
                onClick={() => {
                  setSelectedId(tk.taskId);
                  setViewMode('runs');
                }}
              >
                <div className="agcb-run-card-top">
                  <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cleanPreviewText(tk.subject)}
                  </strong>
                  <span className="agcb-id-chip">{tk.id}</span>
                </div>
                <div className="agcb-badge-row">
                  <span className={`agcb-pill ${statusKind(tk.status)}`}>{localizedStatus(tk.status, t)}</span>
                  {tk.owner && <span className="agcb-pill">@{tk.owner}</span>}
                  <span style={{ fontSize: 11.5, color: 'var(--agcb-fg-3)' }}>{shortCwd(tk.cwd)}</span>
                </div>
                {tk.writeScopes && tk.writeScopes.length > 0 && (
                  <div style={{ fontFamily: 'var(--agcb-mono)', fontSize: 11, color: 'var(--agcb-fg-3)' }}>
                    {tk.writeScopes.join(', ')}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Master-Detail Runs Layout */
        <div className="agcb-split">
          <aside className="agcb-rail">
            <div className="agcb-rail-controls">
              <div className="agcb-search-box">
                <span className="agcb-search-icon"><IconSearch /></span>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('searchPlaceholder')}
                />
              </div>
              <div className="agcb-filter-row">
                <select className="agcb-select" value={cwdFilter} onChange={(e) => setCwdFilter(e.target.value)}>
                  <option value="">{t('allWorkspaces')}</option>
                  {workspaces.map((ws) => (
                    <option key={ws} value={ws}>{shortCwd(ws)}</option>
                  ))}
                </select>
                <select className="agcb-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="ALL">{t('allStatus')}</option>
                  <option value="RUNNING">{t('running')}</option>
                  <option value="COMPLETED">{t('completed')}</option>
                  <option value="FAILED">{t('failed')}</option>
                </select>
              </div>
            </div>

            {selectMode && (
              <div className="agcb-select-bar">
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={
                      visibleRuns.some((r) => !isRunActive(r.status)) &&
                      visibleRuns.filter((r) => !isRunActive(r.status)).every((r) => selectedTaskIds[r.taskId])
                    }
                    onChange={(e) => {
                      const next: Record<string, boolean> = {};
                      if (e.target.checked) {
                        for (const r of visibleRuns) {
                          if (!isRunActive(r.status)) next[r.taskId] = true;
                        }
                      }
                      setSelectedTaskIds(next);
                    }}
                  />
                  <span>{t('selectAll')} ({selectedDeletableIds.length})</span>
                </label>
                {confirmMode === 'selected' ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="agcb-btn-solid-danger"
                      onClick={() => void doDelete({ taskIds: selectedDeletableIds })}
                    >
                      {t('confirm')}
                    </button>
                    <button type="button" className="agcb-btn-ghost" onClick={() => setConfirmMode(null)}>
                      {t('cancel')}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="agcb-btn-solid-danger"
                    disabled={selectedDeletableIds.length === 0}
                    onClick={() => setConfirmMode('selected')}
                  >
                    {t('deleteSelected')} ({selectedDeletableIds.length})
                  </button>
                )}
              </div>
            )}

            <div className="agcb-list-scroll">
              {visibleRuns.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--agcb-fg-3)' }}>{t('noMatches')}</div>
              ) : (
                visibleRuns.map((item) => {
                  const active = item.taskId === selectedId;
                  const inactive = !isRunActive(item.status);
                  const st = statusKind(item.status);
                  const tokCount = item.usage?.totalTokens ?? 0;
                  const fileCount = item.changedFiles?.length ?? 0;
                  const compactModel = formatCompactModel('', item.model, item.reasoningEffort);
                  const showNonDefaultPerm = Boolean(item.permissionMode && item.permissionMode !== 'workspace-write');
                  const relTime = item.createdAt ? formatRelativeTime(item.createdAt, isZh) : '';
                  const line2Parts: string[] = [];
                  if (item.memberName) line2Parts.push(`@${item.memberName}`);
                  if (tokCount > 0 || st !== 'failed') line2Parts.push(`${formatTokens(tokCount)} tok`);
                  if (fileCount > 0) line2Parts.push(`${fileCount} ${t('fileUnit')}`);
                  const line3Parts = [compactModel, relTime].filter(Boolean);
                  return (
                    <div
                      key={item.taskId}
                      className={`agcb-run-card${active ? ' active' : ''}`}
                      onClick={() => {
                        if (selectMode && inactive) {
                          setSelectedTaskIds((p) => ({ ...p, [item.taskId]: !p[item.taskId] }));
                        } else {
                          setSelectedId(item.taskId);
                        }
                      }}
                    >
                      {selectMode ? (
                        <input
                          type="checkbox"
                          disabled={!inactive}
                          checked={Boolean(selectedTaskIds[item.taskId])}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setSelectedTaskIds((p) => ({ ...p, [item.taskId]: e.target.checked }))}
                          style={{ marginTop: 8 }}
                        />
                      ) : (
                        <PixelWhaleTile
                          name={item.memberName || item.role || 'dsh'}
                          kind={whaleKindFor(item.memberName, item.role, item.lineageRole, 'executor')}
                          status={item.status}
                          size={34}
                        />
                      )}
                      <div className="agcb-run-card-body">
                        <div className="agcb-run-card-top">
                          <span className="agcb-run-title" title={item.title}>{cleanRunTitle(item)}</span>
                          <span className="agcb-run-dur">{formatDuration(item.durationMs)}</span>
                        </div>
                        <div className="agcb-run-sub1">
                          <span>{line2Parts.join(' · ')}</span>
                        </div>
                        <div className="agcb-run-sub2">
                          <span>{line3Parts.join(' · ')}</span>
                          {(st === 'waiting' || st === 'help' || st === 'failed' || showNonDefaultPerm || item.worktree?.branch) && (
                            <span className="agcb-run-meta-flags">
                              {(st === 'waiting' || st === 'help') && (
                                <span className="agcb-mini-flag waiting">{localizedStatus(item.status, t)}</span>
                              )}
                              {st === 'failed' && (
                                <span className="agcb-mini-flag failed">{localizedStatus(item.status, t)}</span>
                              )}
                              {showNonDefaultPerm && (
                                <span className="agcb-mini-flag perm">{permLabel(item.permissionMode)}</span>
                              )}
                              {item.worktree?.branch && (
                                <span className="agcb-mini-flag wt">wt:{item.worktree.branch}</span>
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          <ResizableContentHost
            as="main"
            scrollClassName="agcb-detail"
            enabled={Boolean(detailRun)}
            defaultMaxWidth={900}
            hint={t('resizeWidthHint')}
          >
            {!detailRun ? (
              <div style={{ padding: '48px 20px', textAlign: 'center', color: 'var(--agcb-fg-3)' }}>
                {t('selectPrompt')}
              </div>
            ) : (
              <div className="agcb-detail-inner">
                {/* Detail Header */}
                <div className="agcb-detail-head">
                  <div className="agcb-detail-head-left">
                    <PixelWhaleTile
                      name={detailRun.memberName || detailRun.role || 'dsh'}
                      kind={whaleKindFor(detailRun.memberName, detailRun.role, detailRun.lineageRole, 'executor')}
                      status={detailRun.status}
                      size={38}
                    />
                    <div className="agcb-detail-head-copy">
                      <h2 className="agcb-detail-title" title={detailRun.title}>{cleanRunTitle(detailRun)}</h2>
                      <div className="agcb-detail-meta">
                        {detailRun.memberName && (
                          <>
                            <span className="agcb-detail-mention">@{detailRun.memberName}</span>
                            <span className="agcb-detail-sep">·</span>
                          </>
                        )}
                        <span className={`agcb-pill ${statusKind(detailRun.status)}`}>{localizedStatus(detailRun.status, t)}</span>
                        <span className={permClass(detailRun.permissionMode)}>{permLabel(detailRun.permissionMode)}</span>
                        <span
                          className="agcb-pill model"
                          title={`${detailRun.provider ? `${detailRun.provider} / ` : ''}${detailRun.model}${detailRun.reasoningEffort ? ` · ${detailRun.reasoningEffort}` : ''}`}
                        >
                          {formatCompactModel(detailRun.provider, detailRun.model, detailRun.reasoningEffort)}
                        </span>
                        {detailRun.worktree?.branch && (
                          <span className="agcb-pill wt">wt:{detailRun.worktree.branch}</span>
                        )}
                        {detailRun.lineageRole && detailRun.lineageRole !== 'direct' && (
                          <span className="agcb-pill lineage">{detailRun.lineageLabel || detailRun.lineageRole}</span>
                        )}
                        {detailRun.teamEnabled && <span className="agcb-pill team">Team</span>}
                        <span className="agcb-detail-sep">·</span>
                        <span className="agcb-detail-dur">{formatDuration(detailRun.durationMs)}</span>
                        <button
                          type="button"
                          className={`agcb-ids-toggle${idsOpen ? ' open' : ''}`}
                          aria-expanded={idsOpen}
                          onClick={() => setIdsOpen((v) => !v)}
                        >
                          <span>{t('idsToggle')}</span>
                          <span>{idsOpen ? '⌃' : '⌄'}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {!isRunActive(detailRun.status) && (
                    confirmMode === 'single' ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                        <span style={{ fontSize: 12, color: 'var(--agcb-error)' }}>{t('confirmDelete')}</span>
                        <button type="button" className="agcb-btn-solid-danger" onClick={() => void doDelete({ taskIds: [detailRun.taskId] })}>
                          {t('confirm')}
                        </button>
                        <button type="button" className="agcb-btn-ghost" onClick={() => setConfirmMode(null)}>
                          {t('cancel')}
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="agcb-icon-btn danger"
                        title={t('deleteRun')}
                        aria-label={t('deleteRun')}
                        onClick={() => setConfirmMode('single')}
                      >
                        <IconTrash />
                      </button>
                    )
                  )}
                </div>

                {idsOpen && (
                  <div className="agcb-ids-drawer">
                    <span>taskId:</span>
                    <button type="button" className="agcb-id-chip" onClick={() => copyText(detailRun.taskId)}>
                      {detailRun.taskId}
                    </button>
                    <span>sessionId:</span>
                    <button type="button" className="agcb-id-chip" onClick={() => copyText(detailRun.dshSessionId)}>
                      {detailRun.dshSessionId}
                    </button>
                    {detailRun.cwd && (
                      <>
                        <span>cwd:</span>
                        <button type="button" className="agcb-id-chip" onClick={() => copyText(detailRun.cwd)}>
                          {detailRun.cwd}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {/* Callouts */}
                {(detailRun.status === 'WAITING_APPROVAL' || detailRun.status === 'WAITING_QUESTION') && (
                  <div className="agcb-callout waiting">
                    <div className="agcb-callout-title">
                      {t('waitingTitle')}
                      {(detailRun.pendingApprovals?.length ?? 0) > 1 && ` (+${detailRun.pendingApprovals!.length - 1} ${t('queuedMore')})`}
                      {(detailRun.pendingQuestions?.length ?? 0) > 1 && ` (+${detailRun.pendingQuestions!.length - 1} ${t('queuedMore')})`}
                    </div>
                    <div>
                      {detailRun.pendingApproval
                        ? `${detailRun.pendingApproval.toolName}${detailRun.pendingApproval.command ? `: ${detailRun.pendingApproval.command}` : ''} — ${t('waitingDesc')}`
                        : t('waitingDesc')}
                    </div>
                  </div>
                )}

                {detailRun.status === 'NEEDS_ASSISTANCE' && detailRun.pendingAssistance && (
                  <div className="agcb-callout help">
                    <div className="agcb-callout-title">
                      {t('needsAssistance')}{detailRun.pendingAssistance.target ? ` -> @${detailRun.pendingAssistance.target}` : ''}
                    </div>
                    <div><strong>Blocker:</strong> {detailRun.pendingAssistance.blocker}</div>
                    <div><strong>Tried:</strong> {detailRun.pendingAssistance.tried}</div>
                    <div><strong>Need:</strong> {detailRun.pendingAssistance.need}</div>
                  </div>
                )}

                {detailRun.status === 'INTERRUPTED' && (
                  <div className="agcb-callout interrupted">
                    <div className="agcb-callout-title">{t('interrupted')}</div>
                    <div>sessionId: <code>{detailRun.dshSessionId}</code> — {detailRun.error}</div>
                  </div>
                )}

                {detailRun.status === 'FAILED' && detailRun.error && (
                  <div className="agcb-callout" style={{ borderColor: 'color-mix(in srgb, var(--agcb-error) 35%, transparent)', color: 'var(--agcb-error)' }}>
                    <strong>Error:</strong> {cleanPreviewText(detailRun.error) || detailRun.error}
                  </div>
                )}

                {/* Folded Parent Prompt Strip */}
                {detailRun.prompt?.trim() && (
                  <div className="agcb-prompt-bar">
                    <button
                      type="button"
                      className="agcb-prompt-toggle"
                      aria-expanded={promptOpen}
                      onClick={() => setPromptOpen((v) => !v)}
                    >
                      <span className="agcb-prompt-icon"><IconChat /></span>
                      <span className="agcb-prompt-label">{t('promptFromParent')}</span>
                      {!promptOpen && (
                        <span className="agcb-prompt-preview">{cleanPreviewText(detailRun.prompt)}</span>
                      )}
                      <span className={`agcb-prompt-chev${promptOpen ? ' open' : ''}`}>⌄</span>
                    </button>
                    {promptOpen && (
                      <div className="agcb-prompt-body">
                        <MarkdownProse text={detailRun.prompt} />
                      </div>
                    )}
                  </div>
                )}

                {/* Borderless Single-Line Token Strip */}
                {detailRun.usage && detailRun.usage.totalTokens > 0 && (() => {
                  const u = detailRun.usage;
                  const sum = Math.max(1, u.inputTokens + u.cacheReadTokens + u.reasoningTokens + u.outputTokens);
                  const cachePct = Math.round((u.cacheReadTokens / sum) * 100);
                  const legendParts: string[] = [];
                  if (u.inputTokens > 0) legendParts.push(`${t('tokIn')} ${formatTokens(u.inputTokens)}`);
                  if (u.cacheReadTokens > 0) legendParts.push(`${t('tokCache')} ${formatTokens(u.cacheReadTokens)}`);
                  if (u.reasoningTokens > 0) legendParts.push(`${t('tokReason')} ${formatTokens(u.reasoningTokens)}`);
                  if (u.outputTokens > 0) legendParts.push(`${t('tokOut')} ${formatTokens(u.outputTokens)}`);
                  return (
                    <div className="agcb-token-wrap">
                      <div className="agcb-token-strip">
                        <span className="agcb-token-total">{formatTokens(u.totalTokens)} tok</span>
                        <span className="agcb-token-cache">{cachePct}% {t('cacheShort')}</span>
                        <div className="agcb-token-bar" role="img" aria-label={t('tokens')}>
                          {u.inputTokens > 0 && <div className="agcb-token-seg-in" style={{ width: `${(u.inputTokens / sum) * 100}%` }} />}
                          {u.cacheReadTokens > 0 && <div className="agcb-token-seg-cache" style={{ width: `${(u.cacheReadTokens / sum) * 100}%` }} />}
                          {u.reasoningTokens > 0 && <div className="agcb-token-seg-reason" style={{ width: `${(u.reasoningTokens / sum) * 100}%` }} />}
                          {u.outputTokens > 0 && <div className="agcb-token-seg-out" style={{ width: `${(u.outputTokens / sum) * 100}%` }} />}
                        </div>
                        <span className="agcb-token-legend-inline">{legendParts.join(' · ')}</span>
                        {turns.length > 0 && (
                          <button type="button" className="agcb-turns-btn" onClick={() => setShowTurns((v) => !v)}>
                            <span>{t('turns')} ({turns.length})</span>
                            <span>{showTurns ? '⌄' : '›'}</span>
                          </button>
                        )}
                      </div>
                      {showTurns && turns.length > 0 && (
                        <div className="agcb-turns-panel">
                          {turns.map((turn) => (
                            <div key={turn.turn}>
                              turn {turn.turn}: {turn.steps} step(s) | in={turn.inputTokens} | cache={turn.cacheReadTokens} | out={turn.outputTokens}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Changed N Files Card */}
                {changedFiles.length > 0 && (
                  <div className="agcb-changed-card">
                    <button
                      type="button"
                      className="agcb-changed-head"
                      aria-expanded={changedOpen}
                      onClick={() => setChangedOpen((v) => !v)}
                    >
                      <span className="agcb-changed-title">
                        {isZh
                          ? `变更 ${changedFiles.length} ${t('filesUnit')}`
                          : `Changed ${changedFiles.length} ${changedFiles.length === 1 ? t('fileUnit') : t('filesUnit')}`}
                      </span>
                      <span className="agcb-changed-totals">
                        <span className="agcb-stat-add">+{totalChangedAdd}</span>
                        <span className="agcb-stat-del">-{totalChangedDel}</span>
                        <span style={{ color: 'var(--agcb-fg-3)', fontSize: 12 }}>{changedOpen ? '⌃' : '⌄'}</span>
                      </span>
                    </button>
                    {changedOpen && (
                      <div className="agcb-changed-list">
                        {visibleChangedFiles.map((f) => {
                          const key = `${detailRun.taskId}:${f.relPath}`;
                          const isOpen = Boolean(expandedFiles[key]);
                          return (
                            <div key={f.relPath} className="agcb-file-row">
                              <button
                                type="button"
                                className="agcb-file-btn"
                                aria-expanded={isOpen}
                                onClick={() => void toggleFileDiff(detailRun.taskId, f.relPath)}
                              >
                                <span className="agcb-file-left">
                                  <FileTypeIcon filePath={f.filePath} size={15} />
                                  <span className="agcb-file-base">{f.baseName}</span>
                                  {f.relPath && f.relPath !== f.baseName && (
                                    <span className="agcb-file-rel" title={f.relPath}>{f.relPath}</span>
                                  )}
                                </span>
                                <span className="agcb-diff-stats">
                                  <span className="agcb-stat-add">+{f.additions}</span>
                                  <span className="agcb-stat-del">-{f.deletions}</span>
                                </span>
                              </button>
                              {isOpen && (
                                loadingDiffPath[key] ? (
                                  <div className="agcb-diff-frame">
                                    <div className="agcb-detail-pre" style={{ margin: 0, border: 0 }}>{t('loadingDiff')}</div>
                                  </div>
                                ) : diffsByPath[key] ? (
                                  <DiffViewer
                                    diffData={diffsByPath[key]!}
                                    noDiffText={t('noDiff')}
                                    openFileLabel={t('openFile')}
                                    onOpenFile={() => copyText(resolveAbsFile(detailRun.cwd, f.filePath), t('copyPath'))}
                                  />
                                ) : null
                              )}
                            </div>
                          );
                        })}
                        {changedFiles.length > 8 && !changedShowAll && (
                          <button
                            type="button"
                            className="agcb-changed-more"
                            onClick={() => setChangedShowAll(true)}
                          >
                            {t('showMoreFiles')} {changedFiles.length - 8} {isZh ? t('filesUnit') : t('filesUnit')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Execution Timeline (Continuous Rail, Zero Thought Boxes) */}
                <section className="agcb-trace-sec">
                  <div className="agcb-trace-head">
                    <div className="agcb-trace-title-row">
                      <span className="agcb-trace-title">{t('timeline')}</span>
                      <span className="agcb-trace-count">· {activityEvents.length} {t('stepsUnit')}</span>
                    </div>
                    <div className="agcb-trace-filters">
                      {traceFilter === 'all' && traceShowAll && rawVisibleCount > 14 && (
                        <button
                          type="button"
                          className="agcb-filter-pill"
                          onClick={() => setTraceShowAll(false)}
                        >
                          {t('conciseView')}
                        </button>
                      )}
                      {traceFilter === 'all' && !traceShowAll && hasCollapsedMiddle && (
                        <button
                          type="button"
                          className="agcb-filter-pill"
                          onClick={() => setTraceShowAll(true)}
                        >
                          {t('showAllSteps')}
                        </button>
                      )}
                      <button
                        type="button"
                        className={`agcb-filter-pill${traceFilter === 'all' ? ' active' : ''}`}
                        onClick={() => setTraceFilter('all')}
                      >
                        {t('filterAll')}
                      </button>
                      <button
                        type="button"
                        className={`agcb-filter-pill${traceFilter === 'edits' ? ' active' : ''}`}
                        onClick={() => setTraceFilter('edits')}
                      >
                        {t('filterEdits')} ({editStepCount})
                      </button>
                      <button
                        type="button"
                        className={`agcb-filter-pill${traceFilter === 'commands' ? ' active' : ''}`}
                        onClick={() => setTraceFilter('commands')}
                      >
                        {t('filterCommands')} ({cmdStepCount})
                      </button>
                    </div>
                  </div>
                  {compactedTraceNodes.length === 0 ? (
                    <div style={{ color: 'var(--agcb-fg-3)', fontSize: 12, paddingLeft: 4 }}>{t('noTimeline')}</div>
                  ) : (
                    <div className="agcb-timeline">
                      {compactedTraceNodes.map((node) => renderTraceNode(node))}
                    </div>
                  )}
                </section>

                {/* Final Summary */}
                {(assistantEvents.length > 0 || (detailRun.summary && detailRun.status === 'COMPLETED')) && (
                  <section className="agcb-summary-sec">
                    <div className="agcb-summary-head">{t('assistantReply')}</div>
                    {assistantEvents.length > 0 ? (
                      assistantEvents.map((ev) => (
                        <MarkdownProse key={ev.id} text={ev.detail || ev.title || ''} />
                      ))
                    ) : (
                      <MarkdownProse text={detailRun.summary || ''} />
                    )}
                  </section>
                )}
              </div>
            )}
          </ResizableContentHost>
        </div>
      )}

      {toast && <div className="agcb-toast">{toast}</div>}
    </div>
  );
}

export const inject = ['slots', 'locale'];

export function apply(ctx: {
  effect: (fn: () => () => void, label: string) => void;
  locale: {
    register: (ns: string, dict: Record<string, Record<string, string>>) => () => void;
    bind: (ns: string) => (key: keyof typeof zh) => string;
  };
  slots: {
    inject: (slotName: string, fn: () => unknown) => () => void;
    register: (options: Record<string, unknown>, component: React.ComponentType<any>) => unknown;
  };
}): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'agy-collab: dictionaries');
  const t = ctx.locale.bind(NS);

  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      },
      CollabBoardPage,
    ),
  );

  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 25,
        locale: NS,
        label: () => t('panel'),
      },
      CollabSidebarIcon,
    ),
  );
}
