import { randomUUID } from 'node:crypto';
import {
  emptyTokenUsage,
  formatEditedEventTitle,
  parseApplyPatchFiles,
  parseApplyPatchOutputFiles,
  type ChangedFileSummary,
  type PermissionMode,
  type RunMemberSummary,
  type RunStats,
  type TeamTaskSummary,
  type TimelineEvent,
  type TokenUsageSummary,
} from '@agy-dsh-collab/shared';

interface ActiveToolCall {
  callId: string;
  toolName: string;
  argsText: string;
  parsedArgs: Record<string, unknown>;
  startedAt: number;
  kind: 'analyzed' | 'ran' | 'edited' | 'team' | 'status';
  filePath?: string;
  patchFiles?: ChangedFileSummary[];
  lineRange?: string;
  command?: string;
}

interface PendingSubagentSpec {
  name?: string;
  description?: string;
  model?: string;
}

export interface EventMapperOptions {
  initialSeq?: number;
  rootSessionId?: string;
  memberName?: string;
  role?: string;
  model?: string;
  permissionMode?: PermissionMode;
  teamEnabled?: boolean;
  initialStats?: Partial<RunStats>;
  initialUsage?: Partial<TokenUsageSummary>;
  initialMembers?: RunMemberSummary[];
  initialTeamTasks?: TeamTaskSummary[];
}

const READ_TOOLS = new Set(['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch']);
const SHELL_TOOLS = new Set(['bash', 'pwsh']);
const EDIT_TOOLS = new Set([
  'edit',
  'multi_edit',
  'write',
  'create_file',
  'apply_patch',
  'patch',
  'str_replace_editor',
]);
const TEAM_TOOLS = new Set([
  'subagent',
  'subagent_fork',
  'list_subagent_models',
  'list_agents',
  'send_message',
  'wait_agent',
  'interrupt_agent',
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
]);

const MAX_DETAIL_CHARS = 200_000;

