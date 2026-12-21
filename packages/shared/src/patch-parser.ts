import type { ChangedFileSummary } from './schema.js';

type ChangedFileStatus = ChangedFileSummary['status'];

function normalizeFilePath(raw: string): string {
  let p = String(raw ?? '').trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) {
    p = p.slice(1, -1).trim();
  }
  p = p.replaceAll('\\', '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

function normalizeUnifiedPath(raw: string): string {
  let p = String(raw ?? '').trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) {
    p = p.slice(1, -1).trim();
  }
  p = p.replaceAll('\\', '/');
  if (p.startsWith('a/') || p.startsWith('b/')) p = p.slice(2);
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

function filePathKey(p: string): string {
  return normalizeFilePath(p).toLowerCase();
}

function ensureEntry(
  byKey: Map<string, ChangedFileSummary>,
  normalizedPath: string,
  status: ChangedFileStatus,
): ChangedFileSummary {
  const key = normalizedPath.toLowerCase();
  let entry = byKey.get(key);
  if (!entry) {
    entry = { path: normalizedPath, status, additions: 0, deletions: 0 };
    byKey.set(key, entry);
  }
  return entry;
}

function renameEntry(
  byKey: Map<string, ChangedFileSummary>,
  entry: ChangedFileSummary,
  newNormalizedPath: string,
  status: ChangedFileStatus,
): ChangedFileSummary {
  const oldKey = normalizeFilePath(entry.path).toLowerCase();
  const newKey = newNormalizedPath.toLowerCase();
  const existing = byKey.get(newKey);
  if (existing && existing !== entry) {
    existing.additions += entry.additions;
    existing.deletions += entry.deletions;
    existing.status = status;
    if (byKey.get(oldKey) === entry) byKey.delete(oldKey);
    return existing;
  }
  if (byKey.get(oldKey) === entry) byKey.delete(oldKey);
  entry.path = newNormalizedPath;
  entry.status = status;
  byKey.set(newKey, entry);
  return entry;
}

function extractHeaderPath(raw: string): string {
  // Unified diff headers may append a tab-separated timestamp.
  return raw.split('\t')[0]!.trim();
}

function looksLikeUnifiedHeaderPair(minusRaw: string, plusRaw: string): boolean {
  const minus = extractHeaderPath(minusRaw).replace(/^["']|["']$/g, '');
  const plus = extractHeaderPath(plusRaw).replace(/^["']|["']$/g, '');
  const minusLooks = minus === '/dev/null' || /^[ab]\//.test(minus);
  const plusLooks = plus === '/dev/null' || /^[ab]\//.test(plus);
  return minusLooks && plusLooks;
}

function parseDiffGitHeader(line: string): { oldPath?: string; newPath?: string } {
  const rest = line.replace(/^diff --git\s+/, '').trim();
  if (!rest) return {};
  if (rest.startsWith('a/')) {
    const idx = rest.indexOf(' b/');
    if (idx > 2) {
      return { oldPath: rest.slice(2, idx), newPath: rest.slice(idx + 3) };
    }
  }
  const parts = rest.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return { oldPath: parts[0], newPath: parts.slice(1).join(' ') };
  }
  return { oldPath: parts[0], newPath: parts[0] };
}

/**
 * Parse file paths, statuses, and per-file line counts from either a Codex/DSH
 * `apply_patch` payload (`*** Update File:` / `*** Add File:` / `*** Delete File:`)
 * or a standard unified diff (`diff --git`, `---`/`+++`).
 */
export function parseApplyPatchFiles(patchText: string): ChangedFileSummary[] {
  if (!patchText || typeof patchText !== 'string') return [];
  const lines = patchText.replace(/\r\n?/g, '\n').split('\n');
  const byKey = new Map<string, ChangedFileSummary>();

  let activeCodex: ChangedFileSummary | undefined;
  let unifiedActive = false;
  let unifiedEntry: ChangedFileSummary | undefined;
  let unifiedFromMinus = false;
  let diffGitEntry: ChangedFileSummary | undefined;
  let pendingMinus: string | undefined;
  let sawPlusHeader = false;

  const resetUnified = () => {
    unifiedActive = false;
    unifiedEntry = undefined;
    unifiedFromMinus = false;
    diffGitEntry = undefined;
    pendingMinus = undefined;
    sawPlusHeader = false;
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx]!;
    const codexHeader = /^\*\*\* (Update|Add|Delete) File:\s*(.+?)\s*$/.exec(line);
    if (codexHeader) {
      resetUnified();
      const kind = codexHeader[1]!;
      const rawPath = codexHeader[2]!.trim();
      if (!rawPath) {
        activeCodex = undefined;
        continue;
      }
      const normalized = normalizeFilePath(rawPath);
      const status: ChangedFileStatus =
        kind === 'Add' ? 'added' : kind === 'Delete' ? 'deleted' : 'modified';
      const existing = byKey.get(normalized.toLowerCase());
      activeCodex = ensureEntry(byKey, normalized, status);
      if (existing && existing.status === 'modified' && status !== 'modified') {
        existing.status = status;
      }
      continue;
    }

    const moveMatch = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line);
    if (moveMatch) {
      const rawPath = moveMatch[1]!.trim();
      if (activeCodex && rawPath) {
        activeCodex = renameEntry(byKey, activeCodex, normalizeFilePath(rawPath), 'renamed');
      }
      continue;
    }

    if (/^\*\*\* (Begin Patch|End Patch|End of File)\s*$/i.test(line)) {
      if (/^\*\*\* End Patch\s*$/i.test(line)) {
        activeCodex = undefined;
        resetUnified();
      }
      continue;
    }
    if (/^\*\*\* /.test(line)) continue;

    if (/^diff --git\s/.test(line)) {
      activeCodex = undefined;
      resetUnified();
      unifiedActive = true;
      const parsed = parseDiffGitHeader(line);
      const newPath = parsed.newPath || parsed.oldPath;
      if (newPath) {
        const normNew = normalizeUnifiedPath(newPath);
        if (normNew) {
          diffGitEntry = ensureEntry(byKey, normNew, 'modified');
          unifiedEntry = diffGitEntry;
        }
      }
      continue;
    }

    if (/^--- /.test(line)) {
      if (activeCodex) {
        const nextLine = lines[lineIdx + 1];
        const isUnifiedHeader =
          nextLine !== undefined &&
          /^\+\+\+ /.test(nextLine) &&
          looksLikeUnifiedHeaderPair(line.slice(4), nextLine.slice(4));
        if (!isUnifiedHeader) continue;
      }
      activeCodex = undefined;
      if (!unifiedActive || sawPlusHeader) {
        resetUnified();
        unifiedActive = true;
      }
      const rawPath = extractHeaderPath(line.slice(4));
      pendingMinus = rawPath;
      sawPlusHeader = false;
      if (rawPath === '/dev/null') {
        if (unifiedEntry) unifiedEntry.status = 'added';
      } else if (diffGitEntry) {
        unifiedEntry = diffGitEntry;
        unifiedFromMinus = false;
      } else {
        const norm = normalizeUnifiedPath(rawPath);
        if (norm) {
          unifiedEntry = ensureEntry(byKey, norm, 'modified');
          unifiedFromMinus = true;
        }
      }
      continue;
    }

    if (/^\+\+\+ /.test(line)) {
      if (activeCodex) continue;
      activeCodex = undefined;
      if (!unifiedActive) {
        resetUnified();
        unifiedActive = true;
      }
      const rawPath = extractHeaderPath(line.slice(4));
      sawPlusHeader = true;
      if (rawPath === '/dev/null') {
        let entry = unifiedEntry ?? diffGitEntry;
        if (!entry && pendingMinus && pendingMinus !== '/dev/null') {
          const normMinus = normalizeUnifiedPath(pendingMinus);
          if (normMinus) entry = ensureEntry(byKey, normMinus, 'deleted');
        }
        if (entry) {
          entry.status = 'deleted';
          unifiedEntry = entry;
        }
        unifiedFromMinus = false;
      } else {
        const plusNorm = normalizeUnifiedPath(rawPath);
        if (!plusNorm) continue;
        const plusKey = plusNorm.toLowerCase();
        let entry: ChangedFileSummary | undefined;
        if (diffGitEntry) {
          const dgKey = normalizeFilePath(diffGitEntry.path).toLowerCase();
          if (dgKey === plusKey) {
            entry = diffGitEntry;
          } else if (diffGitEntry.additions === 0 && diffGitEntry.deletions === 0) {
            entry = renameEntry(byKey, diffGitEntry, plusNorm, 'modified');
            diffGitEntry = entry;
          } else {
            entry = ensureEntry(byKey, plusNorm, 'modified');
          }
        } else if (unifiedEntry && unifiedFromMinus) {
          const curKey = normalizeFilePath(unifiedEntry.path).toLowerCase();
          if (curKey === plusKey) {
            entry = unifiedEntry;
          } else if (unifiedEntry.additions === 0 && unifiedEntry.deletions === 0) {
            entry = renameEntry(byKey, unifiedEntry, plusNorm, 'modified');
          } else {
            entry = ensureEntry(byKey, plusNorm, 'modified');
          }
        } else if (
          unifiedEntry &&
          normalizeFilePath(unifiedEntry.path).toLowerCase() === plusKey
        ) {
          entry = unifiedEntry;
        } else {
          entry = ensureEntry(byKey, plusNorm, 'modified');
        }
        if (pendingMinus === '/dev/null') entry.status = 'added';
        unifiedEntry = entry;
        unifiedFromMinus = false;
      }
      continue;
    }

    if (line.startsWith('@@')) continue;
    if (
      /^(?:index |new file mode|deleted file mode|old mode|new mode|similarity index|rename from|rename to|Binary files )/.test(
        line,
      )
    ) {
      continue;
    }

    if (activeCodex) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) activeCodex.additions += 1;
      else if (line.startsWith('-')) activeCodex.deletions += 1;
      continue;
    }

    if (unifiedActive && unifiedEntry) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) unifiedEntry.additions += 1;
      else if (line.startsWith('-')) unifiedEntry.deletions += 1;
    }
  }

  return [...byKey.values()];
}

