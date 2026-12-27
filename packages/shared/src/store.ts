import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensureCollabDirs, findDshSessionDirs, getCollabPaths } from './paths.js';
import { extractPatchFilesFromEventDetail, formatEditedEventTitle } from './patch-parser.js';
import {
  DEFAULT_CONFIG,
  STANDARD_REASONING_EFFORTS,
  type CollabConfig,
  type ReasoningEffort,
  type RunIndexEntry,
  type RunIndexFile,
  type RunStatus,
  type SessionModelPolicy,
  type TimelineEvent,
  type TimelineEventKind,
} from './schema.js';

const writeQueues = new Map<string, Promise<unknown>>();
const META_SUFFIX = '.meta.json';

function enqueueWrite<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = writeQueues.get(key ?? 'default') ?? Promise.resolve();
  const next = prev.then(
    () => fn(),
    () => fn(),
  );
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  writeQueues.set(key ?? 'default', settled);
  return next;
}

/**
 * Synchronously write UTF-8 text atomically via temp file + rename.
 */
export function writeFileAtomicSync(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  fs.writeFileSync(tmpPath, content, 'utf8');

  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
        break;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
  try {
    fs.rmSync(tmpPath, { force: true });
  } catch {
    // ignore cleanup failure
  }
  throw lastError;
}

/**
 * Atomically write UTF-8 text to `filePath` via temp file + rename.
 * Includes brief retries for Windows EPERM/EBUSY file locks.
 */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  fs.writeFileSync(tmpPath, content, 'utf8');

  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
        break;
      }
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
  try {
    fs.rmSync(tmpPath, { force: true });
  } catch {
    // ignore cleanup failure
  }
  throw lastError;
}

function sanitizePolicy(raw: unknown, configPath: string): SessionModelPolicy | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Partial<SessionModelPolicy>;
  if (!Array.isArray(obj.models) || obj.models.length === 0) return undefined;
  const entries = obj.models
    .filter(
      (m): m is { modelKey: string; provider: string; model: string; reasoningEffort?: ReasoningEffort } =>
        Boolean(
          m &&
            typeof m === 'object' &&
            typeof m.modelKey === 'string' &&
            typeof m.provider === 'string' &&
            typeof m.model === 'string' &&
            m.provider.trim() &&
            m.model.trim(),
        ),
    )
    .map((m) => {
      const effort =
        typeof m.reasoningEffort === 'string' &&
        (STANDARD_REASONING_EFFORTS as readonly string[]).includes(m.reasoningEffort.trim())
          ? (m.reasoningEffort.trim() as ReasoningEffort)
          : undefined;
      return {
        modelKey: m.modelKey.trim(),
        provider: m.provider.trim(),
        model: m.model.trim(),
        ...(effort ? { reasoningEffort: effort } : {}),
      };
    });
  if (entries.length === 0) return undefined;
  const rawDefault = typeof obj.defaultModelKey === 'string' ? obj.defaultModelKey.trim() : '';
  const defaultModelKey = entries.some((e) => e.modelKey === rawDefault) ? rawDefault : entries[0]!.modelKey;
  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : fs.statSync(configPath).mtime.toISOString(),
    defaultModelKey,
    models: entries,
  };
}

