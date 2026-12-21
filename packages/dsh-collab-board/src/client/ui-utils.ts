import {
  WHALE_DEPT_LABELS,
  appendDeptToRoleLabel,
  buildTraceItems,
  cleanRunTitle,
  compactTraceItems,
  formatBoardMessageDisplay,
  formatFilePathParts,
  isGlobReadEvent,
  isMicroThought,
  isPseudoPermissionEvent,
  matchSpecificWhaleDept,
  resolveSupervisorDept,
  resolveWhaleRole,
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
  WHALE_DEPT_LABELS,
  appendDeptToRoleLabel,
  buildTraceItems,
  cleanRunTitle,
  compactTraceItems,
  formatBoardMessageDisplay,
  formatFilePathParts,
  isGlobReadEvent,
  isMicroThought,
  isPseudoPermissionEvent,
  matchSpecificWhaleDept,
  resolveSupervisorDept,
  resolveWhaleRole,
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

export interface DiffLine {
  type: 'meta' | 'hunk' | 'add' | 'del' | 'context';
  text: string;
}

export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'code'; lang: string; text: string }
  | {
      kind: 'table';
      headers: string[];
      aligns: Array<'' | 'left' | 'center' | 'right'>;
      rows: string[][];
    }
  | { kind: 'p'; lines: string[] };

export interface ChangedFileInput {
  path: string;
  status?: string;
  additions?: number;
  deletions?: number;
}

export interface TimelineEventLike {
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
  changedFiles?: ChangedFileInput[];
  status?: 'running' | 'ok' | 'error';
  durationMs?: number;
  detail?: string;
}

export interface ChangedFileEntry {
  filePath: string;
  relPath: string;
  baseName: string;
  status: string;
  additions: number;
  deletions: number;
  editCount: number;
  eventId?: string;
}

export type TraceNode = SharedTraceNode<TimelineEventLike>;

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

export function formatTokens(n: number | undefined): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, n) : 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  return v.toLocaleString();
}

export function formatCompactModel(provider?: string, model?: string, effort?: string): string {
  let rawProvider = String(provider ?? '').trim();
  let rawModel = String(model ?? '').trim();
  if (!rawModel && rawProvider.includes('/')) {
    const idx = rawProvider.indexOf('/');
    rawModel = rawProvider.slice(idx + 1).trim();
    rawProvider = rawProvider.slice(0, idx).trim();
  }
  if (rawModel.includes('/')) {
    const idx = rawModel.indexOf('/');
    const maybeProv = rawModel.slice(0, idx).trim();
    if (!rawProvider) rawProvider = maybeProv;
    rawModel = rawModel.slice(idx + 1).trim();
  }
  const shortProv =
    rawProvider && rawProvider.toLowerCase() !== 'deepseek-official'
      ? rawProvider.replace(/^deepseek-/i, '')
      : '';
  const shortModel = rawModel
    .replace(/^deepseek-/i, '')
    .replace(/\bv(\d+)-(\d+)\b/g, 'v$1.$2');
  const eff = String(effort ?? '').trim();
  return [shortProv, shortModel, eff].filter(Boolean).join(' · ');
}