const OUTPUT_STATUS_MAP: Record<string, ChangedFileStatus> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
};

/**
 * Parse DSH `apply_patch` tool output lists such as:
 *   Success. Updated the following files:
 *   M src/app.ts
 *   A src/new.ts
 */
export function parseApplyPatchOutputFiles(outputText: string): ChangedFileSummary[] {
  if (!outputText || typeof outputText !== 'string') return [];
  const byKey = new Map<string, ChangedFileSummary>();
  for (const rawLine of outputText.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([MADR])\s+(.+)$/.exec(line);
    if (!match) continue;
    const status = OUTPUT_STATUS_MAP[match[1]!];
    if (!status) continue;
    const rawPath = match[2]!.trim();
    if (!rawPath) continue;
    if (rawPath.startsWith('$') || rawPath.startsWith('#')) continue;
    if (/^[-=_*.\s]+$/.test(rawPath)) continue;
    if (!/[A-Za-z0-9._-]/.test(rawPath)) continue;
    const key = filePathKey(rawPath);
    if (!key || byKey.has(key)) continue;
    byKey.set(key, { path: rawPath, status, additions: 0, deletions: 0 });
  }
  return [...byKey.values()];
}

function looksLikePatchText(text: string): boolean {
  return /(^|\n)(?:@@ |diff --git |--- |\+\+\+ |\*\*\* (?:Begin Patch|Update File:|Add File:|Delete File:))/.test(
    text,
  );
}