export function loadConfig(homeOverride?: string): CollabConfig {
  const paths = ensureCollabDirs(homeOverride);
  if (!fs.existsSync(paths.configPath)) {
    fs.writeFileSync(paths.configPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8');
    return structuredClone(DEFAULT_CONFIG);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.configPath, 'utf8')) as Partial<CollabConfig>;
    const rawProvider = typeof parsed.defaultProvider === 'string' ? parsed.defaultProvider.trim() : '';
    const defaultProvider = rawProvider || DEFAULT_CONFIG.defaultProvider;
    const rawModel = typeof parsed.defaultModel === 'string' ? parsed.defaultModel.trim() : '';
    const defaultModel = rawModel || DEFAULT_CONFIG.defaultModel;
    const rawEffort = typeof parsed.defaultReasoningEffort === 'string' ? parsed.defaultReasoningEffort.trim() : '';
    const defaultReasoningEffort: ReasoningEffort = (STANDARD_REASONING_EFFORTS as readonly string[]).includes(
      rawEffort,
    )
      ? (rawEffort as ReasoningEffort)
      : DEFAULT_CONFIG.defaultReasoningEffort;
    const defaultModelPolicy = sanitizePolicy(parsed.defaultModelPolicy, paths.configPath);
    const customProviders =
      parsed.customProviders && typeof parsed.customProviders === 'object' && !Array.isArray(parsed.customProviders)
        ? parsed.customProviders
        : undefined;

    return {
      version: 1,
      defaultProvider,
      defaultModel,
      defaultReasoningEffort,
      ...(defaultModelPolicy ? { defaultModelPolicy } : {}),
      ...(customProviders ? { customProviders } : {}),
      reuseHomeCredentials: parsed.reuseHomeCredentials ?? DEFAULT_CONFIG.reuseHomeCredentials,
      maxWaitMs: typeof parsed.maxWaitMs === 'number' && parsed.maxWaitMs > 0
        ? parsed.maxWaitMs
        : DEFAULT_CONFIG.maxWaitMs,
      policy: {
        autoApproveTools: parsed.policy?.autoApproveTools ?? [...DEFAULT_CONFIG.policy.autoApproveTools],
        autoApproveCommandPatterns: parsed.policy?.autoApproveCommandPatterns ?? [...DEFAULT_CONFIG.policy.autoApproveCommandPatterns],
        autoDenyCommandPatterns: parsed.policy?.autoDenyCommandPatterns ?? [...DEFAULT_CONFIG.policy.autoDenyCommandPatterns],
        escalateOutsideCwd: parsed.policy?.escalateOutsideCwd ?? DEFAULT_CONFIG.policy.escalateOutsideCwd,
      },
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export async function saveConfig(config: CollabConfig, homeOverride?: string): Promise<void> {
  const paths = ensureCollabDirs(homeOverride);
  await writeFileAtomic(paths.configPath, JSON.stringify(config, null, 2) + '\n');
}

/**
 * Persist updated default provider/model/thinking effort and/or global `defaultModelPolicy` to `config.json`.
 */
export async function updateModelDefaults(
  updates: {
    defaultProvider?: string;
    defaultModel?: string;
    defaultReasoningEffort?: ReasoningEffort;
    defaultModelPolicy?: SessionModelPolicy;
  },
  homeOverride?: string,
): Promise<CollabConfig> {
  const current = loadConfig(homeOverride);
  if (updates.defaultProvider !== undefined) {
    const prov = updates.defaultProvider.trim();
    if (!prov) throw new Error('defaultProvider must be non-empty.');
    current.defaultProvider = prov;
  }
  if (updates.defaultModel !== undefined) {
    const mod = updates.defaultModel.trim();
    if (!mod) throw new Error('defaultModel must be non-empty.');
    current.defaultModel = mod;
  }
  if (updates.defaultReasoningEffort !== undefined) {
    if (!(STANDARD_REASONING_EFFORTS as readonly string[]).includes(updates.defaultReasoningEffort)) {
      throw new Error(
        `Unsupported reasoningEffort "${String(updates.defaultReasoningEffort)}". Supported efforts: ${STANDARD_REASONING_EFFORTS.join(', ')}.`,
      );
    }
    current.defaultReasoningEffort = updates.defaultReasoningEffort;
  }
  if (updates.defaultModelPolicy !== undefined) {
    current.defaultModelPolicy = structuredClone(updates.defaultModelPolicy);
    const defEntry =
      current.defaultModelPolicy.models.find((m) => m.modelKey === current.defaultModelPolicy!.defaultModelKey) ??
      current.defaultModelPolicy.models[0];
    if (defEntry) {
      current.defaultProvider = defEntry.provider;
      current.defaultModel = defEntry.model;
      if (defEntry.reasoningEffort) {
        current.defaultReasoningEffort = defEntry.reasoningEffort;
      }
    }
  }
  await saveConfig(current, homeOverride);
  return current;
}

function readLegacyIndex(indexPath: string): RunIndexEntry[] {
  if (!fs.existsSync(indexPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as Partial<RunIndexFile>;
    return Array.isArray(raw.runs) ? raw.runs : [];
  } catch {
    return [];
  }
}

/**
 * Aggregate per-task `<taskId>.meta.json` files + legacy `runs/index.json` without losing prior runs.
 */
export function readRunIndex(homeOverride?: string): RunIndexFile {
  const paths = getCollabPaths(homeOverride);
  const byId = new Map<string, RunIndexEntry>();
  let latestMs = 0;

  if (fs.existsSync(paths.runsDir)) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(paths.runsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(META_SUFFIX)) continue;
      const full = path.join(paths.runsDir, ent.name);
      try {
        const entry = JSON.parse(fs.readFileSync(full, 'utf8')) as RunIndexEntry;
        if (entry && typeof entry.taskId === 'string' && entry.taskId) {
          byId.set(entry.taskId, entry);
          const ts = Date.parse(entry.updatedAt || entry.createdAt) || 0;
          if (ts > latestMs) latestMs = ts;
        }
      } catch {
        // Skip corrupt partial meta file
      }
    }
  }

  for (const legacy of readLegacyIndex(paths.runsIndexPath)) {
    if (legacy && typeof legacy.taskId === 'string' && legacy.taskId && !byId.has(legacy.taskId)) {
      byId.set(legacy.taskId, legacy);
      const ts = Date.parse(legacy.updatedAt || legacy.createdAt) || 0;
      if (ts > latestMs) latestMs = ts;
    }
  }

  const runs = [...byId.values()].sort(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
  );

  return {
    version: 1,
    updatedAt: latestMs > 0 ? new Date(latestMs).toISOString() : new Date(0).toISOString(),
    runs,
  };
}

/**
 * Persist a single run's metadata atomically to its own `runs/<taskId>.meta.json` file
 * so concurrent MCP processes never clobber one another.
 */
export async function upsertRunEntry(entry: RunIndexEntry, homeOverride?: string): Promise<RunIndexEntry> {
  const paths = ensureCollabDirs(homeOverride);
  const metaPath = paths.runMetaPath(entry.taskId);
  return enqueueWrite(`meta:${metaPath}`, async () => {
    await writeFileAtomic(metaPath, JSON.stringify(entry, null, 2) + '\n');
    return entry;
  });
}

export function getRunEntry(taskId: string, homeOverride?: string): RunIndexEntry | undefined {
  const paths = getCollabPaths(homeOverride);
  try {
    const metaPath = paths.runMetaPath(taskId);
    if (fs.existsSync(metaPath)) {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as RunIndexEntry;
    }
  } catch {
    // Fallback to legacy index below
  }
  return readLegacyIndex(paths.runsIndexPath).find((r) => r.taskId === taskId);
}

export interface ListRunsFilter {
  cwd?: string;
  status?: RunStatus;
  limit?: number;
}

export function getEffectiveWorkspace(run: { cwd?: string; worktree?: { repoRoot?: string } }): string {
  return (run.worktree?.repoRoot || run.cwd || '').trim();
}

export function listRunEntries(filter: ListRunsFilter = {}, homeOverride?: string): RunIndexEntry[] {
  const idx = readRunIndex(homeOverride);
  let items = idx.runs.slice();
  if (filter.cwd) {
    const targetCwd = path.resolve(filter.cwd).toLowerCase();
    items = items.filter((r) => {
      const eff = getEffectiveWorkspace(r);
      return (
        (eff && path.resolve(eff).toLowerCase() === targetCwd) ||
        (r.cwd && path.resolve(r.cwd).toLowerCase() === targetCwd)
      );
    });
  }
  if (filter.status) {
    items = items.filter((r) => r.status === filter.status);
  }
  items.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  if (typeof filter.limit === 'number' && filter.limit > 0) {
    items = items.slice(0, filter.limit);
  }
  return items;
}

export function getRunsDirSignature(homeOverride?: string): string {
  const paths = getCollabPaths(homeOverride);
  const parts: string[] = [];
  if (fs.existsSync(paths.runsDir)) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(paths.runsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!ent.name.endsWith(META_SUFFIX) && ent.name !== 'index.json') continue;
      try {
        const st = fs.statSync(path.join(paths.runsDir, ent.name));
        parts.push(`${ent.name}:${Math.trunc(st.mtimeMs)}:${st.size}`);
      } catch {
        // ignore vanished file
      }
    }
  }
  parts.sort();
  return parts.join('|') || 'empty';
}