export function shortCwd(cwd: string): string {
  const parts = String(cwd || '').replaceAll('\\', '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

export function formatRelativeTime(iso: string | undefined, isZh: boolean): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return isZh ? '刚刚' : 'just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return isZh ? `${min}分钟前` : `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return isZh ? `${hr}小时前` : `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return isZh ? `${day}天前` : `${day}d ago`;
}

export function fileBadgeInfo(filePath: string): { label: string; tone: 'blue' | 'amber' | 'green' | 'purple' | 'teal' | 'neutral' } {
  const { baseName } = formatFilePathParts(filePath);
  const dot = baseName.toLowerCase().lastIndexOf('.');
  const ext = dot >= 0 ? baseName.toLowerCase().slice(dot + 1) : '';
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return { label: 'TS', tone: 'blue' };
    case 'tsx':
      return { label: 'TSX', tone: 'blue' };
    case 'js':
    case 'mjs':
    case 'cjs':
      return { label: 'JS', tone: 'amber' };
    case 'jsx':
      return { label: 'JSX', tone: 'amber' };
    case 'json':
    case 'jsonc':
      return { label: '{}', tone: 'teal' };
    case 'md':
    case 'mdx':
      return { label: 'MD', tone: 'purple' };
    case 'css':
    case 'scss':
    case 'less':
      return { label: 'CSS', tone: 'blue' };
    case 'html':
    case 'htm':
    case 'svg':
      return { label: '<>', tone: 'amber' };
    case 'py':
      return { label: 'PY', tone: 'green' };
    case 'rs':
      return { label: 'RS', tone: 'amber' };
    case 'go':
      return { label: 'GO', tone: 'teal' };
    case 'yml':
    case 'yaml':
    case 'toml':
      return { label: 'YML', tone: 'purple' };
    case 'sh':
    case 'bash':
    case 'ps1':
      return { label: '>_', tone: 'green' };
    default:
      return { label: ext ? ext.slice(0, 3).toUpperCase() : 'FILE', tone: 'neutral' };
  }
}

export function parseUnifiedDiff(diffText: string): DiffLine[] {
  if (!diffText) return [];
  return diffText.split(/\r?\n/).map((line) => {
    if (
      line.startsWith('diff --git') ||
      line.startsWith('*** ') ||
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

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !(s.length >= 2 && s[s.length - 2] === '\\')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length && s[i + 1] === '|' && !inCode) {
      cur += '|';
      i += 1;
      continue;
    }
    if (c === '`') {
      inCode = !inCode;
      cur += c;
      continue;
    }
    if (c === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAligns(sepLine: string): Array<'' | 'left' | 'center' | 'right'> | null {
  if (!sepLine.includes('|')) return null;
  const cells = splitTableRow(sepLine);
  if (cells.length === 0) return null;
  const aligns: Array<'' | 'left' | 'center' | 'right'> = [];
  for (const c of cells) {
    if (!/^:?-+:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
    else if (c.endsWith(':')) aligns.push('right');
    else if (c.startsWith(':')) aligns.push('left');
    else aligns.push('');
  }
  return aligns;
}

export function parseMarkdownBlocks(rawText: string): MarkdownBlock[] {
  const text = String(rawText || '').trim();
  if (!text) return [];
  const segments = text.split(/```([^\n]*)\n([\s\S]*?)```/g);
  const out: MarkdownBlock[] = [];

  for (let i = 0; i < segments.length; i += 3) {
    const prose = segments[i] ?? '';
    const blocks = prose.split(/\r?\n\s*\r?\n/);
    for (const blk of blocks) {
      const lines = blk.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length === 0) continue;

      let li = 0;
      while (li < lines.length) {
        const line = lines[li]!;
        if (/^\s{0,3}#{1,6}\s+/.test(line)) {
          const m = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
          out.push({ kind: 'heading', level: m ? m[1]!.length : 3, text: (m ? m[2]! : line).trim() });
          li += 1;
          continue;
        }
        if (li + 1 < lines.length && line.includes('|')) {
          const aligns = parseTableAligns(lines[li + 1]!);
          if (aligns && aligns.length > 0) {
            const headers = splitTableRow(line);
            const rows: string[][] = [];
            li += 2;
            while (li < lines.length && lines[li]!.includes('|')) {
              rows.push(splitTableRow(lines[li]!));
              li += 1;
            }
            out.push({ kind: 'table', headers, aligns, rows });
            continue;
          }
        }
        if (/^\s*[-*+]\s+/.test(line)) {
          const items: string[] = [];
          while (li < lines.length && /^\s*[-*+]\s+/.test(lines[li]!)) {
            items.push(lines[li]!.replace(/^\s*[-*+]\s+/, ''));
            li += 1;
          }
          out.push({ kind: 'ul', items });
          continue;
        }
        if (/^\s*\d+[.)]\s+/.test(line)) {
          const items: string[] = [];
          while (li < lines.length && /^\s*\d+[.)]\s+/.test(lines[li]!)) {
            items.push(lines[li]!.replace(/^\s*\d+[.)]\s+/, ''));
            li += 1;
          }
          out.push({ kind: 'ol', items });
          continue;
        }
        const pLines: string[] = [];
        while (
          li < lines.length &&
          !/^\s{0,3}#{1,6}\s+/.test(lines[li]!) &&
          !/^\s*[-*+]\s+/.test(lines[li]!) &&
          !/^\s*\d+[.)]\s+/.test(lines[li]!) &&
          !(li + 1 < lines.length && lines[li]!.includes('|') && parseTableAligns(lines[li + 1]!))
        ) {
          pLines.push(lines[li]!);
          li += 1;
        }
        if (pLines.length > 0) out.push({ kind: 'p', lines: pLines });
      }
    }
    if (i + 2 < segments.length) {
      out.push({ kind: 'code', lang: (segments[i + 1] ?? '').trim(), text: segments[i + 2] ?? '' });
    }
  }
  return out;
}

