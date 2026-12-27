import fs from 'node:fs';
import { getCollabPaths } from './paths.js';
import {
  DEEPSEEK_PROVIDER_ID,
  LOCKING_RUN_STATUSES,
  formatModelKey,
  parseModelKey,
  type CollabConfig,
  type ReasoningEffort,
  type RunIndexEntry,
  type SessionModelPolicy,
  type SessionModelPolicyEntry,
} from './schema.js';
import {
  pickAdaptiveDefaultEffort,
  type ModelCapability,
  type ModelCatalogSnapshot,
} from './model-catalog.js';
import { loadConfig, updateModelDefaults, writeFileAtomic } from './store.js';

export type SessionPolicySource = 'session' | 'global-default' | 'builtin-default';

export interface LoadedSessionModelPolicy {
  policy: SessionModelPolicy;
  source: SessionPolicySource;
}

export interface SessionLockState {
  locked: boolean;
  activeCount: number;
  activeTaskIds: string[];
  reason?: string;
}

export interface SessionModelPolicyItemInput {
  modelKey?: string;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
}

export interface SessionModelPolicyUpdateInput {
  models: SessionModelPolicyItemInput[];
  defaultModelKey?: string;
}

function statSig(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return 'missing';
  }
}

export function getSessionPolicySignature(rootConversationId?: string, collabHome?: string): string {
  const paths = getCollabPaths(collabHome);
  const cfgSig = statSig(paths.configPath);
  if (!rootConversationId?.trim()) return `global|${cfgSig}`;
  try {
    const p = paths.sessionModelPolicyPath(rootConversationId.trim());
    return `${rootConversationId.trim()}|${statSig(p)}|${cfgSig}`;
  } catch {
    return `invalid|${cfgSig}`;
  }
}

function findCapabilityForEntry(
  item: { modelKey?: string; provider?: string; model?: string },
  catalog: ModelCatalogSnapshot,
): ModelCapability | undefined {
  const trimmedKey = item.modelKey?.trim();
  if (trimmedKey) {
    const parsed = parseModelKey(trimmedKey);
    if (parsed) {
      return catalog.models.find((m) => m.provider === parsed.provider && m.id === parsed.model);
    }
  }
  const prov = item.provider?.trim();
  const mod = item.model?.trim();
  if (prov && mod) {
    return catalog.models.find((m) => m.provider === prov && m.id === mod);
  }
  return undefined;
}

export function buildBuiltinDefaultPolicy(
  catalog: ModelCatalogSnapshot,
  config?: CollabConfig,
): SessionModelPolicy {
  const officialFlash = catalog.models.find(
    (m) => m.provider === DEEPSEEK_PROVIDER_ID && m.id === 'deepseek-flash',
  );
  const officialPro = catalog.models.find(
    (m) => m.provider === DEEPSEEK_PROVIDER_ID && m.id === 'deepseek-v4-pro',
  );

  const entries: SessionModelPolicyEntry[] = [];
  if (officialFlash) {
    entries.push({
      modelKey: officialFlash.modelKey,
      provider: officialFlash.provider,
      model: officialFlash.id,
      reasoningEffort: pickAdaptiveDefaultEffort(officialFlash, 'high') ?? 'high',
    });
  }
  if (officialPro) {
    entries.push({
      modelKey: officialPro.modelKey,
      provider: officialPro.provider,
      model: officialPro.id,
      reasoningEffort: pickAdaptiveDefaultEffort(officialPro, 'high') ?? 'high',
    });
  }

  if (entries.length === 0 && catalog.models.length > 0) {
    const first = catalog.models[0]!;
    const eff = pickAdaptiveDefaultEffort(first);
    entries.push({
      modelKey: first.modelKey,
      provider: first.provider,
      model: first.id,
      ...(eff ? { reasoningEffort: eff } : {}),
    });
  }

  // Respect legacy defaultProvider / defaultModel / defaultReasoningEffort if customized in config.json
  let defaultModelKey = entries[0]?.modelKey ?? formatModelKey(DEEPSEEK_PROVIDER_ID, 'deepseek-flash');
  if (config?.defaultProvider && config?.defaultModel) {
    const cfgKey = formatModelKey(config.defaultProvider, config.defaultModel);
    const existing = entries.find((e) => e.modelKey === cfgKey);
    if (existing) {
      defaultModelKey = cfgKey;
      const cap = catalog.models.find((m) => m.modelKey === cfgKey);
      if (cap && config.defaultReasoningEffort) {
        const eff = pickAdaptiveDefaultEffort(cap, config.defaultReasoningEffort);
        if (eff) existing.reasoningEffort = eff;
      }
    } else {
      const cap = catalog.models.find((m) => m.modelKey === cfgKey);
      if (cap) {
        const eff = pickAdaptiveDefaultEffort(cap, config.defaultReasoningEffort);
        entries.unshift({
          modelKey: cap.modelKey,
          provider: cap.provider,
          model: cap.id,
          ...(eff ? { reasoningEffort: eff } : {}),
        });
        defaultModelKey = cap.modelKey;
      }
    }
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    defaultModelKey,
    models: entries,
  };
}