export async function appendTimelineEvent(
  taskId: string,
  event: TimelineEvent,
  homeOverride?: string,
): Promise<void> {
  const paths = ensureCollabDirs(homeOverride);
  const filePath = paths.runEventsPath(taskId);
  await enqueueWrite(`events:${filePath}`, () => {
    fs.appendFileSync(filePath, JSON.stringify(event) + '\n', 'utf8');
  });
}

export async function appendTimelineEvents(
  taskId: string,
  events: readonly TimelineEvent[],
  homeOverride?: string,
): Promise<void> {
  if (events.length === 0) return;
  const paths = ensureCollabDirs(homeOverride);
  const filePath = paths.runEventsPath(taskId);
  const payload = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  await enqueueWrite(`events:${filePath}`, () => {
    fs.appendFileSync(filePath, payload, 'utf8');
  });
}

export interface ReadTimelineOptions {
  afterSeq?: number;
  includeDetail?: boolean;
  includeDetailKinds?: TimelineEventKind[];
}

export function readTimelineEvents(
  taskId: string,
  options: ReadTimelineOptions = {},
  homeOverride?: string,
): TimelineEvent[] {
  const paths = getCollabPaths(homeOverride);
  const filePath = paths.runEventsPath(taskId);
  if (!fs.existsSync(filePath)) return [];

  const afterSeq = options.afterSeq ?? -1;
  const includeDetail = options.includeDetail ?? false;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const out: TimelineEvent[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as TimelineEvent;
      if (parsed.seq <= afterSeq) continue;
      if (
        parsed.kind === 'edited' &&
        (!parsed.filePath || !parsed.changedFiles?.length) &&
        typeof parsed.detail === 'string' &&
        parsed.detail.length > 0
      ) {
        const recovered = extractPatchFilesFromEventDetail(parsed.detail);
        if (recovered.length > 0) {
          parsed.changedFiles = recovered;
          if (!parsed.filePath) parsed.filePath = recovered[0]!.path;
          if (parsed.additions === undefined && parsed.deletions === undefined) {
            const totalAdditions = recovered.reduce((sum, f) => sum + (f.additions ?? 0), 0);
            const totalDeletions = recovered.reduce((sum, f) => sum + (f.deletions ?? 0), 0);
            if (totalAdditions > 0 || totalDeletions > 0) {
              parsed.additions = totalAdditions;
              parsed.deletions = totalDeletions;
            }
          }
          if (/^Edited via (?:apply_)?patch\b/i.test(parsed.title || '')) {
            parsed.title = formatEditedEventTitle(
              recovered,
              parsed.toolName || 'apply_patch',
              parsed.additions,
              parsed.deletions,
            );
          }
        }
      }
      const keepDetail =
        includeDetail ||
        parsed.kind === 'assistant' ||
        parsed.kind === 'prompt' ||
        (options.includeDetailKinds?.includes(parsed.kind) ?? false);
      if (keepDetail) {
        out.push(parsed);
      } else {
        const { detail: _omitted, ...compact } = parsed;
        out.push(compact);
      }
    } catch {
      // Ignore partial line
    }
  }
  return out;
}

