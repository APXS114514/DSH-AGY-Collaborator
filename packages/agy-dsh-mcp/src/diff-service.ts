import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  extractPatchSectionForFile,
  type ChangedFileSummary,
  type TimelineEvent,
} from '@agy-dsh-collab/shared';

const execFileAsync = promisify(execFile);

export interface WorkspaceBaseline {
  isGitRepo: boolean;
  headRef?: string;
  preExistingDirty: Set<string>;
}

export interface FileDiffResult {
  filePath: string;
  absolutePath: string;
  status: ChangedFileSummary['status'];
  additions: number;
  deletions: number;
  diff: string;
  truncated: boolean;
}

export interface FileDiffOptions {
  event?: TimelineEvent;
  fallbackEvents?: TimelineEvent[];
}

export interface EditEventDiff {
  diff: string;
  additions: number;
  deletions: number;
  status: ChangedFileSummary['status'];
}

type LineDiffOp = { type: 'context' | 'add' | 'del'; text: string };

const MAX_DIFF_BYTES = 180_000;
const MAX_LCS_CELLS = 40_000;

async function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout };
  } catch (err) {
    const maybeStdout = (err as { stdout?: unknown })?.stdout;
    if (typeof maybeStdout === 'string' && maybeStdout.length > 0) {
      return { ok: true, stdout: maybeStdout };
    }
    return { ok: false, stdout: '' };
  }
}

export function normalizeRelPath(cwd: string, targetPath: string): string {
  const abs = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(cwd, targetPath);
  return path.relative(path.resolve(cwd), abs).replaceAll('\\', '/');
}

/**
 * Snapshot git HEAD and pre-existing dirty files before starting a task.
 */
export async function captureWorkspaceBaseline(cwd: string): Promise<WorkspaceBaseline> {
  const probe = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (!probe.ok || probe.stdout.trim() !== 'true') {
    return { isGitRepo: false, preExistingDirty: new Set() };
  }
  const head = await runGit(cwd, ['rev-parse', 'HEAD']);
  const status = await runGit(cwd, ['status', '--porcelain']);
  const preExistingDirty = new Set<string>();
  for (const line of status.stdout.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const raw = line.slice(3).trim();
    const renamed = raw.includes(' -> ') ? raw.split(' -> ').pop()! : raw;
    preExistingDirty.add(renamed.replaceAll('\\', '/'));
  }
  return {
    isGitRepo: true,
    headRef: head.ok ? head.stdout.trim() : undefined,
    preExistingDirty,
  };
}

/**
 * Compute changed files summary for a task using git status/numstat plus event-observed edits.
 */