function parseDetailSections(detail: string): { argsText?: string; output: string } {
  const argsMarker = '$ args:\n';
  const outputMarker = '\n\n$ output:\n';
  const altOutputMarker = '\n$ output:\n';
  const argsIdx = detail.indexOf(argsMarker);
  const outputIdx = detail.indexOf(outputMarker);
  const altOutputIdx = outputIdx >= 0 ? -1 : detail.indexOf(altOutputMarker);

  let output = '';
  if (outputIdx >= 0) {
    output = detail.slice(outputIdx + outputMarker.length);
  } else if (detail.startsWith('$ output:\n')) {
    output = detail.slice('$ output:\n'.length);
  } else if (altOutputIdx >= 0) {
    output = detail.slice(altOutputIdx + altOutputMarker.length);
  }

  let argsText: string | undefined;
  if (argsIdx >= 0) {
    const start = argsIdx + argsMarker.length;
    let end = detail.length;
    if (outputIdx > argsIdx) end = outputIdx;
    else if (altOutputIdx > argsIdx) end = altOutputIdx;
    argsText = detail.slice(start, end);
  }

  return { argsText, output };
}

/**
 * Recover edited file summaries from a stored timeline event `detail`
 * (`$ args:\n<JSON>` / `$ output:\n<text>`), tolerating truncated args.
 */