export function getTimelineEventDetail(
  taskId: string,
  eventId: string,
  homeOverride?: string,
): TimelineEvent | undefined {
  const events = readTimelineEvents(taskId, { includeDetail: true }, homeOverride);
  return events.find((e) => e.id === eventId);
}

function normFileKey(p: string): string {
  return p.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
}

/**
 * Fill missing additions/deletions on `edited` timeline events from `run.changedFiles`.
 */
export function backfillEditEventStats(
  events: readonly TimelineEvent[],
  run: Pick<RunIndexEntry, 'cwd' | 'changedFiles'> | null | undefined,
): TimelineEvent[] {
  if (events.length === 0) return [];
  const changed = run?.changedFiles;
  const normCwd = run?.cwd ? normFileKey(run.cwd).replace(/\/+$/, '') : '';
  const byRel = new Map<string, { additions: number; deletions: number }>();
  const byBase = new Map<string, { additions: number; deletions: number }>();

  for (const cf of changed ?? []) {
    const rel = normFileKey(cf.path);
    const stat = { additions: cf.additions ?? 0, deletions: cf.deletions ?? 0 };
    byRel.set(rel, stat);
    const segs = rel.split('/');
    const base = segs[segs.length - 1];
    if (base && !byBase.has(base)) {
      byBase.set(base, stat);
    }
  }

  return events.map((ev) => {
    if (ev.kind !== 'edited') return ev;

    let filePath = ev.filePath;
    if (!filePath && ev.changedFiles && ev.changedFiles.length > 0) {
      filePath = ev.changedFiles[0]!.path;
    }
    if (!filePath && !(ev.changedFiles && ev.changedFiles.length > 0)) {
      const titleMatch = (ev.title || '').match(
        /^Edited\s+(?!via\s+)(\S+?)(?:\s+\(\+\d+\s+-\d+\))?$/i,
      );
      if (titleMatch?.[1]) filePath = titleMatch[1];
    }

    let additions = ev.additions;
    let deletions = ev.deletions;
    if (
      filePath &&
      additions === undefined &&
      deletions === undefined &&
      byRel.size > 0
    ) {
      let normEv = normFileKey(filePath);
      if (normCwd && normEv.startsWith(`${normCwd}/`)) {
        normEv = normEv.slice(normCwd.length + 1);
      }
      const segs = normEv.split('/');
      const base = segs[segs.length - 1] ?? '';

      const match = byRel.get(normEv) ?? byBase.get(base);
      if (match) {
        additions = match.additions;
        deletions = match.deletions;
      }
    }

    if (
      filePath === ev.filePath &&
      additions === ev.additions &&
      deletions === ev.deletions
    ) {
      return ev;
    }
    return {
      ...ev,
      ...(filePath ? { filePath } : {}),
      ...(additions !== undefined ? { additions } : {}),
      ...(deletions !== undefined ? { deletions } : {}),
    };
  });
}