export async function computeChangedFiles(
  cwd: string,
  baseline: WorkspaceBaseline | undefined,
  editedPathsFromEvents: string[],
  editedFileSummaries?: ChangedFileSummary[],
): Promise<ChangedFileSummary[]> {
  const map = new Map<string, ChangedFileSummary>();
  const eventSet = new Set(editedPathsFromEvents.map((p) => normalizeRelPath(cwd, p)));

  const summaryMap = new Map<string, ChangedFileSummary>();
  for (const summary of editedFileSummaries ?? []) {
    if (!summary || typeof summary.path !== 'string' || !summary.path.trim()) continue;
    const rel = normalizeRelPath(cwd, summary.path);
    if (!rel) continue;
    const key = rel.replace(/^\.\//, '').toLowerCase();
    const existing = summaryMap.get(key);
    if (existing) {
      existing.additions += summary.additions ?? 0;
      existing.deletions += summary.deletions ?? 0;
      if (summary.status && summary.status !== 'modified') {
        existing.status = summary.status;
      }
    } else {
      summaryMap.set(key, {
        path: rel,
        status: summary.status ?? 'modified',
        additions: summary.additions ?? 0,
        deletions: summary.deletions ?? 0,
      });
    }
  }

  if (baseline?.isGitRepo) {
    const numstat = await runGit(cwd, ['diff', '--numstat', 'HEAD']);
    if (numstat.ok) {
      for (const line of numstat.stdout.split(/\r?\n/)) {
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const add = Number.parseInt(parts[0]!, 10) || 0;
        const del = Number.parseInt(parts[1]!, 10) || 0;
        const rel = parts.slice(2).join('\t').replaceAll('\\', '/');
        if (baseline.preExistingDirty.has(rel) && !eventSet.has(rel)) continue;
        map.set(rel, { path: rel, status: 'modified', additions: add, deletions: del });
      }
    }

    const untracked = await runGit(cwd, ['ls-files', '--others', '--exclude-standard']);
    if (untracked.ok) {
      for (const line of untracked.stdout.split(/\r?\n/)) {
        const rel = line.trim().replaceAll('\\', '/');
        if (!rel) continue;
        if (baseline.preExistingDirty.has(rel) && !eventSet.has(rel)) continue;
        const abs = path.resolve(cwd, rel);
        let lineCount = 0;
        try {
          if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
            lineCount = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
          }
        } catch {
          // ignore
        }
        map.set(rel, { path: rel, status: 'added', additions: lineCount, deletions: 0 });
      }
    }
  }

  for (const rel of eventSet) {
    if (!rel || map.has(rel)) continue;
    const summary = summaryMap.get(rel.replace(/^\.\//, '').toLowerCase());
    if (summary) {
      map.set(rel, {
        path: rel,
        status: summary.status,
        additions: summary.additions,
        deletions: summary.deletions,
      });
      continue;
    }
    const abs = path.resolve(cwd, rel);
    const exists = fs.existsSync(abs);
    map.set(rel, {
      path: rel,
      status: exists ? 'modified' : 'deleted',
      additions: 0,
      deletions: 0,
    });
  }

  for (const [key, summary] of summaryMap) {
    const alreadyInMap = [...map.keys()].some(
      (existing) => existing.replace(/^\.\//, '').toLowerCase() === key,
    );
    if (alreadyInMap) continue;
    map.set(summary.path, {
      path: summary.path,
      status: summary.status,
      additions: summary.additions,
      deletions: summary.deletions,
    });
  }

  return [...map.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function buildAddedFileUnifiedDiff(relPath: string, content: string): { diff: string; additions: number } {
  const lines = content.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ];
  const body = lines.map((l) => `+${l}`);
  return {
    diff: [...header, ...body].join('\n'),
    additions: lines.length,
  };
}

function countDiffChanges(diffText: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

interface ParsedToolDetail {
  args: Record<string, unknown>;
  output: string;
}

/**
 * Parse the `$ args:\\n<JSON>` / `$ output:\\n<text>` detail sections written by `EventMapper`.
 * Returns the raw result text separately so `apply_patch` can recover a patch from tool output.
 */
function parseToolDetail(detail: string | undefined): ParsedToolDetail {
  const text = typeof detail === 'string' ? detail : '';
  const argsMarker = '$ args:\n';
  const outputMarker = '\n\n$ output:\n';
  const argsIdx = text.indexOf(argsMarker);
  const outputIdx = text.indexOf(outputMarker);
  const output =
    outputIdx >= 0
      ? text.slice(outputIdx + outputMarker.length)
      : text.startsWith('$ output:\n')
        ? text.slice('$ output:\n'.length)
        : '';

  let args: Record<string, unknown> = {};
  if (argsIdx >= 0) {
    const start = argsIdx + argsMarker.length;
    const end = outputIdx > argsIdx ? outputIdx : text.length;
    try {
      const parsed = JSON.parse(text.slice(start, end)) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      // Args may be truncated by the event detail cap; treat as unknown.
    }
  } else {
    // Some legacy events store only raw JSON args.
    try {
      const parsed = JSON.parse(text.trim()) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore non-JSON detail
    }
  }

  return { args, output };
}

function looksLikePatch(text: string): boolean {
  return /(^|\n)(@@ |--- |\+\+\+ |\*\*\* (Begin Patch|Update File:|Add File:|Delete File:))/.test(text);
}

/**
 * Normalize a patch payload (unified diff, or Codex `*** Begin Patch` / `*** Update File:`)
 * to a displayable unified diff with `--- a/<relPath>` and `+++ b/<relPath>` headers.
 */
function normalizePatchDiff(relPath: string, patchText: string): EditEventDiff | undefined {
  const lines = patchText.replace(/\r\n?/g, '\n').split('\n');
  const body: string[] = [];
  let status: ChangedFileSummary['status'] = 'modified';

  for (const line of lines) {
    if (/^\*\*\* (Begin Patch|End Patch)\s*$/i.test(line)) continue;
    if (/^\*\*\* Update File:/i.test(line)) continue;
    if (/^\*\*\* Add File:/i.test(line)) {
      status = 'added';
      continue;
    }
    if (/^\*\*\* Delete File:/i.test(line)) {
      status = 'deleted';
      continue;
    }
    if (/^\*\*\* /.test(line)) continue;
    if (/^diff --git\s/i.test(line)) continue;
    if (/^new file mode\s/i.test(line)) {
      status = 'added';
      continue;
    }
    if (/^deleted file mode\s/i.test(line)) {
      status = 'deleted';
      continue;
    }
    if (/^index [0-9a-f]+/i.test(line)) continue;
    body.push(line);
  }

  const firstMarker = body.findIndex(
    (line) =>
      line.startsWith('@@') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ '),
  );
  if (firstMarker > 0) body.splice(0, firstMarker);
  while (body.length > 0 && body[0]!.trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1]!.trim() === '') body.pop();
  if (body.length === 0) return undefined;

  const firstHunk = body.findIndex((line) => line.startsWith('@@'));
  const headerZone = firstHunk >= 0 ? body.slice(0, firstHunk) : body;
  const hasMinusHeader = headerZone.some((line) => line.startsWith('--- '));
  const hasPlusHeader = headerZone.some((line) => line.startsWith('+++ '));
  const header: string[] = [];
  if (!hasMinusHeader) header.push(`--- a/${relPath}`);
  if (!hasPlusHeader) header.push(`+++ b/${relPath}`);
  if (body.some((line) => line.startsWith('--- /dev/null'))) status = 'added';
  if (body.some((line) => line.startsWith('+++ /dev/null'))) status = 'deleted';

  const diff = [...header, ...body].join('\n');
  const counts = countDiffChanges(diff);
  if (counts.additions === 0 && counts.deletions === 0) return undefined;
  return { diff, additions: counts.additions, deletions: counts.deletions, status };
}

function splitDiffLines(text: string | undefined): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, '\n');
  if (normalized.length === 0) return [];
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.length === 0 ? [''] : trimmed.split('\n');
}

function lcsLineOps(before: string[], after: string[]): LineDiffOp[] {
  const n = before.length;
  const m = after.length;
  if (n === 0) return after.map((text) => ({ type: 'add' as const, text }));
  if (m === 0) return before.map((text) => ({ type: 'del' as const, text }));

  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = table[i]!;
    const nextRow = table[i + 1]!;
    for (let j = m - 1; j >= 0; j -= 1) {
      row[j] = before[i] === after[j] ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!);
    }
  }

  const ops: LineDiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      ops.push({ type: 'context', text: before[i]! });
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      ops.push({ type: 'del', text: before[i]! });
      i += 1;
    } else {
      ops.push({ type: 'add', text: after[j]! });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', text: before[i]! });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', text: after[j]! });
    j += 1;
  }
  return ops;
}

