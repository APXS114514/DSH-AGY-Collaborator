/**
 * Pure, DOM-free UI logic shared by `@agy-dsh-collab/app-ui` and `dsh-agy-collab-board`.
 * Zero `node:*` imports, zero storage access, zero Unicode emoji.
 */

export interface SharedChangedFileInput {
  path: string;
  status?: string;
  additions?: number;
  deletions?: number;
}

export interface SharedTimelineEventLike {
  id: string;
  seq?: number;
  kind: string;
  title?: string;
  subtitle?: string;
  toolName?: string;
  filePath?: string;
  lineRange?: string;
  command?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: SharedChangedFileInput[];
  status?: 'running' | 'ok' | 'error';
  durationMs?: number;
  detail?: string;
}

export interface ExploreFileSummary {
  filePath: string;
  relPath: string;
  baseName: string;
  count: number;
  isGlob: boolean;
}

export interface ExploreGroupSummary {
  uniqueFileCount: number;
  readCount: number;
  thoughtCount: number;
  uniqueFiles: ExploreFileSummary[];
  preview: string;
  tooltip: string;
}

export type TraceFilter = 'all' | 'edits' | 'commands';

export type TraceNode<T extends SharedTimelineEventLike = SharedTimelineEventLike> =
  | { type: 'explore-group'; id: string; events: T[] }
  | { type: 'thought'; id: string; ev: T; significant: boolean; micro: boolean }
  | { type: 'thought-group'; id: string; events: T[]; count: number; totalDurationMs: number }
  | { type: 'prompt'; id: string; ev: T }
  | { type: 'step'; id: string; ev: T }
  | {
      type: 'edit-group';
      id: string;
      filePath: string;
      events: T[];
      editSteps: Array<{ type: 'step'; id: string; ev: T }>;
      editCount: number;
      additions: number;
      deletions: number;
    }
  | { type: 'collapsed-middle'; id: string; count: number; events: Array<TraceNode<T>> };

export interface LeadingMentionsResult {
  names: string[];
  rest: string;
}

export interface BoardMessageDisplayInput {
  body?: string;
  mentions?: string[];
  channel?: string;
}

export interface BoardMessageDisplayResult {
  recipients: string[];
  displayBody: string;
  isLong: boolean;
  showChannel: boolean;
}

const GERUND_VERB_MAP: Record<string, string> = {
  upgrading: 'Upgrade',
  implementing: 'Implement',
  syncing: 'Sync',
  fixing: 'Fix',
  updating: 'Update',
  refactoring: 'Refactor',
  building: 'Build',
  creating: 'Create',
  auditing: 'Audit',
  reviewing: 'Review',
  polishing: 'Polish',
  adding: 'Add',
  handling: 'Handle',
  running: 'Run',
  migrating: 'Migrate',
  redesigning: 'Redesign',
  optimizing: 'Optimize',
};