export interface DeleteRunsRequest {
  taskIds?: string[];
  mode?: 'completed' | 'all';
  forceRunning?: boolean;
}

export interface DeleteRunsResult {
  deletedTaskIds: string[];
  skippedRunningTaskIds: string[];
  deletedSessionDirs: string[];
}

const ACTIVE_RUN_STATUSES = new Set<RunStatus>(['RUNNING', 'WAITING_APPROVAL', 'WAITING_QUESTION']);

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * Detect orphaned RUNNING/WAITING_* tasks whose `ownerPid` has exited (or is this PID
 * without an in-memory active runtime) and mark them `INTERRUPTED` so they can be resumed or cleaned.
 */
export function healStaleRunsSync(homeOverride?: string, liveTaskIds?: ReadonlySet<string>): string[] {
  const idx = readRunIndex(homeOverride);
  const paths = getCollabPaths(homeOverride);
  const healed: string[] = [];
  const nowIso = new Date().toISOString();

  for (const run of idx.runs) {
    if (!ACTIVE_RUN_STATUSES.has(run.status)) continue;
    if (typeof run.ownerPid !== 'number') continue;

    const orphanedSamePid =
      run.ownerPid === process.pid && liveTaskIds !== undefined && !liveTaskIds.has(run.taskId);
    const deadOtherPid = run.ownerPid !== process.pid && !isProcessAlive(run.ownerPid);
    if (!orphanedSamePid && !deadOtherPid) continue;

    const updated: RunIndexEntry = {
      ...run,
      status: 'INTERRUPTED',
      updatedAt: nowIso,
      pendingApproval: undefined,
      pendingApprovals: undefined,
      pendingQuestion: undefined,
      pendingQuestions: undefined,
      error:
        run.error ||
        `Previous host process (pid ${run.ownerPid}) exited before completion. Resume via dsh_send_message or delete.`,
      members: run.members?.map((m) =>
        m.status === 'running' || m.status === 'waiting'
          ? { ...m, status: 'idle' as const, activity: 'Interrupted (host exited)', updatedAt: nowIso }
          : m,
      ),
    };
    writeFileAtomicSync(paths.runMetaPath(run.taskId), JSON.stringify(updated, null, 2) + '\n');
    healed.push(run.taskId);
  }

  return healed;
}