export function extractPatchFilesFromEventDetail(detail: string | undefined): ChangedFileSummary[] {
  if (!detail || typeof detail !== 'string') return [];
  const { argsText, output } = parseDetailSections(detail);

  const extractPatchFromArgsRecord = (rec: Record<string, unknown>): string | undefined => {
    for (const key of ['patch', 'input', 'diff']) {
      const value = rec[key];
      if (typeof value === 'string' && value.trim().length > 0) return value;
    }
    return undefined;
  };

  let argsPatch: string | undefined;
  if (argsText !== undefined) {
    try {
      const parsed = JSON.parse(argsText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        argsPatch = extractPatchFromArgsRecord(parsed as Record<string, unknown>);
      }
    } catch {
      // Args may be truncated by the event detail cap; fall back to output below.
    }
  } else if (!detail.startsWith('$ args:') && !detail.startsWith('$ output:')) {
    if (looksLikePatchText(detail)) {
      argsPatch = detail;
    } else {
      try {
        const parsed = JSON.parse(detail.trim()) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          argsPatch = extractPatchFromArgsRecord(parsed as Record<string, unknown>);
        }
      } catch {
        // ignore non-JSON detail
      }
    }
  }

  if (argsPatch !== undefined) {
    const parsedFiles = parseApplyPatchFiles(argsPatch);
    if (parsedFiles.length > 0) return parsedFiles;
  }
  if (output) {
    return parseApplyPatchOutputFiles(output);
  }
  return [];
}

interface PatchSection {
  kind: 'codex' | 'unified';
  paths: string[];
  lines: string[];
  sawPlusHeader: boolean;
}

function normalizeComparePath(raw: string, cwd?: string): string {
  let p = String(raw ?? '').trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) {
    p = p.slice(1, -1).trim();
  }
  p = p.replaceAll('\\', '/');
  if (cwd) {
    const c = cwd.trim().replaceAll('\\', '/').replace(/\/+$/, '');
    if (c && p.toLowerCase().startsWith(`${c.toLowerCase()}/`)) {
      p = p.slice(c.length + 1);
    }
  }
  while (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/\/{2,}/g, '/');
  return p.toLowerCase();
}

function sectionMatchesPath(section: PatchSection, targetNorm: string, cwd?: string): boolean {
  for (const rawPath of section.paths) {
    const norm = normalizeComparePath(rawPath, cwd);
    if (norm && norm === targetNorm) return true;
  }
  return false;
}

function sectionBasenames(section: PatchSection, cwd?: string): string[] {
  return section.paths
    .map((rawPath) => normalizeComparePath(rawPath, cwd))
    .filter(Boolean)
    .map((norm) => norm.split('/').pop() ?? '');
}

/**
 * Extract the portion of a multi-file patch that touches `targetRelPath`.
 * Single-file (or header-less) patches are returned verbatim.
 */
