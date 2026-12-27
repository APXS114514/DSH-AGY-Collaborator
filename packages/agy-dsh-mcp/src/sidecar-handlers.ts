import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  STANDARD_REASONING_EFFORTS,
  backfillEditEventStats,
  deleteRuns,
  diagnoseDshRuntime,
  evaluateSessionLockState,
  getBoardsDirSignature,
  getCollabChangeBus,
  getCollabPaths,
  getEffectiveWorkspace,
  getRunEntry,
  getRunsDirSignature,
  getSessionPlanSignature,
  getSessionPolicySignature,
  getTimelineEventDetail,
  healStaleRunsSync,
  listBoards,
  listRunEntries,
  loadModelCatalog,
  loadSessionPlan,
  loadSessionModelPolicy,
  notifyCollabChange,
  pickAdaptiveDefaultEffort,
  readAntigravityConversationWidth,
  readBoardMessages,
  readBoardRoster,
  readTimelineEvents,
  saveGlobalDefaultModelPolicy,
  saveSessionModelPolicy,
  updateModelDefaults,
  validateSessionModelPolicyInput,
  type ReasoningEffort,
  type RunIndexEntry,
  type SessionModelPolicyItemInput,
} from '@agy-dsh-collab/shared';
import { ConversationResolver } from './conversation-resolver.js';
import { eventMatchesFile, getFileDiff, normalizeRelPath } from './diff-service.js';

const MAX_WAIT_MS = 25_000;

function parseWaitMs(query: Record<string, unknown>): number {
  const raw = Number(query.waitMs);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(MAX_WAIT_MS, Math.trunc(raw));
}

function statSignature(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return 'missing';
  }
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function flattenMembersAndTasks(runs: RunIndexEntry[]) {
  const members: Array<Record<string, unknown>> = [];
  const teamTasks: Array<Record<string, unknown>> = [];

  for (const r of runs) {
    const runMembers =
      r.members && r.members.length > 0
        ? r.members
        : [
            {
              id: r.dshSessionId,
              name: r.memberName || 'dsh-lead',
              ...(r.role ? { role: r.role } : {}),
              kind: 'executor' as const,
              sessionId: r.dshSessionId,
              model: r.model,
              status:
                r.status === 'RUNNING'
                  ? ('running' as const)
                  : r.status === 'WAITING_APPROVAL' ||
                      r.status === 'WAITING_QUESTION' ||
                      r.status === 'NEEDS_ASSISTANCE'
                    ? ('waiting' as const)
                    : r.status === 'COMPLETED'
                      ? ('completed' as const)
                      : ('failed' as const),
              activity: r.summary,
              updatedAt: r.updatedAt,
            },
          ];

    for (const m of runMembers) {
      members.push({
        taskId: r.taskId,
        runTitle: r.title,
        cwd: r.cwd,
        agyConversationId: r.agyConversationId,
        agyConversationTitle: r.agyConversationTitle,
        lineageRole: r.lineageRole,
        lineageLabel: r.lineageLabel,
        permissionMode: r.permissionMode ?? 'workspace-write',
        boardId: r.boardId,
        name: m.name,
        role: m.role ?? (m.kind === 'executor' ? r.role : undefined),
        kind: m.kind,
        sessionId: m.sessionId,
        parentSessionId: m.parentSessionId,
        provider: r.provider,
        model: m.model ?? (r.provider ? `${r.provider}/${r.model}` : r.model),
        status: m.status,
        runStatus: r.status,
        teamEnabled: Boolean(r.teamEnabled),
        activity: m.activity,
        durationMs: r.durationMs,
        totalTokens: r.usage?.totalTokens ?? 0,
        updatedAt: m.updatedAt,
      });
    }

    for (const t of r.teamTasks ?? []) {
      if (t.status === 'deleted') continue;
      teamTasks.push({
        taskId: r.taskId,
        runTitle: r.title,
        cwd: r.cwd,
        agyConversationId: r.agyConversationId,
        agyConversationTitle: r.agyConversationTitle,
        ...t,
      });
    }
  }

  return { members, teamTasks };
}