export async function healStaleRuns(homeOverride?: string, liveTaskIds?: ReadonlySet<string>): Promise<string[]> {
  return healStaleRunsSync(homeOverride, liveTaskIds);
}

/**
 * Manually delete run records, their JSONL timeline files, and matching isolated
 * DSH helper session directories under `<collabHome>/dsh-home/sessions/`.
 */
export async function deleteRuns(
  request: DeleteRunsRequest,
  homeOverride?: string,
): Promise<DeleteRunsResult> {
  const paths = ensureCollabDirs(homeOverride);
  return enqueueWrite(`delete:${paths.runsDir}`, async () => {
    const index = readRunIndex(homeOverride);
    const wantedIds = request.taskIds ? new Set(request.taskIds) : undefined;
    const deletedTaskIds: string[] = [];
    const skippedRunningTaskIds: string[] = [];
    const sessionIdsToDelete: string[] = [];

    for (const run of index.runs) {
      let targeted = false;
      if (wantedIds) {
        targeted = wantedIds.has(run.taskId);
      } else if (request.mode === 'all') {
        targeted = true;
      } else if (request.mode === 'completed') {
        targeted = !ACTIVE_RUN_STATUSES.has(run.status) && run.status !== 'NEEDS_ASSISTANCE';
      }

      if (!targeted) continue;

      if (ACTIVE_RUN_STATUSES.has(run.status) && !request.forceRunning) {
        skippedRunningTaskIds.push(run.taskId);
        continue;
      }

      deletedTaskIds.push(run.taskId);
      if (run.dshSessionId) sessionIdsToDelete.push(run.dshSessionId);
      for (const childId of run.childSessionIds || []) {
        if (childId) sessionIdsToDelete.push(childId);
      }
    }

    if (deletedTaskIds.length > 0) {
      const deletedSet = new Set(deletedTaskIds);
      for (const taskId of deletedTaskIds) {
        const metaPath = paths.runMetaPath(taskId);
        if (fs.existsSync(metaPath)) fs.rmSync(metaPath, { force: true });
        const eventsPath = paths.runEventsPath(taskId);
        if (fs.existsSync(eventsPath)) fs.rmSync(eventsPath, { force: true });
      }

      if (fs.existsSync(paths.runsIndexPath)) {
        const legacy = readLegacyIndex(paths.runsIndexPath);
        const filteredLegacy = legacy.filter((r) => !deletedSet.has(r.taskId));
        if (filteredLegacy.length !== legacy.length) {
          await writeFileAtomic(
            paths.runsIndexPath,
            JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), runs: filteredLegacy }, null, 2) + '\n',
          );
        }
      }
    }

    const sessionDirs = findDshSessionDirs(paths.dshSessionsDir, sessionIdsToDelete);
    const deletedSessionDirs: string[] = [];
    for (const dir of sessionDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
      deletedSessionDirs.push(dir);
    }

    return {
      deletedTaskIds,
      skippedRunningTaskIds,
      deletedSessionDirs,
    };
  });
}