/**
 * Load the effective Session Model Pool with fallback inheritance:
 *   1) `<collabHome>/sessions/<rootConversationId>/model-policy.json`
 *   2) `<collabHome>/config.json` -> `defaultModelPolicy`
 *   3) Built-in default (`deepseek-official/deepseek-flash (high)` + `deepseek-v4-pro (high)`)
 */
export function loadSessionModelPolicy(
  rootConversationId: string | undefined,
  catalog: ModelCatalogSnapshot,
  collabHome?: string,
): LoadedSessionModelPolicy {
  const config = loadConfig(collabHome);
  const paths = getCollabPaths(collabHome);

  if (rootConversationId?.trim()) {
    try {
      const policyPath = paths.sessionModelPolicyPath(rootConversationId.trim());
      if (fs.existsSync(policyPath)) {
        const parsed = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as Partial<SessionModelPolicy>;
        if (Array.isArray(parsed.models) && parsed.models.length > 0) {
          const validEntries: SessionModelPolicyEntry[] = [];
          const seen = new Set<string>();
          for (const item of parsed.models) {
            if (!item || typeof item !== 'object') continue;
            const prov = typeof item.provider === 'string' ? item.provider.trim() : '';
            const mod = typeof item.model === 'string' ? item.model.trim() : '';
            const key = typeof item.modelKey === 'string' && item.modelKey.trim()
              ? item.modelKey.trim()
              : prov && mod
                ? formatModelKey(prov, mod)
                : '';
            if (!key || seen.has(key)) continue;
            seen.add(key);
            const parsedKey = parseModelKey(key);
            const finalProv = prov || parsedKey?.provider || '';
            const finalMod = mod || parsedKey?.model || '';
            if (!finalProv || !finalMod) continue;
            validEntries.push({
              modelKey: formatModelKey(finalProv, finalMod),
              provider: finalProv,
              model: finalMod,
              ...(typeof item.reasoningEffort === 'string' && item.reasoningEffort
                ? { reasoningEffort: item.reasoningEffort as ReasoningEffort }
                : {}),
            });
          }
          if (validEntries.length > 0) {
            const rawDef = typeof parsed.defaultModelKey === 'string' ? parsed.defaultModelKey.trim() : '';
            const defaultModelKey = validEntries.some((e) => e.modelKey === rawDef)
              ? rawDef
              : validEntries[0]!.modelKey;
            return {
              source: 'session',
              policy: {
                version: 1,
                updatedAt: typeof parsed.updatedAt === 'string' && parsed.updatedAt ? parsed.updatedAt : fs.statSync(policyPath).mtime.toISOString(),
                defaultModelKey,
                models: validEntries,
              },
            };
          }
        }
      }
    } catch {
      // Ignore corrupt session policy and inherit global/builtin default
    }
  }

  if (config.defaultModelPolicy && config.defaultModelPolicy.models.length > 0) {
    return {
      source: 'global-default',
      policy: structuredClone(config.defaultModelPolicy),
    };
  }

  return {
    source: 'builtin-default',
    policy: buildBuiltinDefaultPolicy(catalog, config),
  };
}

/**
 * Strictly validate an incoming model-pool selection against the live multi-channel catalog:
 * - requires >= 1 enabled model
 * - every enabled model MUST exist in `catalog.models` AND have `keyStatus === 'ready'`
 * - reasoningEffort MUST be legal for that specific model (or defaulted via `pickAdaptiveDefaultEffort`)
 */