export function createSidecarApi(options: { collabHome?: string; userDshHome?: string; appDataDirs?: string[] } = {}) {
  const { collabHome, userDshHome, appDataDirs } = options;
  const resolver = new ConversationResolver({ appDataDirs });
  let runtimeCheck: ReturnType<typeof diagnoseDshRuntime> | undefined;

  const listRunsSnapshot = (query: Record<string, unknown> = {}) => {
      healStaleRunsSync(collabHome);
      const paths = getCollabPaths(collabHome);
      const cwdFilter = asString(query.cwd);
      const conversationId = asString(query.conversationId);
      const allRuns = listRunEntries({ limit: 200 }, collabHome);
      const resolved = resolver.resolveRuns(allRuns, {
        scopeConversationId: conversationId || undefined,
      });
      const rootResolved = conversationId
        ? resolver.resolveRootConversation(conversationId)
        : { rootConversationId: undefined, lineageIds: [] };
      const lockState = evaluateSessionLockState(rootResolved.lineageIds, allRuns);
      const policySig = getSessionPolicySignature(rootResolved.rootConversationId, collabHome);
      const planSig = getSessionPlanSignature(rootResolved.rootConversationId, collabHome);
      const conversationWidth = readAntigravityConversationWidth();

      const etag = `${getRunsDirSignature(collabHome)}|${getBoardsDirSignature(collabHome)}|${cwdFilter}|${conversationId}|${resolved.signature}|${conversationWidth}|${policySig}|${planSig}`;
      const clientEtag = asString(query.etag);
      if (clientEtag && clientEtag === etag) {
        return { unchanged: true as const, etag };
      }

      const totalGlobalRuns = resolved.runs.length;
      const scope = conversationId ? 'session' : 'global';
      const scopedRuns = conversationId ? resolved.scopedRuns : resolved.runs;

      const conversationTitle = conversationId
        ? resolved.sessions.find((s) => s.conversationId === conversationId)?.title ||
          resolver.getConversationTitle(conversationId)
        : '';

      const workspaceMap = new Map<string, string>();
      for (const item of scopedRuns) {
        const ws = getEffectiveWorkspace(item);
        if (!ws) continue;
        const key = path.resolve(ws).toLowerCase();
        if (!workspaceMap.has(key)) workspaceMap.set(key, ws);
      }
      const workspaces = [...workspaceMap.values()].sort((a, b) => a.localeCompare(b));

      let runs = scopedRuns;
      if (cwdFilter) {
        const resolvedFilter = path.resolve(cwdFilter).toLowerCase();
        runs = scopedRuns.filter((item) => {
          const eff = getEffectiveWorkspace(item);
          return (
            (eff && path.resolve(eff).toLowerCase() === resolvedFilter) ||
            (item.cwd && path.resolve(item.cwd).toLowerCase() === resolvedFilter)
          );
        });
      }

      const sliced = runs.slice(0, 100);
      const { members, teamTasks } = flattenMembersAndTasks(sliced);

      const allBoards = resolver.resolveBoards(
        listBoards(collabHome),
        resolved.runs,
        resolved.sessions,
        collabHome,
      );
      const sessionPlan = loadSessionPlan(rootResolved.rootConversationId, collabHome);
      const scopedBoardIds = new Set(scopedRuns.map((r) => r.boardId).filter(Boolean));
      const lineageSet = new Set(resolved.lineageIds);
      let boards = conversationId
        ? allBoards.filter(
            (b) =>
              scopedBoardIds.has(b.boardId) ||
              Boolean(b.agyConversationId && lineageSet.has(b.agyConversationId)) ||
              b.members.some((m) => m.conversationId && lineageSet.has(m.conversationId)),
          )
        : allBoards;
      if (cwdFilter) {
        const resolvedFilter = path.resolve(cwdFilter).toLowerCase();
        const filteredBoardIds = new Set(runs.map((r) => r.boardId).filter(Boolean));
        boards = boards.filter(
          (b) =>
            filteredBoardIds.has(b.boardId) ||
            Boolean(b.cwd && path.resolve(b.cwd).toLowerCase() === resolvedFilter),
        );
      }

      return {
        unchanged: false as const,
        etag,
        scope,
        conversationId: conversationId || null,
        rootConversationId: rootResolved.rootConversationId || null,
        sessionLocked: lockState.locked,
        sessionActiveCount: lockState.activeCount,
        conversationTitle: conversationTitle || null,
        conversationWidth,
        policySig,
        planSig,
        sessionPlan,
        lineageIds: resolved.lineageIds,
        totalGlobalRuns,
        runs: sliced,
        projects: resolved.projects,
        sessions: resolved.sessions,
        members,
        teamTasks,
        boards,
        workspaces,
        collabHome: paths.root,
      };
  };

  const listBoardsSnapshot = (query: Record<string, unknown> = {}) => {
      const conversationId = asString(query.conversationId);
      const sig = `${getBoardsDirSignature(collabHome)}|${conversationId}`;
      const clientEtag = asString(query.etag);
      if (clientEtag && clientEtag === sig) {
        return { unchanged: true as const, etag: sig };
      }

      const resolved = resolver.resolveRuns(listRunEntries({ limit: 200 }, collabHome), {
        scopeConversationId: conversationId || undefined,
      });
      const allBoards = resolver.resolveBoards(
        listBoards(collabHome),
        resolved.runs,
        resolved.sessions,
        collabHome,
      );
      let boards = allBoards;
      if (conversationId) {
        const scopedBoardIds = new Set(resolved.scopedRuns.map((r) => r.boardId).filter(Boolean));
        const lineageSet = new Set(resolved.lineageIds);
        boards = allBoards.filter(
          (b) =>
            scopedBoardIds.has(b.boardId) ||
            Boolean(b.agyConversationId && lineageSet.has(b.agyConversationId)) ||
            b.members.some((m) => m.conversationId && lineageSet.has(m.conversationId)),
        );
      }

      return { unchanged: false as const, etag: sig, boards };
  };

  const getBoardSnapshot = (query: Record<string, unknown> = {}) => {
      const boardId = asString(query.boardId);
      if (!boardId) return { error: 'Missing boardId' };
      const channel = asString(query.channel) || undefined;
      const rawSince = Number(query.since);
      const since = Number.isFinite(rawSince) ? Math.max(0, Math.trunc(rawSince)) : 0;

      const paths = getCollabPaths(collabHome);
      const etag = `${statSignature(paths.boardMessagesPath(boardId))}|${statSignature(paths.boardMembersPath(boardId))}|${channel || ''}|${since}`;
      const clientEtag = asString(query.etag);
      if (clientEtag && clientEtag === etag) {
        return { unchanged: true as const, etag };
      }

      const roster = readBoardRoster(boardId, collabHome);
      const messages = readBoardMessages(boardId, { since, channel, limit: 100 }, collabHome);
      return {
        unchanged: false as const,
        etag,
        boardId,
        members: Object.values(roster.members),
        messages,
      };
  };

  const getTimelineSnapshot = (query: Record<string, unknown> = {}) => {
      healStaleRunsSync(collabHome);
      const taskId = asString(query.taskId);
      if (!taskId) {
        return { error: 'Missing taskId' };
      }

      const paths = getCollabPaths(collabHome);
      const rawAfter = Number(query.afterSeq);
      const afterSeq = Number.isFinite(rawAfter) ? Math.trunc(rawAfter) : -1;
      const conversationWidth = readAntigravityConversationWidth();

      const etag = `${statSignature(paths.runMetaPath(taskId))}|${statSignature(paths.runsIndexPath)}|${statSignature(paths.runEventsPath(taskId))}|${afterSeq}|${conversationWidth}`;
      const clientEtag = asString(query.etag);
      if (clientEtag && clientEtag === etag) {
        return { unchanged: true as const, etag };
      }

      const run = getRunEntry(taskId, collabHome) ?? null;
      const events = backfillEditEventStats(
        readTimelineEvents(taskId, { afterSeq, includeDetailKinds: ['thought', 'prompt'] }, collabHome),
        run,
      );
      return {
        unchanged: false as const,
        etag,
        conversationWidth,
        run,
        events,
      };
  };

  async function waitWithBus<T extends { unchanged?: boolean; error?: string }>(
    query: Record<string, unknown>,
    getSnap: (q: Record<string, unknown>) => T,
  ): Promise<T> {
    const first = getSnap(query);
    const waitMs = parseWaitMs(query);
    if (waitMs <= 0 || first.error || !first.unchanged) {
      return first;
    }

    const bus = getCollabChangeBus(collabHome);
    const deadline = Date.now() + waitMs;
    let latest = first;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return latest;
      const revBefore = bus.getRev();
      const woken = await bus.waitForChange(revBefore, remaining);
      latest = getSnap(query);
      if (!latest.unchanged) return latest;
      if (!woken.changed) return latest;
    }
  }

  return {
    listRunsSnapshot,
    listBoardsSnapshot,
    getBoardSnapshot,
    getTimelineSnapshot,

    waitRunsSnapshot(query: Record<string, unknown> = {}) {
      return waitWithBus(query, listRunsSnapshot);
    },

    waitBoardsSnapshot(query: Record<string, unknown> = {}) {
      return waitWithBus(query, listBoardsSnapshot);
    },

    waitBoardSnapshot(query: Record<string, unknown> = {}) {
      return waitWithBus(query, getBoardSnapshot);
    },

    waitTimelineSnapshot(query: Record<string, unknown> = {}) {
      return waitWithBus(query, getTimelineSnapshot);
    },

    getEventDetail(query: Record<string, unknown> = {}) {
      const taskId = asString(query.taskId);
      const eventId = asString(query.eventId);
      if (!taskId || !eventId) {
        return { error: 'Missing taskId or eventId' };
      }
      const event = getTimelineEventDetail(taskId, eventId, collabHome) ?? null;
      return { event };
    },

    async getDiff(query: Record<string, unknown> = {}) {
      const taskId = asString(query.taskId);
      const filePath = asString(query.filePath);
      const eventId = asString(query.eventId) || undefined;
      if (!taskId || !filePath) {
        return { error: 'Missing taskId or filePath' };
      }
      const run = getRunEntry(taskId, collabHome);
      if (!run) {
        return { error: `Run not found: ${taskId}` };
      }

      const relPath = normalizeRelPath(run.cwd, filePath);
      const event = eventId ? getTimelineEventDetail(taskId, eventId, collabHome) : undefined;
      const fallbackEvents = event
          ? undefined
          : readTimelineEvents(taskId, { includeDetail: true }, collabHome).filter(
            (ev) => ev.kind === 'edited' && eventMatchesFile(run.cwd, ev, relPath),
          );

      const diff = await getFileDiff(run.cwd, filePath, { event, fallbackEvents });
      return {
        ...diff,
        fileUri: pathToFileURL(diff.absolutePath).href,
      };
    },

    async deleteRuns(body: Record<string, unknown> = {}) {
      const taskIds = Array.isArray(body.taskIds)
        ? body.taskIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : undefined;
      const mode = body.mode === 'completed' || body.mode === 'all' ? body.mode : undefined;
      if (!taskIds?.length && !mode) {
        return { error: 'Specify taskIds or mode (completed | all).' };
      }
      const result = await deleteRuns({ taskIds, mode }, collabHome);
      if (result.deletedTaskIds.length > 0) {
        notifyCollabChange(collabHome, 'runs');
      }
      return result;
    },

    checkRuntime() {
      runtimeCheck ??= diagnoseDshRuntime().finally(() => {
        runtimeCheck = undefined;
      });
      return runtimeCheck;
    },

    async getModelsSnapshot(query: Record<string, unknown> = {}) {
      const refresh = query.refresh === true || query.refresh === '1' || query.refresh === 'true';
      return loadModelCatalog({ collabHome, userDshHome, refresh });
    },

    async setModelDefaults(body: Record<string, unknown> = {}) {
      const rawProvider = asString(body.provider);
      const rawModel = asString(body.model);
      const rawEffort = asString(body.reasoningEffort);
      if (!rawProvider && !rawModel && !rawEffort) {
        return { error: 'Specify provider, model, and/or reasoningEffort.' };
      }
      if (rawEffort && !(STANDARD_REASONING_EFFORTS as readonly string[]).includes(rawEffort)) {
        return {
          error: `Unsupported reasoningEffort "${rawEffort}". Supported: ${STANDARD_REASONING_EFFORTS.join(', ')}`,
        };
      }
      await updateModelDefaults(
        {
          ...(rawProvider ? { defaultProvider: rawProvider } : {}),
          ...(rawModel ? { defaultModel: rawModel } : {}),
          ...(rawEffort ? { defaultReasoningEffort: rawEffort as ReasoningEffort } : {}),
        },
        collabHome,
      );
      notifyCollabChange(collabHome, 'runs');
      return loadModelCatalog({ collabHome, userDshHome });
    },

    async getSessionModelsSnapshot(query: Record<string, unknown> = {}) {
      return getSessionModelsSnapshot(query);
    },

    getSessionPlanSnapshot(query: Record<string, unknown> = {}) {
      const conversationId = asString(query.conversationId);
      const explicitRoot = asString(query.rootConversationId);
      const resolved = resolver.resolveRootConversation(conversationId || undefined, {
        rootConversationId: explicitRoot || undefined,
      });
      const rootConvId = explicitRoot || resolved.rootConversationId;
      return {
        status: 200 as const,
        body: {
          scope: rootConvId ? ('session' as const) : ('global' as const),
          conversationId: conversationId || null,
          rootConversationId: rootConvId || null,
          plan: loadSessionPlan(rootConvId, collabHome),
          planSig: getSessionPlanSignature(rootConvId, collabHome),
        },
      };
    },

    async setSessionModels(body: Record<string, unknown> = {}) {
      healStaleRunsSync(collabHome);
      const conversationId = asString(body.conversationId);
      const explicitRoot = asString(body.rootConversationId);
      const resolved = resolver.resolveRootConversation(conversationId || undefined, {
        rootConversationId: explicitRoot || undefined,
      });
      const rootConvId = explicitRoot || resolved.rootConversationId;
      const allRuns = listRunEntries({ limit: 200 }, collabHome);
      const lockState = evaluateSessionLockState(resolved.lineageIds, allRuns);

      if (lockState.locked) {
        return {
          status: 409 as const,
          body: {
            error: lockState.reason || '有任务运行中，完成后可修改',
            code: 'SESSION_LOCKED',
            locked: true,
            activeCount: lockState.activeCount,
            activeTaskIds: lockState.activeTaskIds,
          },
        };
      }

      const rawModels = Array.isArray(body.models) ? body.models : [];
      const items: SessionModelPolicyItemInput[] = rawModels
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          ...(typeof item.modelKey === 'string' ? { modelKey: item.modelKey } : {}),
          ...(typeof item.provider === 'string' ? { provider: item.provider } : {}),
          ...(typeof item.model === 'string' ? { model: item.model } : {}),
          ...(typeof item.reasoningEffort === 'string' ? { reasoningEffort: item.reasoningEffort } : {}),
        }));

      const catalog = await loadModelCatalog({ collabHome, userDshHome });
      let validated;
      try {
        validated = validateSessionModelPolicyInput(
          {
            models: items,
            defaultModelKey: asString(body.defaultModelKey) || undefined,
          },
          catalog,
        );
      } catch (err) {
        return {
          status: 400 as const,
          body: { error: err instanceof Error ? err.message : String(err) },
        };
      }

      const saveAsGlobal = body.saveAsGlobalDefault === true;
      if (rootConvId) {
        await saveSessionModelPolicy(rootConvId, validated, collabHome);
      }
      if (saveAsGlobal || !rootConvId) {
        await saveGlobalDefaultModelPolicy(validated, collabHome);
      }

      notifyCollabChange(collabHome, 'runs');
      return getSessionModelsSnapshot({
        conversationId,
        rootConversationId: rootConvId ?? '',
      });
    },
  };

  async function getSessionModelsSnapshot(query: Record<string, unknown> = {}) {
    healStaleRunsSync(collabHome);
    const conversationId = asString(query.conversationId);
    const explicitRoot = asString(query.rootConversationId);
    const refresh = query.refresh === true || query.refresh === '1' || query.refresh === 'true';

    const resolved = resolver.resolveRootConversation(conversationId || undefined, {
      rootConversationId: explicitRoot || undefined,
    });
    const rootConvId = explicitRoot || resolved.rootConversationId;
    const allRuns = listRunEntries({ limit: 200 }, collabHome);
    const lockState = evaluateSessionLockState(resolved.lineageIds, allRuns);

    const catalog = await loadModelCatalog({ collabHome, userDshHome, refresh });
    const { policy, source: policySource } = loadSessionModelPolicy(rootConvId, catalog, collabHome);
    const defEntry = policy.models.find((m) => m.modelKey === policy.defaultModelKey) ?? policy.models[0];
    const defCap = catalog.models.find((m) => m.modelKey === (defEntry?.modelKey ?? catalog.defaults.modelKey));
    const defEffort = defCap ? pickAdaptiveDefaultEffort(defCap, defEntry?.reasoningEffort) : catalog.defaults.reasoningEffort;

    const defaults = defCap
      ? {
          provider: defCap.provider,
          model: defCap.id,
          modelKey: defCap.modelKey,
          ...(defEffort ? { reasoningEffort: defEffort } : {}),
        }
      : catalog.defaults;

    return {
      status: 200 as const,
      body: {
        scope: rootConvId ? ('session' as const) : ('global' as const),
        conversationId: conversationId || null,
        rootConversationId: rootConvId || null,
        policySource,
        policySig: getSessionPolicySignature(rootConvId, collabHome),
        locked: lockState.locked,
        activeCount: lockState.activeCount,
        activeTaskIds: lockState.activeTaskIds,
        lockReason: lockState.reason || null,
        policy,
        defaults,
        providers: catalog.providers,
        models: catalog.models,
      },
    };
  }
}