const DSH_GERUND_HEAD_RE =
  /^You are (?:a |an |the )?DSH (?:worker|subagent|agent)\s+`?[^\s`]+`?\s+(upgrading|implementing|syncing|fixing|updating|refactoring|building|creating|auditing|reviewing|polishing|adding|handling|running|migrating|redesigning|optimizing)\s+(?:(?:the|a|an)\s+)?/i;
const DSH_GERUND_HEAD_RE_NO_NAME =
  /^You are (?:a |an |the )?DSH (?:worker|subagent|agent)\s+(upgrading|implementing|syncing|fixing|updating|refactoring|building|creating|auditing|reviewing|polishing|adding|handling|running|migrating|redesigning|optimizing)\s+(?:(?:the|a|an)\s+)?/i;
const LEADING_GERUND_RE =
  /^(upgrading|implementing|syncing|fixing|updating|refactoring|building|creating|auditing|reviewing|polishing|adding|handling|running|migrating|redesigning|optimizing)\s+(?:(?:the|a|an)\s+)?/i;
const TITLE_PREFIX_PATTERNS: RegExp[] = [
  /^You are (?:a |an |the )?DSH (?:worker|subagent|agent)\s+`?[^\s`]+`?\s+(?:implementing|working|handling|building|fixing|updating|refactoring|auditing|reviewing|creating|upgrading|running)\s+/i,
  /^You are (?:a |an |the )?[^.:;\n]{2,60}?\bworking in\s+[^\n:,;]+[,:;\s-]+/i,
  /^You are (?:a |an |the )?[^.:;\n]{2,60}?\b(?:implementing|building|fixing|updating|refactoring)\s+/i,
  /^你是[^，,。:\n]{1,40}(?:负责|处理|执行|实现)[：:\s]*/,
  /^You are (?:a |an |the )?[^.:;\n]{2,60}?\b(?:working|implementing|building|fixing|updating|refactoring|handling|reviewing|auditing|creating|upgrading|running)\s+/i,
];
const DISPATCH_PREFIX_PATTERNS: RegExp[] = [
  /^Implement the following\s*[:：]?\s+/i,
  /^Please\s+(?:implement|fix|update|refactor|review|audit|add|build|create|upgrade|polish|redesign|optimize)\s+(?:the\s+following\s*[:：]?\s*)?/i,
  /^(?:Task|Goal|Objective|Prompt)\s*[:：]\s*/i,
  /^请(?:实现|修复|更新|重构|审查|优化|完成)(?:以下|如下|下面)?[：:\s]*/,
];
const WINDOWS_PATH_CLAUSE_RE =
  /\s*\bin\s+`?[A-Za-z]:\\[^\s,;，；`]+`?[.,;:，；。、—–-]*/gi;
const ERROR_KEYWORD_RE =
  /\b(error|failed|exception|crash|blocked|warning|reject|conflict|abort|cannot|unable|broken|revert|oops|bug|wrong)\b|失败|报错|错误|冲突|阻塞/i;

function toPositiveCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function formatFilePathParts(filePath: string, cwd?: string): { baseName: string; relPath: string } {
  const raw = String(filePath || '');
  const normFile = raw.replaceAll('\\', '/');
  const segments = normFile.split('/').filter(Boolean);
  const baseName = segments[segments.length - 1] || raw;
  let relPath = raw;
  if (cwd) {
    const normCwd = String(cwd).replaceAll('\\', '/').replace(/\/+$/, '');
    if (normFile.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
      relPath = normFile.slice(normCwd.length + 1);
    }
  }
  return { baseName, relPath };
}

export function isPseudoPermissionEvent(
  ev: Pick<SharedTimelineEventLike, 'title' | 'detail' | 'subtitle'> | undefined,
): boolean {
  if (!ev) return false;
  return (
    /^Permission preset:/i.test(String(ev.title || '').trim()) ||
    /^Permission preset:/i.test(String(ev.detail || '').trim()) ||
    /^Permission preset:/i.test(String(ev.subtitle || '').trim())
  );
}

export function isGlobReadEvent(
  ev: Pick<SharedTimelineEventLike, 'kind' | 'toolName' | 'filePath' | 'title'> | undefined,
): boolean {
  if (!ev) return false;
  if (ev.kind !== undefined && ev.kind !== 'analyzed') return false;
  if (String(ev.toolName || '').trim().toLowerCase() === 'glob') return true;
  if (ev.filePath && /[*?]/.test(String(ev.filePath))) return true;
  if (/^glob\b/i.test(String(ev.title || '').trim())) return true;
  return false;
}

function normalizeTitleMarkdown(value: string): string {
  return String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]+)\]\((?:<[^>]+>|[^)\n]+)\)/g, '$1')
    .replace(/!?\[([^\]]+)\]\([^)\n]*$/g, '$1')
    .replace(/`/g, '')
    .replace(/\*\*/g, '')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPromptFirstLine(prompt: string): string {
  const lines = String(prompt ?? '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

function stripLeadingPromptMarkdown(line: string): string {
  let s = String(line ?? '').trim();
  let prev: string | null = null;
  let guard = 0;
  while (s !== prev && guard < 8) {
    prev = s;
    guard += 1;
    s = s.replace(/^(?:#{1,6}\s*|\*\*|`+|\s+)+/, '');
  }
  return s;
}

export function cleanRunTitle(
  runOrRaw:
    | string
    | { title?: string; prompt?: string; role?: string; memberName?: string }
    | null
    | undefined,
): string {
  const run = runOrRaw && typeof runOrRaw === 'object' ? runOrRaw : null;
  let raw = run ? String(run.title ?? '') : String(runOrRaw ?? '');
  let recoveredFromPrompt = false;
  if (run && /(?:…|\.\.\.)\s*$/.test(raw) && typeof run.prompt === 'string' && run.prompt.trim()) {
    const firstLine = extractPromptFirstLine(run.prompt);
    if (firstLine) {
      const promptLine = stripLeadingPromptMarkdown(firstLine);
      const stem = normalizeTitleMarkdown(raw).replace(/(?:…|\.\.\.)\s*$/, '').trim();
      const stemLow = stem.toLowerCase();
      const lineLow = normalizeTitleMarkdown(promptLine).toLowerCase();
      const prefixMatch = stemLow.length > 0 && lineLow.startsWith(stemLow);
      const headMatch =
        stemLow.length >= 18 &&
        lineLow.length >= 18 &&
        stemLow.slice(0, 18) === lineLow.slice(0, 18);
      if (prefixMatch || headMatch) {
        raw = promptLine;
        recoveredFromPrompt = true;
      }
    }
  }
  let s = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]+)\]\((?:<[^>]+>|[^)\n]+)\)/g, '$1')
    .replace(/!?\[([^\]]+)\]\([^)\n]*$/g, '$1')
    .replace(/`/g, '')
    .replace(/\*\*/g, '')
    .replace(/^\s*#{1,6}\s*/gm, '');

  let prev: string | null = null;
  let guard = 0;
  while (s !== prev && guard < 8) {
    prev = s;
    guard += 1;
    s = s.replace(/\s+/g, ' ').trim();
    s = s.replace(WINDOWS_PATH_CLAUSE_RE, ' ').replace(/\s+/g, ' ').trim();
    if (DSH_GERUND_HEAD_RE.test(s)) {
      s = s.replace(
        DSH_GERUND_HEAD_RE,
        (_m, verb: string) => `${GERUND_VERB_MAP[verb.toLowerCase()] || verb} `,
      );
    } else if (DSH_GERUND_HEAD_RE_NO_NAME.test(s)) {
      s = s.replace(
        DSH_GERUND_HEAD_RE_NO_NAME,
        (_m, verb: string) => `${GERUND_VERB_MAP[verb.toLowerCase()] || verb} `,
      );
    }
    if (LEADING_GERUND_RE.test(s)) {
      s = s.replace(
        LEADING_GERUND_RE,
        (_m, verb: string) => `${GERUND_VERB_MAP[verb.toLowerCase()] || verb} `,
      );
    }
    for (const re of TITLE_PREFIX_PATTERNS) {
      if (re.test(s)) {
        s = s.replace(re, '').replace(/\s+/g, ' ').trim();
      }
    }
    for (const re of DISPATCH_PREFIX_PATTERNS) {
      if (re.test(s)) {
        s = s.replace(re, '').replace(/\s+/g, ' ').trim();
      }
    }
    s = s
      .replace(/^[\s:：\-–—;,]+/, '')
      .replace(/[\s:：\-–—]+$/, '')
      .trim();
  }
  if (recoveredFromPrompt) s = s.replace(/\.$/, '');
  s = s
    .replace(/^[\s:：\-–—;,]+/, '')
    .replace(/[\s:：\-–—]+$/, '')
    .trim();
  if (s.length < 4) {
    const role = run ? String(run.role || '').trim() : '';
    const member = run ? String(run.memberName || '').trim() : '';
    const rawTrim = raw.replace(/\s+/g, ' ').trim();
    if (role) return role;
    if (member) return member;
    if (rawTrim) return rawTrim;
    return s;
  }
  return s.replace(/^([a-z])/, (_m, ch: string) => ch.toUpperCase());
}

export function summarizeExploreGroup(
  events: SharedTimelineEventLike[],
  cwd?: string,
  opts?: { maxShown?: number; moreSuffix?: string },
): ExploreGroupSummary {
  const list = Array.isArray(events) ? events : [];
  const readEvents = list.filter((ev) => ev && ev.kind !== 'thought');
  const thoughtEvents = list.filter((ev) => ev && ev.kind === 'thought');
  const nonGlobFiles: ExploreFileSummary[] = [];
  const nonGlobMap = new Map<string, ExploreFileSummary>();
  const globFiles: ExploreFileSummary[] = [];
  const globMap = new Map<string, ExploreFileSummary>();

  for (const ev of readEvents) {
    const isGlob = isGlobReadEvent(ev);
    const target = isGlob ? globFiles : nonGlobFiles;
    const map = isGlob ? globMap : nonGlobMap;
    const filePath = String(ev.filePath || '').trim();
    let relPath = '';
    let baseName = '';
    if (filePath) {
      const parts = formatFilePathParts(filePath, cwd);
      baseName = parts.baseName || filePath;
      relPath =
        parts.relPath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '') || baseName;
    } else {
      baseName = String(ev.title || 'file').replace(/^analyzed\s+/i, '').trim() || 'file';
      relPath = baseName;
    }
    const key = (relPath || baseName).toLowerCase();
    let entry = map.get(key);
    if (!entry) {
      entry = { filePath, relPath, baseName, count: 0, isGlob };
      map.set(key, entry);
      target.push(entry);
    }
    entry.count += 1;
  }

  const maxShown = opts?.maxShown ?? 3;
  const moreSuffix = opts?.moreSuffix ?? ' more';
  const uniqueFiles = nonGlobFiles.length > 0 ? nonGlobFiles : globFiles;
  const uniqueFileCount = uniqueFiles.length || readEvents.length;
  let preview = '';
  if (uniqueFiles.length === 1 && uniqueFiles[0]!.count > 1) {
    preview = `${uniqueFiles[0]!.baseName} (×${uniqueFiles[0]!.count})`;
  } else if (uniqueFiles.length > 0) {
    const shown = uniqueFiles.slice(0, maxShown).map((f) => f.baseName);
    const extra = Math.max(0, uniqueFiles.length - maxShown);
    preview = shown.join(', ') + (extra > 0 ? `, +${extra}${moreSuffix}` : '');
  }
  const tooltip = uniqueFiles
    .map((f) => (f.count > 1 ? `${f.relPath} (×${f.count})` : f.relPath))
    .join(', ');
  return {
    uniqueFileCount,
    readCount: readEvents.length,
    thoughtCount: thoughtEvents.length,
    uniqueFiles,
    preview,
    tooltip,
  };
}

export function thoughtDurationMs(
  ev: Pick<SharedTimelineEventLike, 'durationMs' | 'title'> | undefined,
): number {
  if (!ev) return 0;
  if (typeof ev.durationMs === 'number' && Number.isFinite(ev.durationMs)) {
    return ev.durationMs;
  }
  const title = String(ev.title || '');
  if (/<1s/i.test(title)) return 500;
  const m = /(\d+(?:\.\d+)?)\s*s\b/i.exec(title);
  if (m?.[1]) return Math.round(Number(m[1]) * 1000);
  return 0;
}

function isExpandedThoughtId(
  id: string,
  expandedThoughtIds?: Set<string> | string[],
): boolean {
  if (!expandedThoughtIds) return false;
  if (expandedThoughtIds instanceof Set) return expandedThoughtIds.has(id);
  return expandedThoughtIds.includes(id);
}

export function isMicroThought(
  ev: SharedTimelineEventLike | undefined,
  opts?: { expandedThoughtIds?: Set<string> | string[]; runningLatestThoughtId?: string },
): boolean {
  if (!ev || ev.kind !== 'thought') return false;
  if (isExpandedThoughtId(ev.id, opts?.expandedThoughtIds)) return false;
  if (opts?.runningLatestThoughtId && ev.id === opts.runningLatestThoughtId) return false;
  if (thoughtDurationMs(ev) >= 5000) return false;
  const text = `${ev.subtitle ?? ''} ${ev.detail ?? ''}`;
  return !ERROR_KEYWORD_RE.test(text);
}

export function buildTraceItems<T extends SharedTimelineEventLike>(
  events: T[],
  filter: TraceFilter = 'all',
  opts?: { expandedThoughtIds?: Set<string> | string[]; runningLatestThoughtId?: string },
): Array<TraceNode<T>> {
  const mode = filter === 'edits' || filter === 'commands' ? filter : 'all';
  const cleaned = (Array.isArray(events) ? events : []).filter(
    (ev) => ev && !isPseudoPermissionEvent(ev),
  );
  if (mode === 'edits' || mode === 'commands') {
    const targetKind = mode === 'edits' ? 'edited' : 'ran';
    return cleaned
      .filter((ev) => ev.kind === targetKind)
      .map((ev) => ({ type: 'step' as const, id: ev.id, ev }));
  }

  const out: Array<TraceNode<T>> = [];
  let i = 0;
  while (i < cleaned.length) {
    const ev = cleaned[i]!;
    if (ev.kind === 'analyzed') {
      const slice: T[] = [];
      let analyzedCount = 0;
      let j = i;
      while (j < cleaned.length) {
        const cur = cleaned[j]!;
        if (cur.kind === 'analyzed') {
          slice.push(cur);
          analyzedCount += 1;
          j += 1;
          continue;
        }
        if (isMicroThought(cur, opts)) {
          const after1 = cleaned[j + 1];
          if (after1 && after1.kind === 'analyzed') {
            slice.push(cur);
            j += 1;
            continue;
          }
          const after2 = cleaned[j + 2];
          if (after1 && isMicroThought(after1, opts) && after2 && after2.kind === 'analyzed') {
            slice.push(cur, after1);
            j += 2;
            continue;
          }
          break;
        }
        break;
      }
      if (analyzedCount >= 2) {
        out.push({ type: 'explore-group', id: `explore:${slice[0]!.id}`, events: slice });
        i = j;
      } else {
        out.push({ type: 'step', id: ev.id, ev });
        i += 1;
      }
      continue;
    }

    if (isMicroThought(ev, opts)) {
      let k = i;
      while (k < cleaned.length && isMicroThought(cleaned[k], opts)) k += 1;
      const group = cleaned.slice(i, k);
      if (group.length >= 2) {
        let totalDurationMs = 0;
        for (const item of group) totalDurationMs += thoughtDurationMs(item);
        out.push({
          type: 'thought-group',
          id: `thoughts:${group[0]!.id}`,
          events: group,
          count: group.length,
          totalDurationMs,
        });
        i = k;
      } else {
        out.push({
          type: 'thought',
          id: ev.id,
          ev,
          significant: thoughtDurationMs(ev) >= 5000,
          micro: true,
        });
        i += 1;
      }
      continue;
    }

    if (ev.kind === 'thought') {
      out.push({
        type: 'thought',
        id: ev.id,
        ev,
        significant: thoughtDurationMs(ev) >= 5000,
        micro: false,
      });
    } else if (ev.kind === 'prompt') {
      out.push({ type: 'prompt', id: ev.id, ev });
    } else {
      out.push({ type: 'step', id: ev.id, ev });
    }
    i += 1;
  }
  return out;
}

function extractEditedFallbackPath(ev: SharedTimelineEventLike): string {
  if (typeof ev.filePath === 'string' && ev.filePath.trim()) return ev.filePath.trim();
  if (Array.isArray(ev.changedFiles) && ev.changedFiles[0]?.path) {
    return String(ev.changedFiles[0].path);
  }
  const m = /^Edited\s+(?!via\s+)(\S+?)(?:\s+\(\+\d+\s+-\d+\))?$/i.exec(String(ev.title || '').trim());
  return m?.[1] ? m[1] : '';
}

function pathKeyOf(p: string): string {
  return String(p || '')
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

function pathsMatch(a: string, b: string): boolean {
  const ka = pathKeyOf(a);
  const kb = pathKeyOf(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  return ka.endsWith(`/${kb}`) || kb.endsWith(`/${ka}`);
}

export function compactTraceItems<T extends SharedTimelineEventLike>(
  items: Array<TraceNode<T>>,
): Array<TraceNode<T>> {
  const source = Array.isArray(items) ? items.filter(Boolean) : [];
  const pass: Array<TraceNode<T>> = [];
  let i = 0;
  while (i < source.length) {
    const item = source[i]!;
    if (item.type !== 'step' || item.ev.kind !== 'edited') {
      pass.push(item);
      i += 1;
      continue;
    }
    const primaryPath = extractEditedFallbackPath(item.ev);
    const groupEdits: Array<{ type: 'step'; id: string; ev: T }> = [item];
    const groupEvents: T[] = [item.ev];
    let pendingEvents: T[] = [];
    let scan = i + 1;
    let groupEnd = i + 1;
    while (scan < source.length) {
      const next = source[scan]!;
      if (
        next.type === 'step' &&
        next.ev.kind === 'edited' &&
        pathsMatch(primaryPath, extractEditedFallbackPath(next.ev))
      ) {
        groupEvents.push(...pendingEvents, next.ev);
        pendingEvents = [];
        groupEdits.push(next);
        scan += 1;
        groupEnd = scan;
        continue;
      }
      if (next.type === 'thought' && next.micro) {
        pendingEvents.push(next.ev);
        scan += 1;
        continue;
      }
      if (next.type === 'thought-group') {
        pendingEvents.push(...next.events);
        scan += 1;
        continue;
      }
      if (
        next.type === 'step' &&
        next.ev.kind === 'analyzed' &&
        pathsMatch(primaryPath, String(next.ev.filePath || ''))
      ) {
        pendingEvents.push(next.ev);
        scan += 1;
        continue;
      }
      break;
    }
    if (groupEdits.length >= 2) {
      let additions = 0;
      let deletions = 0;
      for (const step of groupEdits) {
        additions += toPositiveCount(step.ev.additions);
        deletions += toPositiveCount(step.ev.deletions);
      }
      pass.push({
        type: 'edit-group',
        id: `edits:${groupEdits[0]!.id}`,
        filePath: primaryPath,
        events: groupEvents,
        editSteps: groupEdits,
        editCount: groupEdits.length,
        additions,
        deletions,
      });
      i = groupEnd;
    } else {
      pass.push(item);
      i += 1;
    }
  }
  if (pass.length > 14) {
    const first = pass.slice(0, 3);
    const last = pass.slice(pass.length - 6);
    const middle = pass.slice(3, pass.length - 6);
    return [
      ...first,
      { type: 'collapsed-middle', id: 'middle', count: middle.length, events: middle },
      ...last,
    ];
  }
  return pass;
}

export function splitLeadingMentions(raw: string): LeadingMentionsResult {
  const text = String(raw ?? '');
  const m = /^\s*((?:@[A-Za-z0-9][A-Za-z0-9._-]{0,63}[\s,;:—-]*)+)/.exec(text);
  if (!m) return { names: [], rest: text };
  const names = (m[0].match(/@[A-Za-z0-9][A-Za-z0-9._-]{0,63}/g) || []).map((s) => s.slice(1));
  return { names, rest: text.slice(m[0].length) };
}

export function formatBoardMessageDisplay(
  msg: BoardMessageDisplayInput,
  channelCount = 1,
): BoardMessageDisplayResult {
  const bodyRaw = String(msg.body ?? '');
  const lead = splitLeadingMentions(bodyRaw);
  let recipients: string[] = [];
  if (Array.isArray(msg.mentions) && msg.mentions.length > 0) {
    recipients = msg.mentions
      .map((x) => String(x || '').trim().replace(/^@+/, ''))
      .filter((x) => x && x.toLowerCase() !== 'all' && !x.startsWith('#'));
  } else {
    recipients = lead.names.filter((x) => x && x.toLowerCase() !== 'all' && !x.startsWith('#'));
  }
  recipients = recipients.filter(
    (x, i) => recipients.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i,
  );
  let displayBody = bodyRaw;
  if (recipients.length > 0 && lead.names.length > 0 && lead.rest.trim().length > 0) {
    const recLow = new Set(recipients.map((x) => x.toLowerCase()));
    if (lead.names.every((n) => recLow.has(n.toLowerCase()))) {
      displayBody = lead.rest.replace(/^[\s,;:—-]+/, '');
    }
  }
  const isLong = displayBody.split('\n').length > 5 || displayBody.length > 420;
  const normChannel = String(msg.channel ?? '').trim().replace(/^#+/, '') || 'main';
  const showChannel = Boolean(normChannel !== 'main' || channelCount > 1);
  return { recipients, displayBody, isLong, showChannel };
}

// ---------- Hybrid-Hierarchy Pixel Whale Role Resolution ----------

export type WhaleDept =
  | 'dispatch'
  | 'eng'
  | 'design'
  | 'qa'
  | 'research'
  | 'ops'
  | 'security'
  | 'data'
  | 'perf'
  | 'docs'
  | 'general';

export type SpecificWhaleDept = Exclude<WhaleDept, 'general'>;

export const WHALE_DEPT_LABELS: Record<WhaleDept, string> = {
  eng: 'Eng',
  dispatch: 'Dispatch',
  data: 'Data',
  qa: 'QA',
  ops: 'Ops',
  perf: 'Perf',
  research: 'Research',
  design: 'Design',
  security: 'Security',
  docs: 'Docs',
  general: 'General',
};

export interface WhaleRoleInput {
  name?: string;
  role?: string;
  kind?: string;
  lineageRole?: string;
}

export interface ResolvedWhaleRole {
  whaleKind: string;
  tier: 'boss' | 'supervisor' | 'dept-worker' | 'worker';
  dept?: WhaleDept;
  deptLabel?: string;
}

const SPECIFIC_DEPT_PATTERNS: Array<[SpecificWhaleDept, RegExp]> = [
  ['security', /(?:^|[-_@\s/:(),&])(?:sec|security|auth|oauth|crypto|perm|permission|guard|policy|firewall|pentest|vuln)(?:$|[-_@\s/:(),&])|安全|权限|合规|风控/],
  ['perf', /(?:^|[-_@\s/:(),&])(?:perf|performance|opt|optimize|bench|benchmark|speed|fast|cache|bundle|refactor|cleanup|prune|migration|migrate|turbo)(?:$|[-_@\s/:(),&])|性能|优化|重构|压测|提速/],
  ['data', /(?:^|[-_@\s/:(),&])(?:data|ml|ai|model|quant|analytics|stats|sql|etl|sim|spice|spectre|eda|circuit|analog|signal|dataset)(?:$|[-_@\s/:(),&])|数据|算法|模型|仿真|分析/],
  ['docs', /(?:^|[-_@\s/:(),&])(?:doc|docs|writer|readme|changelog|i18n|l10n|locale|translate|copy|pm|product|guide|manual|wiki)(?:$|[-_@\s/:(),&])|文档|翻译|本地化|产品|文案/],
  ['ops', /(?:^|[-_@\s/:(),&])(?:ops|devops|release|deploy|git|worktree|captain|sre|ci|cd)(?:$|[-_@\s/:(),&])|运维|发版|发布|船长/],
  ['qa', /(?:^|[-_@\s/:(),&])(?:qa|test|tests|verify|verifier|audit|auditor|review|reviewer|check|lint|bug|debug)(?:$|[-_@\s/:(),&])|测试|验收|审校|审计/],
  ['design', /(?:^|[-_@\s/:(),&])(?:ui|ux|fe|frontend|design|css|style|styles|visual|graph|sonar|sidecar|theme|polish|avatar|icon|whale|app-ui)(?:$|[-_@\s/:(),&])|前端|视觉|界面|设计/],
  ['research', /(?:^|[-_@\s/:(),&])(?:research|researcher|arch|architect|spec|plan|planner|analyst|study|survey|paper)(?:$|[-_@\s/:(),&])|调研|架构|研究|规划/],
  ['eng', /(?:^|[-_@\s/:(),&])(?:eng|engineer|backend|be|core|api|db|server|mcp|sdk|parser|runtime|code|impl|patch)(?:$|[-_@\s/:(),&])|后端|研发|工程|核心/],
  ['dispatch', /(?:^|[-_@\s/:(),&])(?:dispatch|dispatcher|coord|router|triage|relay|swarm|dsh-supervisor)(?:$|[-_@\s/:(),&])|调度|总控|协同|派单/],
];

const EXPLICIT_SPECIFIC_DEPT_RE =
  /(?:supervisor|dept)[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs)\b/;
const EXPLICIT_ANY_DEPT_RE =
  /(?:supervisor|dept)[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs|general)\b/;
const EXPLICIT_KIND_DEPT_RE =
  /^dept[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs)\b/;
const GENERIC_SUPERVISOR_NAME_RE = /^(?:supervisor|dsh-supervisor|swarm-supervisor)$/;
const GENERIC_WORKER_NAME_RE = /^(?:worker|member|executor|dsh|agent|run|subagent|task[-_]?\w*)$/i;
const BOSS_PROBE_RE = /(?:^|[-_@\s/:(),&])(?:boss|lead|coordinator|main-session)(?:$|[-_@\s/:(),&])/;

export function matchSpecificWhaleDept(probe: string): SpecificWhaleDept | undefined {
  const low = String(probe ?? '').toLowerCase();
  if (!low.trim()) return undefined;
  const explicit = EXPLICIT_SPECIFIC_DEPT_RE.exec(low);
  if (explicit?.[1]) return explicit[1] as SpecificWhaleDept;
  for (const [dept, pattern] of SPECIFIC_DEPT_PATTERNS) {
    if (pattern.test(low)) return dept;
  }
  return undefined;
}

export function resolveSupervisorDept(name: string, kindOrRole?: string): WhaleDept {
  const lowName = String(name ?? '').trim().replace(/^@+/, '').toLowerCase();
  const lowExtra = String(kindOrRole ?? '').trim().toLowerCase();
  const explicitExtra = EXPLICIT_ANY_DEPT_RE.exec(lowExtra);
  if (explicitExtra?.[1]) return explicitExtra[1] as WhaleDept;
  const explicitName = EXPLICIT_ANY_DEPT_RE.exec(lowName);
  if (explicitName?.[1]) return explicitName[1] as WhaleDept;
  if (lowName && !GENERIC_SUPERVISOR_NAME_RE.test(lowName)) {
    const byName = matchSpecificWhaleDept(lowName);
    if (byName) return byName;
  }
  const byExtra = matchSpecificWhaleDept(lowExtra);
  if (byExtra) return byExtra;
  if (lowName === 'dsh-supervisor' || lowName === 'swarm-supervisor') return 'dispatch';
  return 'general';
}

export function resolveWhaleRole(input: WhaleRoleInput): ResolvedWhaleRole {
  const rawName = String(input?.name ?? '').trim().replace(/^@+/, '');
  const rawRole = String(input?.role ?? '').trim();
  const rawKind = String(input?.kind ?? '').trim();
  const rawLineage = String(input?.lineageRole ?? '').trim();
  const lowName = rawName.toLowerCase();
  const lowRole = rawRole.toLowerCase();
  const lowKind = rawKind.toLowerCase();
  const lowLineage = rawLineage.toLowerCase();

  // Priority 1: Boss keeps royal-blue crown
  const bossProbe = `${lowName} ${lowRole} ${lowKind}`.trim();
  if (
    lowKind === 'boss' ||
    lowKind === 'lead' ||
    lowKind === 'coordinator' ||
    lowName === 'coordinator' ||
    BOSS_PROBE_RE.test(bossProbe)
  ) {
    return { whaleKind: 'boss', tier: 'boss' };
  }

  // Priority 2: Supervisor wears 10+1 dept hat (fallback: general star circlet)
  if (
    lowKind === 'supervisor' ||
    /^supervisor[-_\s:]/.test(lowKind) ||
    /supervisor/.test(lowName) ||
    /supervisor/.test(lowRole) ||
    /supervisor/.test(lowKind)
  ) {
    const dept = resolveSupervisorDept(rawName, `${rawRole} ${rawKind}`.trim());
    return {
      whaleKind: `supervisor-${dept}`,
      tier: 'supervisor',
      dept,
      deptLabel: WHALE_DEPT_LABELS[dept],
    };
  }

  // Priority 3: Subordinate worker under supervisor stays hatless
  if (
    lowKind === 'subagent' ||
    lowKind === 'swarm-worker' ||
    lowLineage === 'swarm-worker' ||
    lowLineage === 'subagent'
  ) {
    return { whaleKind: 'subagent', tier: 'worker' };
  }

  // Priority 4: Direct independent worker matches 10 concrete depts, else stays hatless candy whale
  const explicitKind = EXPLICIT_KIND_DEPT_RE.exec(lowKind);
  let dept: SpecificWhaleDept | undefined = explicitKind?.[1] as SpecificWhaleDept | undefined;
  if (!dept && lowName && !GENERIC_WORKER_NAME_RE.test(lowName)) {
    dept = matchSpecificWhaleDept(lowName);
  }
  if (!dept && lowRole) {
    dept = matchSpecificWhaleDept(lowRole);
  }
  if (dept) {
    return {
      whaleKind: `dept-${dept}`,
      tier: 'dept-worker',
      dept,
      deptLabel: WHALE_DEPT_LABELS[dept],
    };
  }
  return { whaleKind: lowKind === 'dsh' ? 'dsh' : 'executor', tier: 'worker' };
}

export function appendDeptToRoleLabel(roleText: string | undefined, dept?: WhaleDept): string {
  const base = String(roleText ?? '').trim();
  if (!dept) return base;
  const label = WHALE_DEPT_LABELS[dept];
  if (!base) return label;
  const re = new RegExp(`(?:^|[\\s·/_():&-]|[^a-z0-9])${label}(?:$|[\\s·/_():&-]|[^a-z0-9])`, 'i');
  return re.test(base) ? base : `${base} · ${label}`;
}