/**
 * Minimal line diff for an edit operation, trimmed around common prefix/suffix so large
 * unchanged regions stay as context lines instead of being reported as removed/added.
 */
function computeLineDiff(oldText: string, newText: string): LineDiffOp[] {
  const before = splitDiffLines(oldText);
  const after = splitDiffLines(newText);
  const n = before.length;
  const m = after.length;

  let prefix = 0;
  while (prefix < n && prefix < m && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    before[n - 1 - suffix] === after[m - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops: LineDiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) ops.push({ type: 'context', text: before[i]! });

  const middleBefore = before.slice(prefix, n - suffix);
  const middleAfter = after.slice(prefix, m - suffix);
  if (middleBefore.length * middleAfter.length <= MAX_LCS_CELLS) {
    ops.push(...lcsLineOps(middleBefore, middleAfter));
  } else {
    for (const text of middleBefore) ops.push({ type: 'del', text });
    for (const text of middleAfter) ops.push({ type: 'add', text });
  }

  for (let i = n - suffix; i < n; i += 1) ops.push({ type: 'context', text: before[i]! });
  return ops;
}

function renderHunk(ops: LineDiffOp[]): string[] {
  const oldCount = ops.reduce((count, op) => count + (op.type === 'add' ? 0 : 1), 0);
  const newCount = ops.reduce((count, op) => count + (op.type === 'del' ? 0 : 1), 0);
  const oldStart = oldCount === 0 ? 0 : 1;
  const newStart = newCount === 0 ? 0 : 1;
  const lines = [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`];
  for (const op of ops) {
    const prefix = op.type === 'context' ? ' ' : op.type === 'add' ? '+' : '-';
    lines.push(`${prefix}${op.text}`);
  }
  return lines;
}

function buildDiffFromOps(
  relPath: string,
  hunks: LineDiffOp[][],
  status: ChangedFileSummary['status'],
): EditEventDiff {
  let additions = 0;
  let deletions = 0;
  const lines = [`--- a/${relPath}`, `+++ b/${relPath}`];
  for (const ops of hunks) {
    lines.push(...renderHunk(ops));
    for (const op of ops) {
      if (op.type === 'add') additions += 1;
      else if (op.type === 'del') deletions += 1;
    }
  }
  return { diff: lines.join('\n'), additions, deletions, status };
}

/**
 * Reconstruct a precise unified diff from a recorded edit tool event rather than
 * treating the whole current file as newly added. Supports apply_patch/patch,
 * multi_edit, edit/str_replace_editor, and write/create_file.
 */
export function buildUnifiedDiffFromEditEvent(
  relPath: string,
  event: TimelineEvent,
  cwd?: string,
): EditEventDiff | undefined {
  if (!relPath) return undefined;

  const toolName = (event.toolName ?? '').trim().toLowerCase();
  const { args, output } = parseToolDetail(event.detail);

  const isPatchTool = toolName === 'apply_patch' || toolName === 'patch';
  const directPatch = pickString(args, ['patch', 'input', 'diff']);
  let patchText: string | undefined;
  if (isPatchTool) {
    patchText = directPatch ?? (output && looksLikePatch(output) ? output : undefined);
    if (
      patchText === undefined &&
      event.detail &&
      !event.detail.startsWith('$ args:') &&
      looksLikePatch(event.detail)
    ) {
      patchText = event.detail;
    }
  } else if (!toolName && directPatch && looksLikePatch(directPatch)) {
    patchText = directPatch;
  }
  if (patchText !== undefined) {
    const section = extractPatchSectionForFile(patchText, cwd, relPath);
    if (section === undefined) return undefined;
    const normalized = normalizePatchDiff(relPath, section);
    if (normalized) return normalized;
  }

  const editsRaw = args.edits ?? args.chunks ?? args.ReplacementChunks;
  if (Array.isArray(editsRaw) && editsRaw.length > 0) {
    const hunks: LineDiffOp[][] = [];
    for (const item of editsRaw) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const oldPart = pickString(record, ['old_string', 'oldText', 'old_str', 'TargetContent']);
      const newPart = pickString(record, ['new_string', 'newText', 'new_str', 'ReplacementContent']);
      if (oldPart === undefined && newPart === undefined) continue;
      hunks.push(computeLineDiff(oldPart ?? '', newPart ?? ''));
    }
    if (hunks.length > 0) {
      const built = buildDiffFromOps(relPath, hunks, 'modified');
      if (built.additions > 0 || built.deletions > 0) return built;
    }
  }

  const oldPart = pickString(args, ['old_string', 'oldText', 'old_str', 'TargetContent']);
  const newPart = pickString(args, ['new_string', 'newText', 'new_str', 'ReplacementContent']);
  if (oldPart !== undefined || newPart !== undefined) {
    const ops = computeLineDiff(oldPart ?? '', newPart ?? '');
    if (ops.some((op) => op.type !== 'context')) {
      return buildDiffFromOps(relPath, [ops], 'modified');
    }
    return undefined;
  }

  const content = pickString(args, ['content', 'text', 'file_text', 'CodeContent']);
  if (
    content !== undefined &&
    (toolName === 'write' || toolName === 'create_file' || toolName === 'str_replace_editor' || !toolName)
  ) {
    const built = buildAddedFileUnifiedDiff(relPath, content);
    return { diff: built.diff, additions: built.additions, deletions: 0, status: 'added' };
  }

  return undefined;
}

/**
 * Compare a timeline event's file path to the requested workspace-relative path,
 * accepting absolute paths and basename-only matches recorded by older tools.
 */
export function eventMatchesRelPath(cwd: string, eventPath: string, relPath: string): boolean {
  if (!eventPath || !relPath) return false;
  const eventRel = normalizeRelPath(cwd, eventPath).replace(/^\.\//, '').toLowerCase();
  const targetRel = relPath.replace(/^\.\//, '').replaceAll('\\', '/').toLowerCase();
  if (!eventRel || !targetRel) return false;
  if (eventRel === targetRel) return true;
  const eventBase = eventRel.split('/').pop() ?? '';
  const targetBase = targetRel.split('/').pop() ?? '';
  return Boolean(eventBase && targetBase && eventBase === targetBase);
}

export function eventMatchesFile(
  cwd: string,
  event: Pick<TimelineEvent, 'filePath' | 'changedFiles'>,
  relPath: string,
): boolean {
  if (event.filePath && eventMatchesRelPath(cwd, event.filePath, relPath)) return true;
  return (event.changedFiles ?? []).some(
    (file) => Boolean(file?.path) && eventMatchesRelPath(cwd, file.path, relPath),
  );
}

function stripLeadingDiffHeaders(diff: string): string {
  const lines = diff.split(/\r?\n/);
  let start = 0;
  while (start < lines.length) {
    const line = lines[start]!;
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('new file mode ') ||
      line.startsWith('deleted file mode ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      start += 1;
      continue;
    }
    break;
  }
  return lines.slice(start).join('\n').trim();
}

function combineEditEventDiffs(parts: EditEventDiff[]): EditEventDiff {
  if (parts.length === 1) return parts[0]!;
  let additions = 0;
  let deletions = 0;
  const chunks: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    additions += part.additions;
    deletions += part.deletions;
    const body = i === 0 ? part.diff : stripLeadingDiffHeaders(part.diff);
    if (body) chunks.push(body);
  }
  return { diff: chunks.join('\n'), additions, deletions, status: 'modified' };
}

function finalizeFileDiff(
  relPath: string,
  absolutePath: string,
  status: ChangedFileSummary['status'],
  additions: number,
  deletions: number,
  diffText: string,
): FileDiffResult {
  const truncated = Buffer.byteLength(diffText, 'utf8') > MAX_DIFF_BYTES;
  const finalDiff = truncated
    ? `${diffText.slice(0, MAX_DIFF_BYTES)}\n... [diff truncated]`
    : diffText;

  return {
    filePath: relPath,
    absolutePath,
    status,
    additions,
    deletions,
    diff: finalDiff,
    truncated,
  };
}

/**
 * Retrieve unified red/green diff for a single file in the task workspace.
 *
 * Priority:
 *  1. The exact recorded edit event (accurate even in non-git folders, retroactively).
 *  2. `git diff HEAD -- <path>` when inside a git work tree.
 *  3. Combined recorded `edited` fallback events for this path.
 *  4. Whole-file added diff only for genuinely untracked git files (or creation-tool events).
 */
export async function getFileDiff(
  cwd: string,
  filePath: string,
  options: FileDiffOptions = {},
): Promise<FileDiffResult> {
  const relPath = normalizeRelPath(cwd, filePath);
  const absolutePath = path.resolve(cwd, relPath);
  const exists = fs.existsSync(absolutePath);

  if (options.event) {
    const fromEvent = buildUnifiedDiffFromEditEvent(relPath, options.event, cwd);
    if (fromEvent) {
      return finalizeFileDiff(
        relPath,
        absolutePath,
        fromEvent.status,
        fromEvent.additions,
        fromEvent.deletions,
        fromEvent.diff,
      );
    }
  }

  const probe = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  const isGitRepo = probe.ok && probe.stdout.trim() === 'true';

  if (isGitRepo) {
    const tracked = await runGit(cwd, ['diff', '--no-color', 'HEAD', '--', relPath]);
    if (tracked.ok && tracked.stdout.trim().length > 0) {
      const counts = countDiffChanges(tracked.stdout);
      return finalizeFileDiff(
        relPath,
        absolutePath,
        exists ? 'modified' : 'deleted',
        counts.additions,
        counts.deletions,
        tracked.stdout,
      );
    }
  }

  const fallbackDiffs = (options.fallbackEvents ?? [])
    .filter((event) => event.kind === 'edited' && eventMatchesFile(cwd, event, relPath))
    .map((event) => buildUnifiedDiffFromEditEvent(relPath, event, cwd))
    .filter((built): built is EditEventDiff => Boolean(built));
  if (fallbackDiffs.length > 0) {
    const combined = combineEditEventDiffs(fallbackDiffs);
    return finalizeFileDiff(
      relPath,
      absolutePath,
      combined.status,
      combined.additions,
      combined.deletions,
      combined.diff,
    );
  }

  if (exists) {
    let untrackedInGit = false;
    if (isGitRepo) {
      const listed = await runGit(cwd, ['ls-files', '--others', '--exclude-standard', '--', relPath]);
      if (listed.ok) {
        const target = relPath.replace(/^\.\//, '').replaceAll('\\', '/').toLowerCase();
        untrackedInGit = listed.stdout
          .split(/\r?\n/)
          .map((line) => line.trim().replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase())
          .some((line) => Boolean(line) && (line === target || line.endsWith(`/${target}`)));
      }
    }

    const creationTool = options.event?.toolName === 'write' || options.event?.toolName === 'create_file';
    if (untrackedInGit || (!isGitRepo && creationTool)) {
      try {
        const content = fs.readFileSync(absolutePath, 'utf8');
        const built = buildAddedFileUnifiedDiff(relPath, content);
        return finalizeFileDiff(relPath, absolutePath, 'added', built.additions, 0, built.diff);
      } catch {
        // Unreadable file: fall through to the empty diff below.
      }
    }
  }

  return finalizeFileDiff(relPath, absolutePath, exists ? 'modified' : 'deleted', 0, 0, '');
}