export function splitMentionSegments(body: string): Array<{ text: string; isMention: boolean }> {
  const src = String(body || '');
  const re = /(@(?:#?[A-Za-z0-9][A-Za-z0-9._-]{0,63}))/g;
  const out: Array<{ text: string; isMention: boolean }> = [];
  let lastIdx = 0;
  for (const m of src.matchAll(re)) {
    const idx = m.index ?? 0;
    const prev = idx > 0 ? src[idx - 1]! : '';
    if (prev && !/[\s,;(]/.test(prev)) continue;
    if (idx > lastIdx) out.push({ text: src.slice(lastIdx, idx), isMention: false });
    out.push({ text: m[1]!, isMention: true });
    lastIdx = idx + m[1]!.length;
  }
  if (lastIdx < src.length) out.push({ text: src.slice(lastIdx), isMention: false });
  return out.length > 0 ? out : [{ text: src, isMention: false }];
}

// ---------- Preview & Changed Files ----------

export function cleanPreviewText(raw: string | undefined): string {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  let httpCode = '';
  const looksJson = /^\s*[\{\[]/.test(s) || /"message"\s*:/.test(s);
  const lead = /^(?:HTTP\s+)?([45]\d\d)\s*(?:[:·-]\s*)?/i.exec(s);
  if (lead && (looksJson || /^HTTP\s+/i.test(s) || /^\s*[45]\d\d\s*:/.test(s))) {
    httpCode = `HTTP ${lead[1]}`;
    s = s.slice(lead[0].length).trim();
  }
  const jsonStart = s.indexOf('{');
  if (jsonStart !== -1) {
    const jsonPart = s.slice(jsonStart);
    let extracted = '';
    try {
      const parsed = JSON.parse(jsonPart) as unknown;
      if (typeof parsed === 'string') extracted = parsed;
      else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const nestedErr = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>).message : undefined;
        const cand = obj.message ?? nestedErr ?? obj.error ?? obj.detail ?? obj.msg ?? '';
        extracted = typeof cand === 'string' ? cand : (cand ? JSON.stringify(cand) : '');
      }
    } catch {
      extracted = '';
    }
    if (!extracted) {
      const mm = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(s);
      if (mm?.[1]) {
        try {
          extracted = JSON.parse(`"${mm[1]}"`) as string;
        } catch {
          extracted = mm[1];
        }
      }
    }
    if (extracted) s = extracted;
    else if (httpCode || looksJson) {
      s = s.replace(/^\{+|\}+$/g, '').replace(/\s*,\s*/g, ' · ').replace(/"/g, '').trim();
    }
  }
  s = s
    .replace(/```[a-zA-Z0-9_-]*\s*/g, ' ')
    .replace(/!?\[([^\]]+)\]\((?:<[^>]+>|[^)\n]+)\)/g, '$1')
    .replace(/!?\[([^\]]+)\]\([^)\n]*$/g, '$1')
    .replace(/`/g, '')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/~~/g, '')
    .replace(/(^|[^*])\*(?!\s|\*)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1$2')
    .replace(/^\s*(?:>\s*|[-*]\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (httpCode) s = s ? `${httpCode} · ${s}` : httpCode;
  return s;
}

function toCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function extractEditedFallbackPath(ev: TimelineEventLike): string {
  if (typeof ev.filePath === 'string' && ev.filePath.trim()) return ev.filePath.trim();
  if (Array.isArray(ev.changedFiles) && ev.changedFiles[0]?.path) return String(ev.changedFiles[0].path);
  const m = /^Edited\s+(?!via\s+)(\S+?)(?:\s+\(\+\d+\s+-\d+\))?$/i.exec(String(ev.title || '').trim());
  return m?.[1] ? m[1] : '';
}

function normalizeChangedKey(rawPath: string, cwd?: string): { pathStr: string; relPath: string; baseName: string; key: string } | null {
  const pathStr = String(rawPath || '').trim();
  if (!pathStr) return null;
  const parts = formatFilePathParts(pathStr, cwd);
  const relPath = parts.relPath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!relPath) return null;
  return { pathStr, relPath, baseName: parts.baseName || relPath, key: relPath.toLowerCase() };
}

export function collectChangedFiles(
  run: { cwd?: string; changedFiles?: ChangedFileInput[] } | null | undefined,
  events: TimelineEventLike[] | undefined,
): ChangedFileEntry[] {
  const cwd = run?.cwd;
  const byKey = new Map<string, ChangedFileEntry>();
  const hasRunStats = new Set<string>();

  const put = (
    rawPath: string | undefined,
    status: string | undefined,
    additions: unknown,
    deletions: unknown,
    eventId: string | undefined,
    isEdit: boolean,
  ) => {
    if (!rawPath) return null;
    const norm = normalizeChangedKey(rawPath, cwd);
    if (!norm) return null;
    const add = toCount(additions);
    const del = toCount(deletions);
    let entry = byKey.get(norm.key);
    if (!entry) {
      entry = {
        filePath: norm.pathStr,
        relPath: norm.relPath,
        baseName: norm.baseName,
        status: status || 'modified',
        additions: 0,
        deletions: 0,
        editCount: 0,
        ...(eventId ? { eventId } : {}),
      };
      byKey.set(norm.key, entry);
    }
    if (eventId) entry.eventId = eventId;
    if (status && status !== 'modified') entry.status = status;
    if (!hasRunStats.has(norm.key)) {
      if (isEdit) {
        entry.additions += add;
        entry.deletions += del;
      } else {
        entry.additions = Math.max(entry.additions, add);
        entry.deletions = Math.max(entry.deletions, del);
      }
    }
    if (isEdit) entry.editCount += 1;
    return { key: norm.key, add, del };
  };

  for (const cf of run?.changedFiles ?? []) {
    if (!cf?.path) continue;
    const res = put(cf.path, cf.status, cf.additions, cf.deletions, undefined, false);
    if (res && (res.add > 0 || res.del > 0)) hasRunStats.add(res.key);
  }
  for (const ev of events ?? []) {
    if (!ev || ev.kind !== 'edited') continue;
    if (Array.isArray(ev.changedFiles) && ev.changedFiles.length > 0) {
      for (const cf of ev.changedFiles) {
        if (cf?.path) put(cf.path, cf.status, cf.additions, cf.deletions, ev.id, true);
      }
    } else {
      const fp = extractEditedFallbackPath(ev);
      if (fp) put(fp, 'modified', ev.additions, ev.deletions, ev.id, true);
    }
  }
  return [...byKey.values()];
}

export const DSH_CONTENT_WIDTH_PREF_KEY = 'dsh.conversation.contentWidth';
export const DSH_CONTENT_WIDTH_MIN = 640;
export const DSH_CONTENT_WIDTH_DEFAULT_MAX = 900;
export const DSH_CONTENT_WIDTH_EDGE_BUDGET = 96;

export function readDshContentWidthPreference(
  storage?: Pick<Storage, 'getItem'> | null,
): number | null {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage;
    if (!store) return null;
    const raw = store.getItem(DSH_CONTENT_WIDTH_PREF_KEY);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function resolveDshContentWidth(
  columnWidth: number,
  preference: number | null,
  defaultMax = DSH_CONTENT_WIDTH_DEFAULT_MAX,
  edgeBudget = DSH_CONTENT_WIDTH_EDGE_BUDGET,
): number {
  if (!Number.isFinite(columnWidth) || columnWidth <= 0) return defaultMax;
  const max = Math.max(DSH_CONTENT_WIDTH_MIN, Math.round(columnWidth - edgeBudget));
  if (preference !== null && Number.isFinite(preference) && preference > 0) {
    return Math.round(Math.min(Math.max(preference, DSH_CONTENT_WIDTH_MIN), max));
  }
  return Math.min(defaultMax, max);
}

export interface ProjectMemberInput {
  id: string;
  name: string;
  cwd: string;
  status: string;
  createdAt?: string;
}

export type GroupedMemberItem<T extends ProjectMemberInput> = T & {
  runCount: number;
  isActive: boolean;
};

export interface ProjectMemberGroup<T extends ProjectMemberInput> {
  projectKey: string;
  projectPath: string;
  projectName: string;
  activeCount: number;
  latestAtMs: number;
  members: Array<GroupedMemberItem<T>>;
}

function isMemberActiveStatus(status: string): boolean {
  const s = String(status || '').toLowerCase();
  return s === 'running' || s === 'waiting' || s === 'help';
}

function parseIsoMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function groupMembersByProject<T extends ProjectMemberInput>(members: T[]): ProjectMemberGroup<T>[] {
  const groups = new Map<
    string,
    {
      projectKey: string;
      projectPath: string;
      projectName: string;
      latestAtMs: number;
      byMember: Map<string, GroupedMemberItem<T>>;
    }
  >();

  for (const m of members) {
    const rawPath = String(m.cwd || '').trim();
    const projectKey = rawPath.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase() || '__unknown__';
    let group = groups.get(projectKey);
    if (!group) {
      group = {
        projectKey,
        projectPath: rawPath,
        projectName: rawPath ? shortCwd(rawPath) : 'Other',
        latestAtMs: 0,
        byMember: new Map(),
      };
      groups.set(projectKey, group);
    }

    const memberKey = String(m.name || m.id || '').trim().toLowerCase() || m.id;
    const ms = parseIsoMs(m.createdAt);
    if (ms > group.latestAtMs) group.latestAtMs = ms;
    const active = isMemberActiveStatus(m.status);
    const existing = group.byMember.get(memberKey);
    if (!existing) {
      group.byMember.set(memberKey, { ...m, runCount: 1, isActive: active });
    } else {
      const existingMs = parseIsoMs(existing.createdAt);
      const nextCount = existing.runCount + 1;
      const nextActive = existing.isActive || active;
      if (ms > existingMs) {
        group.byMember.set(memberKey, { ...m, runCount: nextCount, isActive: nextActive });
      } else {
        existing.runCount = nextCount;
        existing.isActive = nextActive;
      }
    }
  }

  const out: ProjectMemberGroup<T>[] = [];
  for (const g of groups.values()) {
    const deduped = [...g.byMember.values()].sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return parseIsoMs(b.createdAt) - parseIsoMs(a.createdAt);
    });
    const activeCount = deduped.filter((m) => m.isActive).length;
    out.push({
      projectKey: g.projectKey,
      projectPath: g.projectPath,
      projectName: g.projectName,
      activeCount,
      latestAtMs: g.latestAtMs,
      members: deduped,
    });
  }

  out.sort((a, b) => {
    if ((a.activeCount > 0) !== (b.activeCount > 0)) return a.activeCount > 0 ? -1 : 1;
    if (b.latestAtMs !== a.latestAtMs) return b.latestAtMs - a.latestAtMs;
    return a.projectName.localeCompare(b.projectName);
  });

  return out;
}