export function extractPatchSectionForFile(
  patchText: string,
  cwd: string | undefined,
  targetRelPath: string,
): string | undefined {
  if (!patchText || typeof patchText !== 'string') return undefined;
  const lines = patchText.replace(/\r\n?/g, '\n').split('\n');
  const sections: PatchSection[] = [];
  let current: PatchSection | undefined;

  const startSection = (kind: PatchSection['kind'], paths: string[]): PatchSection => {
    const section: PatchSection = { kind, paths, lines: [], sawPlusHeader: false };
    sections.push(section);
    current = section;
    return section;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;

    const codexHeader = /^\*\*\* (Update|Add|Delete) File:\s*(.+?)\s*$/.exec(line);
    if (codexHeader) {
      const rawPath = codexHeader[2]!.trim();
      const section = startSection('codex', rawPath ? [normalizeFilePath(rawPath)] : []);
      section.lines.push(line);
      continue;
    }

    if (/^\*\*\* (Begin Patch|End Patch)\s*$/i.test(line)) {
      current = undefined;
      continue;
    }

    if (/^\*\*\* End of File\s*$/i.test(line)) {
      if (current && current.kind === 'codex') current.lines.push(line);
      continue;
    }

    if (current && current.kind === 'codex' && /^\*\*\* Move to:/.test(line)) {
      const moveMatch = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line);
      if (moveMatch?.[1]?.trim()) {
        current.paths.push(normalizeFilePath(moveMatch[1]!.trim()));
      }
      current.lines.push(line);
      continue;
    }

    if (/^diff --git\s/.test(line)) {
      const parsed = parseDiffGitHeader(line);
      const paths: string[] = [];
      for (const raw of [parsed.oldPath, parsed.newPath]) {
        if (!raw) continue;
        const norm = normalizeUnifiedPath(raw);
        if (norm && !paths.some((p) => p.toLowerCase() === norm.toLowerCase())) paths.push(norm);
      }
      const section = startSection('unified', paths);
      section.lines.push(line);
      continue;
    }

    if (/^--- /.test(line)) {
      if (current && current.kind === 'codex') {
        const nextLine = lines[i + 1];
        const isUnifiedHeader =
          nextLine !== undefined &&
          /^\+\+\+ /.test(nextLine) &&
          looksLikeUnifiedHeaderPair(line.slice(4), nextLine.slice(4));
        if (!isUnifiedHeader) {
          current.lines.push(line);
          continue;
        }
      }
      const nextLine = lines[i + 1];
      const isHeaderPair = nextLine !== undefined && /^\+\+\+ /.test(nextLine);
      if (isHeaderPair) {
        if (!current || current.kind !== 'unified' || current.sawPlusHeader) {
          const minusRaw = extractHeaderPath(line.slice(4));
          const plusRaw = extractHeaderPath(nextLine.slice(4));
          const paths: string[] = [];
          if (minusRaw && minusRaw !== '/dev/null') {
            const norm = normalizeUnifiedPath(minusRaw);
            if (norm) paths.push(norm);
          }
          if (plusRaw && plusRaw !== '/dev/null') {
            const norm = normalizeUnifiedPath(plusRaw);
            if (norm && !paths.some((p) => p.toLowerCase() === norm.toLowerCase())) paths.push(norm);
          }
          startSection('unified', paths);
        }
        current!.lines.push(line);
        continue;
      }
    }

    if (/^\+\+\+ /.test(line)) {
      if (current && current.kind === 'unified') {
        current.sawPlusHeader = true;
        const plusRaw = extractHeaderPath(line.slice(4));
        if (plusRaw && plusRaw !== '/dev/null') {
          const norm = normalizeUnifiedPath(plusRaw);
          if (norm && !current.paths.some((p) => p.toLowerCase() === norm.toLowerCase())) {
            current.paths.push(norm);
          }
        }
      }
      if (current) current.lines.push(line);
      continue;
    }

    if (current) current.lines.push(line);
  }

  if (sections.length <= 1) return patchText;
  const targetNorm = normalizeComparePath(targetRelPath, cwd);
  if (!targetNorm) return undefined;

  let matched = sections.filter((section) => sectionMatchesPath(section, targetNorm, cwd));
  if (matched.length === 0) {
    const targetBase = targetNorm.split('/').pop() ?? '';
    if (targetBase) {
      const candidates = sections.filter((section) =>
        sectionBasenames(section, cwd).includes(targetBase),
      );
      if (candidates.length === 1) matched = candidates;
    }
  }
  if (matched.length === 0) return undefined;

  return matched
    .map((section) => section.lines.join('\n').replace(/\n+$/, ''))
    .join('\n');
}

export function formatEditedEventTitle(
  files: readonly ChangedFileSummary[],
  fallbackToolName: string,
  additions?: number,
  deletions?: number,
): string {
  const delta =
    additions !== undefined || deletions !== undefined
      ? ` (+${additions ?? 0} -${deletions ?? 0})`
      : '';
  if (files.length === 1) return `Edited ${files[0]!.path}${delta}`;
  if (files.length > 1) return `Edited ${files[0]!.path} + ${files.length - 1} more${delta}`;
  return `Edited via ${fallbackToolName}${delta}`;
}