export function validateSessionModelPolicyInput(
  input: SessionModelPolicyUpdateInput,
  catalog: ModelCatalogSnapshot,
): SessionModelPolicy {
  if (!Array.isArray(input.models) || input.models.length === 0) {
    throw new Error('Select at least 1 available model in the Session model pool.');
  }

  const seen = new Set<string>();
  const validated: SessionModelPolicyEntry[] = [];

  for (const item of input.models) {
    const cap = findCapabilityForEntry(item, catalog);
    if (!cap) {
      const ref = item.modelKey?.trim() || formatModelKey(item.provider ?? '', item.model ?? '');
      throw new Error(`Unknown model "${ref}" in discovered DSH channels.`);
    }
    if (seen.has(cap.modelKey)) continue;
    seen.add(cap.modelKey);

    if (cap.keyStatus !== 'ready') {
      const hint = cap.apiKeyEnv ? ` (${cap.apiKeyEnv})` : '';
      throw new Error(
        `Model "${cap.modelKey}" cannot be enabled because its provider credential${hint} is missing. Configure the key in DSH first.`,
      );
    }

    const rawEffort = typeof item.reasoningEffort === 'string' ? item.reasoningEffort.trim() : '';
    const supported = cap.reasoning.efforts.map((e) => e.id);
    let resolvedEffort: ReasoningEffort | undefined;
    if (rawEffort) {
      if (!(supported as string[]).includes(rawEffort)) {
        throw new Error(
          `Unsupported reasoningEffort "${rawEffort}" for ${cap.modelKey}. Supported values: ${supported.join(', ')}.`,
        );
      }
      resolvedEffort = rawEffort as ReasoningEffort;
    } else {
      resolvedEffort = pickAdaptiveDefaultEffort(cap) ?? (cap.supportsReasoning ? undefined : 'off');
    }

    validated.push({
      modelKey: cap.modelKey,
      provider: cap.provider,
      model: cap.id,
      ...(resolvedEffort ? { reasoningEffort: resolvedEffort } : {}),
    });
  }

  if (validated.length === 0) {
    throw new Error('Select at least 1 available model in the Session model pool.');
  }

  const requestedDefault = input.defaultModelKey?.trim();
  if (requestedDefault && !validated.some((e) => e.modelKey === requestedDefault)) {
    throw new Error(
      `defaultModelKey "${requestedDefault}" must be one of the enabled models (${validated.map((e) => e.modelKey).join(', ')}).`,
    );
  }
  const defaultModelKey = requestedDefault || validated[0]!.modelKey;

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    defaultModelKey,
    models: validated,
  };
}

export async function saveSessionModelPolicy(
  rootConversationId: string,
  policy: SessionModelPolicy,
  collabHome?: string,
): Promise<SessionModelPolicy> {
  const trimmed = rootConversationId.trim();
  if (!trimmed) {
    throw new Error('rootConversationId is required to save a session model policy.');
  }
  const paths = getCollabPaths(collabHome);
  const next: SessionModelPolicy = {
    ...structuredClone(policy),
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  await writeFileAtomic(paths.sessionModelPolicyPath(trimmed), JSON.stringify(next, null, 2) + '\n');
  return next;
}

export async function saveGlobalDefaultModelPolicy(
  policy: SessionModelPolicy,
  collabHome?: string,
): Promise<CollabConfig> {
  const next: SessionModelPolicy = {
    ...structuredClone(policy),
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  return updateModelDefaults({ defaultModelPolicy: next }, collabHome);
}

/**
 * Evaluate whether modifying the Session model pool is locked because one or more runs
 * in the root conversation lineage are actively running or awaiting interaction.
 */
export function evaluateSessionLockState(
  lineageIds: readonly string[],
  runs: readonly RunIndexEntry[],
): SessionLockState {
  const lineageSet = new Set(lineageIds.map((id) => id.trim()).filter(Boolean));
  if (lineageSet.size === 0) {
    return { locked: false, activeCount: 0, activeTaskIds: [] };
  }

  const lockingSet = new Set(LOCKING_RUN_STATUSES);
  const activeTaskIds: string[] = [];

  for (const run of runs) {
    if (!lockingSet.has(run.status)) continue;
    const belongsToLineage =
      (run.rootConversationId && lineageSet.has(run.rootConversationId)) ||
      (run.agyConversationId && lineageSet.has(run.agyConversationId)) ||
      (run.parentConversationId && lineageSet.has(run.parentConversationId));
    if (belongsToLineage) {
      activeTaskIds.push(run.taskId);
    }
  }

  if (activeTaskIds.length > 0) {
    return {
      locked: true,
      activeCount: activeTaskIds.length,
      activeTaskIds,
      reason: '有任务运行中，完成后可修改',
    };
  }
  return { locked: false, activeCount: 0, activeTaskIds: [] };
}