function truncateDetail(text: string): string {
  if (text.length <= MAX_DETAIL_CHARS) return text;
  return `${text.slice(0, MAX_DETAIL_CHARS)}\n\n... [truncated ${text.length - MAX_DETAIL_CHARS} chars]`;
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function extractFilePath(args: Record<string, unknown>): string | undefined {
  for (const key of ['file_path', 'path', 'filePath', 'target_file', 'filename', 'pattern']) {
    const v = args[key];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

function extractLineRange(args: Record<string, unknown>): string | undefined {
  const start = typeof args.offset === 'number'
    ? args.offset
    : typeof args.start_line === 'number'
      ? args.start_line
      : typeof args.StartLine === 'number'
        ? args.StartLine
        : undefined;
  const limit = typeof args.limit === 'number' ? args.limit : undefined;
  const end = typeof args.end_line === 'number'
    ? args.end_line
    : typeof args.EndLine === 'number'
      ? args.EndLine
      : start !== undefined && limit !== undefined
        ? start + Math.max(0, limit - 1)
        : undefined;
  if (start !== undefined && end !== undefined) return `#L${start}-${end}`;
  if (start !== undefined) return `#L${start}`;
  if (limit !== undefined) return `#L1-${limit}`;
  return undefined;
}

function extractCommand(args: Record<string, unknown>): string | undefined {
  for (const key of ['command', 'cmd', 'script']) {
    const v = args[key];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.length === 0 ? [] : trimmed.split('\n');
}

function diffLineCounts(oldText: string, newText: string): { additions: number; deletions: number } {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const a = oldLines.slice(prefix, oldLines.length - suffix);
  const b = newLines.slice(prefix, newLines.length - suffix);
  if (a.length === 0 && b.length === 0) return { additions: 0, deletions: 0 };
  if (a.length === 0) return { additions: b.length, deletions: 0 };
  if (b.length === 0) return { additions: 0, deletions: a.length };

  if (a.length * b.length > 40_000) {
    return { additions: b.length, deletions: a.length };
  }

  let prev = new Uint32Array(b.length + 1);
  let curr = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        curr[j] = prev[j - 1]! + 1;
      } else {
        const up = prev[j]!;
        const left = curr[j - 1]!;
        curr[j] = up >= left ? up : left;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  const lcs = prev[b.length]!;
  return {
    additions: b.length - lcs,
    deletions: a.length - lcs,
  };
}

function pickStr(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

function countPatchText(patchText: string): { additions: number; deletions: number } | undefined {
  let additions = 0;
  let deletions = 0;
  let sawDiffMarker = false;
  for (const line of patchText.split(/\r?\n/)) {
    if (line.startsWith('@@') || line.startsWith('*** Update File:') || line.startsWith('*** Add File:') || line.startsWith('*** Delete File:')) {
      sawDiffMarker = true;
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('***')) continue;
    if (line.startsWith('+')) {
      sawDiffMarker = true;
      additions += 1;
    } else if (line.startsWith('-')) {
      sawDiffMarker = true;
      deletions += 1;
    }
  }
  return sawDiffMarker || additions > 0 || deletions > 0 ? { additions, deletions } : undefined;
}

/**
 * Compute approximate minimal line additions/deletions from an edit/write/patch tool call
 * when the DSH runtime does not include `meta.additions` / `meta.deletions`.
 */
export function computeEditLineDelta(
  toolName: string,
  parsedArgs: Record<string, unknown>,
  resultText?: string,
): { additions?: number; deletions?: number } {
  const patchStr = pickStr(parsedArgs, ['patch', 'input', 'diff']);
  if ((toolName === 'apply_patch' || toolName === 'patch') && patchStr !== undefined) {
    const counted = countPatchText(patchStr);
    if (counted) return counted;
  }

  const editsArr = parsedArgs.edits ?? parsedArgs.chunks ?? parsedArgs.ReplacementChunks;
  if (Array.isArray(editsArr) && editsArr.length > 0) {
    let additions = 0;
    let deletions = 0;
    let matched = false;
    for (const item of editsArr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const oldPart = pickStr(rec, ['old_string', 'oldText', 'old_str', 'TargetContent']);
      const newPart = pickStr(rec, ['new_string', 'newText', 'new_str', 'ReplacementContent']);
      if (oldPart !== undefined || newPart !== undefined) {
        const d = diffLineCounts(oldPart ?? '', newPart ?? '');
        additions += d.additions;
        deletions += d.deletions;
        matched = true;
      }
    }
    if (matched) return { additions, deletions };
  }

  const oldSingle = pickStr(parsedArgs, ['old_string', 'oldText', 'old_str', 'TargetContent']);
  const newSingle = pickStr(parsedArgs, ['new_string', 'newText', 'new_str', 'ReplacementContent']);
  if (oldSingle !== undefined || newSingle !== undefined) {
    return diffLineCounts(oldSingle ?? '', newSingle ?? '');
  }

  const content = pickStr(parsedArgs, ['content', 'text', 'file_text', 'CodeContent']);
  if (content !== undefined) {
    return { additions: splitLines(content).length, deletions: 0 };
  }

  if (patchStr !== undefined) {
    const counted = countPatchText(patchStr);
    if (counted) return counted;
  }

  if (resultText) {
    const counted = countPatchText(resultText);
    if (counted && /@@|\*\*\* /.test(resultText)) return counted;
  }

  return {};
}

function summarizeText(text: string, maxLen = 88): string {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? '';
  if (firstLine.length <= maxLen) return firstLine;
  return `${firstLine.slice(0, maxLen - 1)}…`;
}

function extractToolResultText(message: Record<string, unknown> | undefined): string {
  if (!message) return '';
  const content = message.content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
        return String((block as { text?: unknown }).text ?? '');
      }
      return JSON.stringify(block);
    })
    .join('\n');
}

function extractContentBlocksText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((b) => {
      if (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text') {
        return String((b as { text?: unknown }).text ?? '');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function extractReasoningFromStream(
  stream: unknown,
  blockIndex: number,
): { durationMs?: number; text?: string } {
  if (!Array.isArray(stream)) return {};
  let startMs: number | undefined;
  let endMs: number | undefined;
  const textParts: string[] = [];

  for (const item of stream) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === 'reasoning-chunks') {
      if (rec.index === undefined || rec.index === blockIndex) {
        if (Array.isArray(rec.texts)) {
          for (const t of rec.texts) {
            if (typeof t === 'string') textParts.push(t);
          }
        }
      }
      continue;
    }
    if (rec.type === 'chunk' && rec.chunk && typeof rec.chunk === 'object') {
      const chunk = rec.chunk as Record<string, unknown>;
      const t = typeof rec.time === 'number' && Number.isFinite(rec.time) ? rec.time : undefined;
      if (chunk.type === 'block-start' && chunk.blockType === 'reasoning') {
        if (chunk.index === undefined || chunk.index === blockIndex) {
          if (t !== undefined && startMs === undefined) startMs = t;
        }
      } else if (chunk.type === 'block-end') {
        const blk = chunk.block as Record<string, unknown> | undefined;
        if (blk?.type === 'reasoning' && (chunk.index === undefined || chunk.index === blockIndex)) {
          if (t !== undefined) endMs = t;
          if (typeof blk.text === 'string' && blk.text.trim().length > 0 && textParts.length === 0) {
            textParts.push(blk.text);
          }
        }
      }
    }
  }

  const durationMs =
    startMs !== undefined && endMs !== undefined ? Math.max(0, endMs - startMs) : undefined;
  const joined = textParts.join('');
  return {
    durationMs,
    text: joined.trim().length > 0 ? joined : undefined,
  };
}

function normalizeTeamTask(raw: Record<string, unknown>): TeamTaskSummary | undefined {
  const envelope =
    raw.task && typeof raw.task === 'object' && !Array.isArray(raw.task)
      ? (raw.task as Record<string, unknown>)
      : raw;
  const id =
    typeof envelope.id === 'string'
      ? envelope.id
      : typeof envelope.taskId === 'string'
        ? envelope.taskId
        : undefined;
  if (!id) return undefined;

  const subject =
    typeof envelope.subject === 'string'
      ? envelope.subject
      : typeof envelope.title === 'string'
        ? envelope.title
        : id;
  const statusRaw = typeof envelope.status === 'string' ? envelope.status : 'pending';
  const status: TeamTaskSummary['status'] =
    statusRaw === 'in_progress' || statusRaw === 'completed' || statusRaw === 'deleted'
      ? statusRaw
      : 'pending';
  const owner =
    typeof envelope.owner === 'string'
      ? envelope.owner
      : typeof envelope.ownerName === 'string'
        ? envelope.ownerName
        : typeof envelope.ownerId === 'string'
          ? envelope.ownerId
          : undefined;
  const blockedBy = Array.isArray(envelope.blockedBy)
    ? envelope.blockedBy.filter((v): v is string => typeof v === 'string')
    : [];
  const writeScopes = Array.isArray(envelope.writeScopes)
    ? envelope.writeScopes.filter((v): v is string => typeof v === 'string')
    : [];

  return {
    id,
    revision: typeof envelope.revision === 'number' ? envelope.revision : 1,
    subject,
    ...(typeof envelope.description === 'string' ? { description: envelope.description } : {}),
    status,
    ...(owner ? { owner } : {}),
    blockedBy,
    writeScopes,
  };
}

/**
 * Stateful mapper converting DSH `session.event`, `session.status`, and `subagent.*`
 * stream notifications into TimelineEvents, Stats, TokenUsageSummary, Members, and TeamTasks.
 */
export class EventMapper {
  private seq: number;
  private stepStartMs: number | undefined;
  private activeCalls = new Map<string, ActiveToolCall>();
  private exploredSet = new Set<string>();
  private editedSet = new Set<string>();
  private editedFileStats = new Map<string, ChangedFileSummary>();
  private childSessions = new Set<string>();
  private pendingSubagents: PendingSubagentSpec[] = [];
  private members = new Map<string, RunMemberSummary>();
  private teamTasks = new Map<string, TeamTaskSummary>();
  private teamEnabled: boolean;
  private readonly rootSessionId?: string;

  public readonly stats: RunStats;
  public readonly usage: TokenUsageSummary;
  public currentPermissionMode: PermissionMode | undefined;
  public lastAssistantText = '';
  public lastError: string | undefined;
  public detectedHelpRequest:
    | { blocker: string; tried: string; need: string; target?: string; seq?: number }
    | undefined;

  constructor(options: EventMapperOptions = {}) {
    this.seq = options.initialSeq ?? 0;
    this.rootSessionId = options.rootSessionId;
    this.teamEnabled = Boolean(options.teamEnabled);
    this.currentPermissionMode = options.permissionMode;
    this.stats = {
      exploredFiles: options.initialStats?.exploredFiles ?? 0,
      commandsRun: options.initialStats?.commandsRun ?? 0,
      editedFiles: options.initialStats?.editedFiles ?? 0,
      thoughts: options.initialStats?.thoughts ?? 0,
      subagents: options.initialStats?.subagents ?? 0,
    };
    this.usage = { ...emptyTokenUsage(), ...(options.initialUsage ?? {}) };

    for (const m of options.initialMembers ?? []) {
      this.members.set(m.sessionId, { ...m });
      if (m.kind === 'subagent') this.childSessions.add(m.sessionId);
    }
    for (const t of options.initialTeamTasks ?? []) {
      this.teamTasks.set(t.id, { ...t });
    }

    if (options.rootSessionId && !this.members.has(options.rootSessionId)) {
      this.members.set(options.rootSessionId, {
        id: options.rootSessionId,
        name: options.memberName?.trim() || 'dsh-lead',
        ...(options.role?.trim() ? { role: options.role.trim() } : {}),
        kind: 'executor',
        sessionId: options.rootSessionId,
        ...(options.model ? { model: options.model } : {}),
        status: 'running',
        updatedAt: new Date().toISOString(),
      });
    }
  }

  private nextSeq(): number {
    return this.seq++;
  }

  private nowIso(timeMs?: number): string {
    return typeof timeMs === 'number' && Number.isFinite(timeMs)
      ? new Date(timeMs).toISOString()
      : new Date().toISOString();
  }

  private updateMemberActivity(sessionId: string, activity: string, status?: RunMemberSummary['status']): void {
    const existing = this.members.get(sessionId);
    if (!existing) return;
    existing.activity = activity;
    if (status) existing.status = status;
    existing.updatedAt = new Date().toISOString();
  }

  setRootStatus(status: RunMemberSummary['status'], activity?: string): void {
    if (!this.rootSessionId) return;
    const root = this.members.get(this.rootSessionId);
    if (!root) return;
    root.status = status;
    if (activity !== undefined) root.activity = activity;
    root.updatedAt = new Date().toISOString();
  }

  clearDetectedHelpRequest(): void {
    this.detectedHelpRequest = undefined;
  }

  isTeamEnabled(): boolean {
    return this.teamEnabled;
  }

  getMembers(): RunMemberSummary[] {
    return [...this.members.values()].map((m) => ({ ...m }));
  }

  getTeamTasks(): TeamTaskSummary[] {
    return [...this.teamTasks.values()].filter((t) => t.status !== 'deleted').map((t) => ({ ...t }));
  }

  getChildSessionIds(): string[] {
    return [...this.childSessions];
  }

  getEditedFilePaths(): string[] {
    return [...this.editedSet];
  }

  getEditedFileSummaries(): ChangedFileSummary[] {
    return [...this.editedFileStats.values()].map((s) => ({ ...s }));
  }

  private accumulateEditedFile(summary: ChangedFileSummary): void {
    const key = summary.path.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
    if (!key) return;
    this.editedSet.add(summary.path);
    const existing = this.editedFileStats.get(key);
    if (!existing) {
      this.editedFileStats.set(key, {
        path: summary.path,
        status: summary.status,
        additions: summary.additions ?? 0,
        deletions: summary.deletions ?? 0,
      });
      return;
    }
    existing.additions += summary.additions ?? 0;
    existing.deletions += summary.deletions ?? 0;
    if (summary.status && summary.status !== 'modified') {
      existing.status = summary.status;
    }
  }

  recordCustomEvent(
    partial: Omit<TimelineEvent, 'seq' | 'id' | 'timestamp'> & { timestamp?: string },
  ): TimelineEvent {
    return {
      seq: this.nextSeq(),
      id: `ev_${randomUUID().slice(0, 12)}`,
      timestamp: partial.timestamp ?? new Date().toISOString(),
      ...partial,
    };
  }

  handleSessionStatus(sessionId: string, status: 'idle' | 'running'): void {
    const member = this.members.get(sessionId);
    if (!member) return;
    member.status = status === 'running' ? 'running' : 'idle';
    member.updatedAt = new Date().toISOString();
  }

  handleSubagentNotification(method: string, params: Record<string, unknown>): TimelineEvent | undefined {
    const childId = typeof params.childSessionId === 'string' ? params.childSessionId : undefined;
    const parentId = typeof params.parentSessionId === 'string' ? params.parentSessionId : undefined;
    if (childId) this.childSessions.add(childId);

    if (method === 'subagent.started') {
      this.stats.subagents += 1;
      const spec = this.pendingSubagents.shift();
      const displayName = spec?.name || childId || 'worker';
      if (childId) {
        this.members.set(childId, {
          id: childId,
          name: displayName,
          ...(spec?.description ? { role: spec.description, activity: spec.description } : {}),
          kind: 'subagent',
          sessionId: childId,
          ...(parentId ? { parentSessionId: parentId } : {}),
          ...(spec?.model ? { model: spec.model } : {}),
          status: 'running',
          updatedAt: new Date().toISOString(),
        });
      }
      return this.recordCustomEvent({
        kind: 'team',
        title: `Subagent started: ${displayName}`,
        ...(spec?.description ? { subtitle: spec.description } : {}),
        sessionId: childId,
        status: 'running',
        hasDetail: Boolean(childId && displayName !== childId),
        ...(childId && displayName !== childId ? { detail: `sessionId=${childId}` } : {}),
      });
    }

    if (method === 'subagent.finished') {
      const ok = params.status === 'ok';
      const status = ok ? 'ok' : 'error';
      const stopReason = typeof params.stopReason === 'string' ? params.stopReason : undefined;
      const existing = childId ? this.members.get(childId) : undefined;
      const displayName = existing?.name || childId || 'worker';
      const lastText = extractContentBlocksText(params.lastAssistantMessage);

      if (existing) {
        existing.status = ok ? 'completed' : 'failed';
        if (stopReason) existing.stopReason = stopReason;
        if (lastText) existing.activity = summarizeText(lastText, 72);
        existing.updatedAt = new Date().toISOString();
      }

      return this.recordCustomEvent({
        kind: 'team',
        title: `Subagent finished: ${displayName}`,
        subtitle: stopReason,
        sessionId: childId,
        status,
        hasDetail: Boolean(lastText),
        ...(lastText ? { detail: truncateDetail(lastText) } : {}),
      });
    }
    return undefined;
  }

  handleSessionEvent(sessionId: string, event: Record<string, unknown>): TimelineEvent[] {
    const type = typeof event.type === 'string' ? event.type : '';
    const timeMs = typeof event.time === 'number' ? event.time : Date.now();
    const data = (event.data as Record<string, unknown>) ?? {};
    const out: TimelineEvent[] = [];

    switch (type) {
      case 'turn/start': {
        this.usage.turns += 1;
        this.stepStartMs = timeMs;
        this.detectedHelpRequest = undefined;
        this.updateMemberActivity(sessionId, 'Starting turn', 'running');
        break;
      }

      case 'permission/preset': {
        const preset = typeof data.preset === 'string' ? data.preset.trim() : '';
        if (
          preset === 'read-only' ||
          preset === 'workspace-write' ||
          preset === 'auto' ||
          preset === 'danger-full-access'
        ) {
          this.currentPermissionMode = preset;
          out.push(
            this.recordCustomEvent({
              timestamp: this.nowIso(timeMs),
              kind: 'permission',
              title: `Permission preset: ${preset}`,
              sessionId,
              status: 'ok',
              hasDetail: false,
            }),
          );
        }
        break;
      }

      case 'step/start': {
        this.usage.steps += 1;
        this.stepStartMs = timeMs;
        break;
      }

      case 'assistant/message': {
        const u = data.usage as Record<string, unknown> | undefined;
        if (u && typeof u === 'object') {
          const inTok = num(u.inputTokens);
          const outTok = num(u.outputTokens);
          const cacheRead = num(u.cacheReadTokens);
          const cacheWrite = num(u.cacheWriteTokens);
          const reasoning = num(u.reasoningTokens);
          const total = typeof u.totalTokens === 'number'
            ? u.totalTokens
            : inTok + outTok + cacheRead + cacheWrite;
          this.usage.inputTokens += inTok;
          this.usage.outputTokens += outTok;
          this.usage.cacheReadTokens += cacheRead;
          this.usage.cacheWriteTokens += cacheWrite;
          this.usage.reasoningTokens += reasoning;
          this.usage.totalTokens += total;
        }

        const msg = data.message as { content?: Array<Record<string, unknown>> } | undefined;
        const blocks = Array.isArray(msg?.content) ? msg.content : [];
        const fallbackDurationMs =
          this.stepStartMs !== undefined ? Math.max(0, timeMs - this.stepStartMs) : undefined;

        for (let idx = 0; idx < blocks.length; idx++) {
          const block = blocks[idx]!;
          if (block.type === 'reasoning' || block.type === 'thinking') {
            const streamInfo = extractReasoningFromStream(data.stream, idx);
            const rawText =
              typeof block.text === 'string'
                ? block.text
                : typeof block.thinking === 'string'
                  ? block.thinking
                  : '';
            const reasoningText = rawText.trim().length > 0 ? rawText.trim() : (streamInfo.text ?? '').trim();
            if (reasoningText.length > 0) {
              this.stats.thoughts += 1;
              const thoughtMs = streamInfo.durationMs ?? fallbackDurationMs;
              const title =
                thoughtMs === undefined
                  ? 'Thought'
                  : thoughtMs < 1000
                    ? 'Thought for <1s'
                    : `Thought for ${Math.round(thoughtMs / 1000)}s`;
              const summary = summarizeText(reasoningText, 72);
              this.updateMemberActivity(sessionId, summary);
              out.push(
                this.recordCustomEvent({
                  timestamp: this.nowIso(timeMs),
                  kind: 'thought',
                  title,
                  subtitle: summary,
                  durationMs: thoughtMs,
                  sessionId,
                  status: 'ok',
                  hasDetail: true,
                  detail: truncateDetail(reasoningText),
                }),
              );
            }
          } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) {
            const trimmed = block.text.trim();
            this.lastAssistantText = trimmed;
            const helpMatch = trimmed.match(/\[need-help\]\s*([\s\S]+)/i);
            if (helpMatch?.[1]) {
              const rawHelp = helpMatch[1].trim();
              const blockerM = rawHelp.match(/blocker\s*[:：]\s*(.+)/i);
              const triedM = rawHelp.match(/tried\s*[:：]\s*(.+)/i);
              const needM = rawHelp.match(/need\s*[:：]\s*(.+)/i);
              this.detectedHelpRequest = {
                blocker: blockerM?.[1]?.trim() || summarizeText(rawHelp, 180),
                tried: triedM?.[1]?.trim() || 'See timeline steps above',
                need: needM?.[1]?.trim() || rawHelp,
              };
            }
            this.updateMemberActivity(sessionId, summarizeText(trimmed, 72));
            out.push(
              this.recordCustomEvent({
                timestamp: this.nowIso(timeMs),
                kind: 'assistant',
                title: summarizeText(trimmed, 100),
                sessionId,
                status: 'ok',
                hasDetail: true,
                detail: truncateDetail(trimmed),
              }),
            );
          }
        }
        break;
      }

      case 'tool/call': {
        const callId = typeof data.callId === 'string' ? data.callId : randomUUID();
        const toolName = typeof data.name === 'string' ? data.name : 'unknown';
        const argsText = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {});
        const parsedArgs = safeParseArgs(argsText);
        let filePath = extractFilePath(parsedArgs);
        const lineRange = extractLineRange(parsedArgs);
        const command = extractCommand(parsedArgs);
        let patchFiles: ChangedFileSummary[] | undefined;
        if (EDIT_TOOLS.has(toolName)) {
          const patchStr = pickStr(parsedArgs, ['patch', 'input', 'diff']);
          if (
            patchStr !== undefined &&
            (!filePath || toolName === 'apply_patch' || toolName === 'patch')
          ) {
            const parsedFiles = parseApplyPatchFiles(patchStr);
            if (parsedFiles.length > 0) {
              patchFiles = parsedFiles;
              if (!filePath) filePath = parsedFiles[0]!.path;
            }
          }
        }

        let kind: ActiveToolCall['kind'] = 'status';
        if (READ_TOOLS.has(toolName)) kind = 'analyzed';
        else if (SHELL_TOOLS.has(toolName)) kind = 'ran';
        else if (EDIT_TOOLS.has(toolName)) kind = 'edited';
        else if (TEAM_TOOLS.has(toolName)) kind = 'team';

        if (toolName === 'subagent' || toolName === 'subagent_fork') {
          this.pendingSubagents.push({
            name: typeof parsedArgs.name === 'string' ? parsedArgs.name.trim() || undefined : undefined,
            description:
              typeof parsedArgs.description === 'string' ? parsedArgs.description.trim() || undefined : undefined,
            model: typeof parsedArgs.model === 'string' ? parsedArgs.model.trim() || undefined : undefined,
          });
        }

        if (
          toolName === 'mcp__collab_board__board_request_help' ||
          toolName === 'board_request_help' ||
          toolName.endsWith('__board_request_help')
        ) {
          const blocker =
            typeof parsedArgs.blocker === 'string' && parsedArgs.blocker.trim()
              ? parsedArgs.blocker.trim()
              : 'Blocked (see board_request_help call)';
          const tried =
            typeof parsedArgs.tried === 'string' && parsedArgs.tried.trim()
              ? parsedArgs.tried.trim()
              : 'See timeline steps above';
          const need =
            typeof parsedArgs.need === 'string' && parsedArgs.need.trim()
              ? parsedArgs.need.trim()
              : blocker;
          const target =
            typeof parsedArgs.target === 'string' && parsedArgs.target.trim()
              ? parsedArgs.target.trim().replace(/^@/, '')
              : undefined;
          this.detectedHelpRequest = {
            blocker,
            tried,
            need,
            ...(target ? { target } : {}),
          };
          this.updateMemberActivity(sessionId, `Requesting help: ${summarizeText(blocker, 56)}`, 'waiting');
        }

        if (kind === 'analyzed' && filePath) this.updateMemberActivity(sessionId, `Analyzing ${filePath}`);
        else if (kind === 'ran' && command) this.updateMemberActivity(sessionId, `Running ${summarizeText(command, 56)}`);
        else if (kind === 'edited' && filePath) this.updateMemberActivity(sessionId, `Editing ${filePath}`);
        else if (kind === 'team') this.updateMemberActivity(sessionId, `Coordinating via ${toolName}`);

        this.activeCalls.set(callId, {
          callId,
          toolName,
          argsText,
          parsedArgs,
          startedAt: timeMs,
          kind,
          filePath,
          patchFiles,
          lineRange,
          command,
        });
        break;
      }

      case 'tool/result': {
        const msg = data.message as Record<string, unknown> | undefined;
        const callId = typeof msg?.toolCallId === 'string' ? msg.toolCallId : '';
        const isError = msg?.isError === true;
        const call = this.activeCalls.get(callId);
        if (call) this.activeCalls.delete(callId);

        const meta = (data.meta as Record<string, unknown>) ?? {};
        const toolName = call?.toolName ?? 'tool';
        const filePath = call?.filePath ?? (typeof meta.path === 'string' ? meta.path : undefined);
        const lineRange = call?.lineRange;
        const command = call?.command;
        const durationMs = call ? Math.max(0, timeMs - call.startedAt) : undefined;
        const resultText = extractToolResultText(msg);

        if (
          !isError &&
          (toolName === 'mcp__collab_board__board_request_help' ||
            toolName === 'board_request_help' ||
            toolName.endsWith('__board_request_help')) &&
          this.detectedHelpRequest
        ) {
          let helpSeq = typeof meta.seq === 'number' && Number.isFinite(meta.seq) ? meta.seq : undefined;
          if (helpSeq === undefined && resultText) {
            const seqMatch = resultText.match(/posted\s*\(#(\d+)\)/i);
            if (seqMatch?.[1]) {
              const parsed = Number.parseInt(seqMatch[1], 10);
              if (Number.isFinite(parsed)) helpSeq = parsed;
            }
          }
          if (helpSeq !== undefined) {
            this.detectedHelpRequest.seq = helpSeq;
          }
        }

        const kind =
          call?.kind ??
          (READ_TOOLS.has(toolName)
            ? 'analyzed'
            : SHELL_TOOLS.has(toolName)
              ? 'ran'
              : EDIT_TOOLS.has(toolName)
                ? 'edited'
                : TEAM_TOOLS.has(toolName)
                  ? 'team'
                  : 'status');

        let additions = typeof meta.additions === 'number' ? meta.additions : undefined;
        let deletions = typeof meta.deletions === 'number' ? meta.deletions : undefined;
        if (kind === 'edited' && additions === undefined && deletions === undefined && !isError) {
          const computed = computeEditLineDelta(toolName, call?.parsedArgs ?? {}, resultText);
          additions = computed.additions;
          deletions = computed.deletions;
        }

        let patchFiles: ChangedFileSummary[] =
          call?.patchFiles && call.patchFiles.length > 0 ? call.patchFiles : [];
        let patchFilesFromOutput = false;
        if (
          kind === 'edited' &&
          patchFiles.length === 0 &&
          (toolName === 'apply_patch' || toolName === 'patch') &&
          resultText
        ) {
          patchFiles = parseApplyPatchOutputFiles(resultText);
          patchFilesFromOutput = patchFiles.length > 0;
        }
        if (
          kind === 'edited' &&
          patchFilesFromOutput &&
          patchFiles.length === 1 &&
          patchFiles[0]!.additions === 0 &&
          patchFiles[0]!.deletions === 0 &&
          (additions !== undefined || deletions !== undefined)
        ) {
          patchFiles = [
            { ...patchFiles[0]!, additions: additions ?? 0, deletions: deletions ?? 0 },
          ];
        }
        if (
          kind === 'edited' &&
          patchFiles.length > 0 &&
          additions === undefined &&
          deletions === undefined
        ) {
          const totalAdditions = patchFiles.reduce((sum, f) => sum + (f.additions ?? 0), 0);
          const totalDeletions = patchFiles.reduce((sum, f) => sum + (f.deletions ?? 0), 0);
          if (totalAdditions > 0 || totalDeletions > 0) {
            additions = totalAdditions;
            deletions = totalDeletions;
          }
        }

        if (kind === 'analyzed') {
          if (filePath) this.exploredSet.add(filePath);
          this.stats.exploredFiles = Math.max(this.stats.exploredFiles + (filePath ? 0 : 1), this.exploredSet.size);
        } else if (kind === 'ran') {
          this.stats.commandsRun += 1;
        } else if (kind === 'edited') {
          if (patchFiles.length > 0) {
            const effectiveFilePath = filePath ?? patchFiles[0]!.path;
            if (!isError) {
              for (const pf of patchFiles) this.accumulateEditedFile(pf);
            } else {
              this.editedSet.add(effectiveFilePath);
            }
            this.stats.editedFiles = Math.max(this.stats.editedFiles, this.editedSet.size);
          } else {
            if (filePath) this.editedSet.add(filePath);
            this.stats.editedFiles = Math.max(
              this.stats.editedFiles + (filePath ? 0 : 1),
              this.editedSet.size,
            );
            if (filePath && !isError) {
              this.accumulateEditedFile({
                path: filePath,
                status: toolName === 'write' || toolName === 'create_file' ? 'added' : 'modified',
                additions: additions ?? 0,
                deletions: deletions ?? 0,
              });
            }
          }
        } else if (kind === 'team') {
          if (toolName === 'subagent' || toolName === 'subagent_fork') {
            const metaName = typeof meta.name === 'string' ? meta.name : undefined;
            this.stats.subagents = Math.max(this.stats.subagents, 1);
            if (metaName && this.pendingSubagents.length > 0 && !this.pendingSubagents[0]!.name) {
              this.pendingSubagents[0]!.name = metaName;
            }
          }
        }

        let title = `${toolName}`;
        if (kind === 'analyzed') {
          title = filePath ? `Analyzed ${filePath}${lineRange ?? ''}` : `Analyzed via ${toolName}`;
        } else if (kind === 'ran') {
          title = command ? `Ran ${summarizeText(command, 80)}` : `Ran ${toolName}`;
        } else if (kind === 'edited') {
          if (patchFiles.length > 0) {
            title = formatEditedEventTitle(patchFiles, toolName, additions, deletions);
          } else {
            title = formatEditedEventTitle(
              filePath
                ? [
                    {
                      path: filePath,
                      status: 'modified',
                      additions: additions ?? 0,
                      deletions: deletions ?? 0,
                    },
                  ]
                : [],
              toolName,
              additions,
              deletions,
            );
          }
        } else if (kind === 'team') {
          if (toolName === 'send_message' && typeof call?.parsedArgs.agent === 'string') {
            title = `Messaged @${call.parsedArgs.agent}`;
          } else if ((toolName === 'subagent' || toolName === 'subagent_fork') && typeof meta.name === 'string') {
            title = `Delegated to @${meta.name}`;
          } else {
            title = `Team: ${toolName}`;
          }
        }

        const detailSections: string[] = [];
        if (call?.argsText) detailSections.push(`$ args:\n${call.argsText}`);
        if (resultText) detailSections.push(`$ output:\n${resultText}`);
        const detail = truncateDetail(detailSections.join('\n\n'));
        const effectiveFilePath =
          kind === 'edited' && patchFiles.length > 0
            ? (filePath ?? patchFiles[0]!.path)
            : filePath;

        out.push(
          this.recordCustomEvent({
            timestamp: this.nowIso(timeMs),
            kind,
            title,
            durationMs,
            filePath: effectiveFilePath,
            ...(kind === 'edited' && patchFiles.length > 0 ? { changedFiles: patchFiles } : {}),
            lineRange,
            additions,
            deletions,
            command,
            toolName,
            callId: callId || undefined,
            sessionId,
            status: isError ? 'error' : 'ok',
            hasDetail: detail.length > 0,
            ...(detail.length > 0 ? { detail } : {}),
          }),
        );
        break;
      }

      case 'team/mode': {
        this.teamEnabled = data.enabled === true;
        out.push(
          this.recordCustomEvent({
            timestamp: this.nowIso(timeMs),
            kind: 'team',
            title: `Agent Teams ${this.teamEnabled ? 'enabled' : 'disabled'}`,
            sessionId,
            status: 'ok',
            hasDetail: false,
          }),
        );
        break;
      }

      case 'team/task': {
        this.teamEnabled = true;
        const normalized = normalizeTeamTask(data);
        if (normalized) {
          this.teamTasks.set(normalized.id, normalized);
        }
        const label = normalized
          ? `${normalized.id}: ${normalized.subject} [${normalized.status}]${normalized.owner ? ` (@${normalized.owner})` : ''}`
          : JSON.stringify(data).slice(0, 80);
        out.push(
          this.recordCustomEvent({
            timestamp: this.nowIso(timeMs),
            kind: 'team',
            title: `Task ${label}`,
            sessionId,
            status: normalized?.status === 'deleted' ? 'error' : 'ok',
            hasDetail: true,
            detail: truncateDetail(JSON.stringify(data, null, 2)),
          }),
        );
        break;
      }

      case 'team/member':
      case 'team/message/queued':
      case 'team/message/delivered': {
        this.teamEnabled = true;
        const label =
          typeof data.title === 'string'
            ? data.title
            : typeof data.role === 'string'
              ? `${String(data.memberId ?? 'member')} (${data.role})`
              : typeof data.targetId === 'string'
                ? `-> ${data.targetId}`
                : JSON.stringify(data).slice(0, 80);
        out.push(
          this.recordCustomEvent({
            timestamp: this.nowIso(timeMs),
            kind: 'team',
            title: `${type}: ${label}`,
            sessionId,
            status: data.status === 'failed' ? 'error' : 'ok',
            hasDetail: true,
            detail: truncateDetail(JSON.stringify(data, null, 2)),
          }),
        );
        break;
      }

      case 'turn/end': {
        const reason = data.reason as { kind?: string; error?: { message?: string } } | undefined;
        if (reason?.kind === 'error') {
          const msg = reason.error?.message || 'Turn ended with error';
          this.lastError = msg;
          this.updateMemberActivity(sessionId, summarizeText(msg, 64), 'failed');
          out.push(
            this.recordCustomEvent({
              timestamp: this.nowIso(timeMs),
              kind: 'error',
              title: `Turn error: ${summarizeText(msg, 80)}`,
              sessionId,
              status: 'error',
              hasDetail: msg.length > 80,
              ...(msg.length > 80 ? { detail: truncateDetail(msg) } : {}),
            }),
          );
        }
        break;
      }

      default:
        break;
    }

    return out;
  }
}
