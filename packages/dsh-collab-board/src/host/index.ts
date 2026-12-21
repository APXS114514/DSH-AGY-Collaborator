import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  backfillEditEventStats,
  deleteRuns,
  extractPatchSectionForFile,
  findSessionLogFile,
  getCollabChangeBus,
  getCollabPaths,
  getEffectiveWorkspace,
  getRunEntry,
  healStaleRunsSync,
  listBoards,
  listRunEntries,
  loadModelCatalog,
  notifyCollabChange,
  pickAdaptiveDefaultEffort,
  readBoardMessages,
  readBoardRoster,
  readSessionTokenUsage,
  readTimelineEvents,
  resolveCollabHome,
  STANDARD_REASONING_EFFORTS,
  updateModelDefaults,
  type ChangedFileSummary,
  type ReasoningEffort,
  type RunIndexEntry,
  type RunStatus,
  type SessionTokenReport,
  type TimelineEvent,
} from '@agy-dsh-collab/shared';

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 120 * 1024;

function resolvePathInsideCwd(cwd: string, filePath: string): { abs: string; rel: string } | null {
  const root = path.resolve(cwd);
  const candidate = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(root, filePath);
  const rel = path.relative(root, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return { abs: candidate, rel: rel.replaceAll('\\', '/') };
}

function countDiffLines(diffText: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}

function normalizeBoardRelPath(cwd: string, targetPath: string): string {
  const abs = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(cwd, targetPath);
  return path.relative(path.resolve(cwd), abs).replaceAll('\\', '/').replace(/^\.\//, '');
}

function eventMatchesBoardFile(cwd: string, ev: TimelineEvent, relPath: string): boolean {
  const targetLow = relPath.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
  const targetBase = targetLow.split('/').pop() ?? '';
  const matchesOne = (candidate: string | undefined): boolean => {
    if (!candidate || !candidate.trim()) return false;
    const normLow = normalizeBoardRelPath(cwd, candidate).toLowerCase();
    if (!normLow || !targetLow) return false;
    if (normLow === targetLow) return true;
    const candBase = normLow.split('/').pop() ?? '';
    return Boolean(candBase && targetBase && candBase === targetBase);
  };
  if (matchesOne(ev.filePath)) return true;
  if (Array.isArray(ev.changedFiles)) {
    return ev.changedFiles.some((cf) => matchesOne(cf?.path));
  }
  return false;
}

function parseDetailArgsObject(detail: string): Record<string, unknown> | null {
  const idx = detail.indexOf('$ args:');
  if (idx === -1) return null;
  let body = detail.slice(idx + '$ args:'.length);
  const outIdx = body.search(/\n\s*\$ (?:output|stderr):/);
  if (outIdx !== -1) body = body.slice(0, outIdx);
  const trimmed = body.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function buildSimpleReplaceDiff(relPath: string, oldText: string, newText: string): string {
  const oldLines = oldText.replace(/\r\n/g, '\n').split('\n');
  const newLines = newText.replace(/\r\n/g, '\n').split('\n');
  const body = [
    ...oldLines.map((l) => `-${l}`),
    ...newLines.map((l) => `+${l}`),
  ].join('\n');
  return `--- a/${relPath}\n+++ b/${relPath}\n@@ -1,${oldLines.length} +1,${newLines.length} @@\n${body}`;
}

function extractDiffFromEditEvents(
  cwd: string,
  relPath: string,
  events: TimelineEvent[] | undefined,
): { diff: string; additions: number; deletions: number } | null {
  if (!Array.isArray(events) || events.length === 0) return null;
  const sections: string[] = [];
  for (const ev of events) {
    if (!ev || ev.kind !== 'edited' || !ev.detail) continue;
    if (!eventMatchesBoardFile(cwd, ev, relPath)) continue;
    const detail = String(ev.detail);
    const args = parseDetailArgsObject(detail);
    let section: string | undefined;
    if (args) {
      for (const key of ['patch', 'input', 'diff']) {
        const val = args[key];
        if (typeof val === 'string' && val.trim()) {
          section = extractPatchSectionForFile(val, cwd, relPath);
          if (section && section.trim()) break;
        }
      }
      if (!section || !section.trim()) {
        const oldVal = args.old_string ?? args.oldText ?? args.old_str ?? args.TargetContent;
        const newVal = args.new_string ?? args.newText ?? args.new_str ?? args.ReplacementContent;
        if (typeof oldVal === 'string' || typeof newVal === 'string') {
          section = buildSimpleReplaceDiff(
            relPath,
            typeof oldVal === 'string' ? oldVal : '',
            typeof newVal === 'string' ? newVal : '',
          );
        }
      }
    }
    if (!section || !section.trim()) {
      if (/^(?:\*\*\* (?:Update|Add|Delete) File:|diff --git |--- )/m.test(detail)) {
        section = extractPatchSectionForFile(detail, cwd, relPath);
      }
    }
    if (section && section.trim()) {
      sections.push(section.trim());
    }
  }
  if (sections.length === 0) return null;
  const diff = sections.join('\n');
  const { additions, deletions } = countDiffLines(diff);
  return { diff, additions, deletions };
}

function synthesizeChangedFilesFromEvents(
  cwd: string,
  events: TimelineEvent[],
): ChangedFileSummary[] {
  const byKey = new Map<string, ChangedFileSummary>();
  const addEntry = (
    rawPath: string,
    status: ChangedFileSummary['status'] | undefined,
    additions: number | undefined,
    deletions: number | undefined,
  ) => {
    const clean = rawPath.trim();
    if (!clean) return;
    const rel = normalizeBoardRelPath(cwd, clean) || clean.replaceAll('\\', '/');
    const key = rel.toLowerCase();
    const add = typeof additions === 'number' && Number.isFinite(additions) && additions > 0 ? additions : 0;
    const del = typeof deletions === 'number' && Number.isFinite(deletions) && deletions > 0 ? deletions : 0;
    const existing = byKey.get(key);
    if (existing) {
      existing.additions += add;
      existing.deletions += del;
      if (status && status !== 'modified') existing.status = status;
    } else {
      byKey.set(key, {
        path: rel,
        status: status ?? 'modified',
        additions: add,
        deletions: del,
      });
    }
  };
  for (const ev of events) {
    if (!ev || ev.kind !== 'edited') continue;
    if (Array.isArray(ev.changedFiles) && ev.changedFiles.length > 0) {
      for (const cf of ev.changedFiles) {
        if (cf?.path) addEntry(cf.path, cf.status, cf.additions, cf.deletions);
      }
    } else if (ev.filePath) {
      addEntry(ev.filePath, 'modified', ev.additions, ev.deletions);
    }
  }
  return [...byKey.values()];
}

async function computeBoardFileDiff(
  cwd: string,
  filePath: string,
  fallbackEvents?: TimelineEvent[],
) {
  const resolved = resolvePathInsideCwd(cwd, filePath);
  if (!resolved) {
    return { error: 'Invalid filePath outside task workspace', status: 400 as const };
  }

  let rawDiff = '';
  try {
    const res = await execFileAsync('git', ['diff', '--no-color', 'HEAD', '--', resolved.rel], {
      cwd,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    rawDiff = res.stdout ?? '';
  } catch {
    try {
      const res = await execFileAsync('git', ['diff', '--no-color', '--', resolved.rel], {
        cwd,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      rawDiff = res.stdout ?? '';
    } catch {
      rawDiff = '';
    }
  }

  if (!rawDiff.trim()) {
    const fromEvents = extractDiffFromEditEvents(cwd, resolved.rel, fallbackEvents);
    if (fromEvents) {
      rawDiff = fromEvents.diff;
    }
  }

  if (!rawDiff.trim() && fs.existsSync(resolved.abs) && fs.statSync(resolved.abs).isFile()) {
    const normalized = fs.readFileSync(resolved.abs, 'utf8').replace(/\r\n/g, '\n');
    const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
    const lines = trimmed.length === 0 ? [] : trimmed.split('\n');
    const body = lines.map((l) => `+${l}`).join('\n');
    rawDiff = `--- /dev/null\n+++ b/${resolved.rel}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
  }

  const truncated = Buffer.byteLength(rawDiff, 'utf8') > MAX_DIFF_BYTES;
  const diff = truncated ? `${rawDiff.slice(0, MAX_DIFF_BYTES)}\n... [diff truncated]` : rawDiff;
  const { additions, deletions } = countDiffLines(diff);
  return {
    status: 200 as const,
    payload: { filePath: resolved.rel, additions, deletions, diff, truncated },
  };
}

export const API_PREFIX = '/agy-collab/api';
const MAX_BODY_BYTES = 128 * 1024;

export interface CollabApiHandlerOptions {
  collabHome?: string;
  checkRejection?: (req: IncomingMessage) => number | undefined;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks, total).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function enrichRunTokens(run: RunIndexEntry, dshSessionsDir: string): RunIndexEntry {
  if (run.usage && run.usage.totalTokens > 0) return run;
  try {
    const logFile = findSessionLogFile(dshSessionsDir, run.dshSessionId);
    if (!logFile) return run;
    const report = readSessionTokenUsage(logFile);
    if (report.usage.totalTokens > 0) {
      return { ...run, usage: report.usage };
    }
  } catch {
    // ignore
  }
  return run;
}

/**
 * Create the HTTP handler for `/agy-collab/api/*`.
 */
export function createCollabApiHandler(options: CollabApiHandlerOptions = {}) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const rejection = options.checkRejection?.(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;
    const subPath = pathname.startsWith(API_PREFIX)
      ? pathname.slice(API_PREFIX.length) || '/'
      : pathname;
    const method = (req.method ?? 'GET').toUpperCase();
    const home = resolveCollabHome(options.collabHome);
    const paths = getCollabPaths(home);

    if (method === 'GET' && subPath === '/events') {
      const bus = getCollabChangeBus(home);
      res.statusCode = 200;
      res.setHeader('content-type', 'text/event-stream; charset=utf-8');
      res.setHeader('cache-control', 'no-cache, no-transform');
      res.setHeader('connection', 'keep-alive');
      res.setHeader('x-accel-buffering', 'no');
      res.flushHeaders?.();

      const writeSse = (chunk: string): boolean => {
        if (res.writableEnded || res.destroyed) return false;
        try {
          res.write(chunk);
          return true;
        } catch {
          return false;
        }
      };

      writeSse(`event: ready\ndata: ${JSON.stringify({ rev: bus.getRev() })}\n\n`);

      let closed = false;
      let pingTimer: ReturnType<typeof setInterval> | undefined;
      let unsub: (() => void) | undefined;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = undefined;
        }
        unsub?.();
        unsub = undefined;
      };

      unsub = bus.subscribe((ev) => {
        if (!writeSse(`event: dirty\ndata: ${JSON.stringify(ev)}\n\n`)) {
          cleanup();
        }
      });

      pingTimer = setInterval(() => {
        if (!writeSse(': ping\n\n')) {
          cleanup();
        }
      }, 25_000);
      pingTimer.unref?.();

      req.on?.('close', cleanup);
      res.on?.('close', cleanup);
      res.on?.('finish', cleanup);
      return;
    }

    if (method === 'GET' && subPath === '/models') {
      const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
      const catalog = await loadModelCatalog({ collabHome: home, refresh });
      sendJson(res, 200, catalog);
      return;
    }

    if (method === 'POST' && subPath === '/defaults') {
      try {
        const body = await readJsonBody(req);
        const rawProvider = typeof body.provider === 'string' ? body.provider.trim() : '';
        const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
        const rawEffort = typeof body.reasoningEffort === 'string' ? body.reasoningEffort.trim() : '';
        if (!rawProvider && !rawModel && !rawEffort) {
          sendJson(res, 400, { error: 'Specify provider, model, and/or reasoningEffort.' });
          return;
        }
        const catalog = await loadModelCatalog({ collabHome: home });
        if (rawProvider && !catalog.providers.some((p) => p.provider === rawProvider)) {
          sendJson(res, 400, {
            error: `Unsupported provider "${rawProvider}". Supported: ${catalog.providers.map((p) => p.provider).join(', ')}`,
          });
          return;
        }
        let targetCap = catalog.models.find(
          (m) =>
            m.provider === (rawProvider || catalog.defaults.provider) &&
            m.id === (rawModel || catalog.defaults.model),
        );
        if (!targetCap && rawModel) {
          const matches = catalog.models.filter((m) => (rawProvider ? m.provider === rawProvider : true) && m.id === rawModel);
          if (matches.length === 1) targetCap = matches[0];
          else if (matches.length > 1) {
            sendJson(res, 400, {
              error: `Ambiguous model "${rawModel}". Specify provider explicitly (${matches.map((m) => m.provider).join(', ')}).`,
            });
            return;
          } else {
            sendJson(res, 400, {
              error: `Unsupported model "${rawModel}". Available: ${catalog.models.slice(0, 12).map((m) => m.modelKey).join(', ')}`,
            });
            return;
          }
        }
        if (rawEffort && !(STANDARD_REASONING_EFFORTS as readonly string[]).includes(rawEffort)) {
          sendJson(res, 400, {
            error: `Unsupported reasoningEffort "${rawEffort}". Supported: ${STANDARD_REASONING_EFFORTS.join(', ')}`,
          });
          return;
        }
        const effectiveCap = targetCap ?? catalog.models.find((m) => m.modelKey === catalog.defaults.modelKey);
        if (rawEffort && effectiveCap && !effectiveCap.reasoning.efforts.some((e) => e.id === rawEffort)) {
          sendJson(res, 400, {
            error: `Unsupported reasoningEffort "${rawEffort}" for ${effectiveCap.modelKey}. Supported: ${effectiveCap.reasoning.efforts.map((e) => e.id).join(', ')}`,
          });
          return;
        }
        const finalEffort =
          (rawEffort as ReasoningEffort | undefined) ??
          (targetCap ? pickAdaptiveDefaultEffort(targetCap) : undefined);

        await updateModelDefaults(
          {
            ...(targetCap ? { defaultProvider: targetCap.provider, defaultModel: targetCap.id } : {}),
            ...(finalEffort ? { defaultReasoningEffort: finalEffort } : {}),
          },
          home,
        );
        notifyCollabChange(home, 'runs');
        const updated = await loadModelCatalog({ collabHome: home });
        sendJson(res, 200, updated);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (method === 'GET' && subPath === '/runs') {
      healStaleRunsSync(home);
      const cwd = url.searchParams.get('cwd')?.trim() || undefined;
      const statusParam = url.searchParams.get('status')?.trim() as RunStatus | undefined;
      const allRuns = listRunEntries({}, home);
      const workspaceMap = new Map<string, string>();
      for (const r of allRuns) {
        const ws = getEffectiveWorkspace(r);
        if (!ws) continue;
        const key = path.resolve(ws).toLowerCase();
        if (!workspaceMap.has(key)) workspaceMap.set(key, ws);
      }
      const workspaces = [...workspaceMap.values()].sort((a, b) => a.localeCompare(b));
      const filtered = listRunEntries({ cwd, status: statusParam }, home).map((r) =>
        enrichRunTokens(r, paths.dshSessionsDir),
      );
      sendJson(res, 200, { home, workspaces, runs: filtered });
      return;
    }

    if (method === 'GET' && subPath === '/boards') {
      sendJson(res, 200, { boards: listBoards(home) });
      return;
    }

    if (method === 'GET' && subPath.startsWith('/boards/')) {
      const boardId = decodeURIComponent(subPath.slice('/boards/'.length));
      if (!boardId) {
        sendJson(res, 400, { error: 'Missing boardId' });
        return;
      }
      const channel = url.searchParams.get('channel')?.trim() || undefined;
      const rawSince = Number(url.searchParams.get('since') ?? '0');
      const since = Number.isFinite(rawSince) ? Math.max(0, Math.trunc(rawSince)) : 0;
      const roster = readBoardRoster(boardId, home);
      const messages = readBoardMessages(boardId, { channel, since, limit: 100 }, home);
      sendJson(res, 200, {
        boardId,
        members: Object.values(roster.members),
        messages,
      });
      return;
    }

    if (method === 'GET' && subPath.startsWith('/runs/') && subPath.endsWith('/diff')) {
      const taskId = decodeURIComponent(subPath.slice('/runs/'.length, -'/diff'.length));
      const filePath = url.searchParams.get('filePath')?.trim() || '';
      const run = getRunEntry(taskId, home);
      if (!run) {
        sendJson(res, 404, { error: `Unknown taskId: ${taskId}` });
        return;
      }
      if (!filePath) {
        sendJson(res, 400, { error: 'Missing filePath' });
        return;
      }
      const hydratedEvents = backfillEditEventStats(
        readTimelineEvents(taskId, { includeDetail: true }, home),
        run,
      );
      const diffRes = await computeBoardFileDiff(run.cwd, filePath, hydratedEvents);
      if ('error' in diffRes) {
        sendJson(res, diffRes.status, { error: diffRes.error });
        return;
      }
      sendJson(res, 200, diffRes.payload);
      return;
    }

    if (method === 'GET' && subPath.startsWith('/runs/')) {
      healStaleRunsSync(home);
      const taskId = decodeURIComponent(subPath.slice('/runs/'.length));
      const run = getRunEntry(taskId, home);
      if (!run) {
        sendJson(res, 404, { error: `Unknown taskId: ${taskId}` });
        return;
      }
      const events = backfillEditEventStats(
        readTimelineEvents(taskId, { includeDetail: true }, home),
        run,
      );
      const enrichedRun = enrichRunTokens(run, paths.dshSessionsDir);
      const responseRun =
        !enrichedRun.changedFiles || enrichedRun.changedFiles.length === 0
          ? (() => {
              const synthesized = synthesizeChangedFilesFromEvents(enrichedRun.cwd, events);
              return synthesized.length > 0 ? { ...enrichedRun, changedFiles: synthesized } : enrichedRun;
            })()
          : enrichedRun;
      let sessionTokens: SessionTokenReport | undefined;
      try {
        const logFile = findSessionLogFile(paths.dshSessionsDir, run.dshSessionId);
        if (logFile) sessionTokens = readSessionTokenUsage(logFile);
      } catch {
        // ignore
      }
      sendJson(res, 200, {
        run: responseRun,
        events,
        sessionTokens: sessionTokens ?? null,
      });
      return;
    }

    if (method === 'POST' && subPath === '/runs/delete') {
      try {
        const body = await readJsonBody(req);
        const taskIds = Array.isArray(body.taskIds)
          ? body.taskIds.filter((v): v is string => typeof v === 'string' && v.length > 0)
          : undefined;
        const mode = body.mode === 'completed' || body.mode === 'all' ? body.mode : undefined;
        const result = await deleteRuns({ taskIds, mode }, home);
        if (result.deletedTaskIds.length > 0) {
          notifyCollabChange(home, 'runs');
        }
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
  };
}

export const name = 'agy-collab-board';

/**
 * Cordis host entry: conditionally injects webServer + connection so non-web profiles never stall.
 */
export function apply(ctx: {
  inject: (services: string[], callback: (subCtx: Record<string, unknown>) => void) => () => void;
}): void {
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    const webServer = webCtx.webServer as {
      register: (route: {
        kind: 'prefix';
        path: string;
        auth?: 'anonymous' | 'required' | 'deny';
        handler: (
          req: IncomingMessage,
          res: ServerResponse,
          peer?: { principal?: { kind?: string } },
        ) => void | Promise<void>;
      }) => () => void;
    };
    const connection = webCtx.connection as { requestRejection?: (req: IncomingMessage) => number | undefined } | undefined;
    const handler = createCollabApiHandler({
      checkRejection: (req) => connection?.requestRejection?.(req),
    });
    const dispose = webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      auth: 'required',
      handler: async (req, res, peer) => {
        if (peer !== undefined && peer.principal?.kind !== undefined && peer.principal.kind !== 'owner') {
          sendJson(res, 403, { error: 'owner access required' });
          return;
        }
        await handler(req, res);
      },
    });
    if (typeof (webCtx as { effect?: (fn: () => () => void, label: string) => void }).effect === 'function') {
      (webCtx as { effect: (fn: () => () => void, label: string) => void }).effect(
        () => dispose,
        'agy-collab-board: HTTP API routes',
      );
    }
  });
}
