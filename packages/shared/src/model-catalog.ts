import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkProviderKeyStatus,
  loadYamlSafe,
  resolveEffectiveApiKeyEnv,
  resolveUserDshHome,
} from './credentials.js';
import {
  DEEPSEEK_MODEL_IDS,
  DEEPSEEK_PROVIDER_ID,
  DEEPSEEK_REASONING_EFFORTS,
  RECOMMENDED_REASONING_EFFORTS,
  STANDARD_REASONING_EFFORTS,
  formatModelKey,
  parseModelKey,
  type DeepSeekModelId,
  type KeyStatus,
  type ModelProviderSource,
  type ReasoningEffort,
  type SessionModelPolicy,
} from './schema.js';
import { locateDshPackageRoot } from './dsh-locate.js';
import { loadConfig } from './store.js';

export interface ReasoningEffortOption {
  id: ReasoningEffort;
  name: string;
  description: string;
}

export interface DeepSeekImageLimits {
  imageMaxBytes?: number;
  maxImagesPerRequest: number;
  maxRequestFilesBytes: number;
  maxInlineRequestImageBytes: number;
}

export interface ModelCapability {
  provider: string;
  providerDisplayName: string;
  modelKey: string;
  id: string;
  name: string;
  description: string;
  api: string;
  baseURL: string;
  source: ModelProviderSource;
  apiKeyEnv?: string;
  keyStatus: KeyStatus;
  contextWindow: number;
  defaultMaxTokens: number;
  inputModalities: string[];
  supportsMultimodal: boolean;
  supportsReasoning: boolean;
  imageLimits?: DeepSeekImageLimits;
  protocolCapabilities: {
    systemPromptUpdate?: string;
    toolUpdate?: string;
  };
  reasoning: {
    efforts: ReasoningEffortOption[];
    defaultEffort: ReasoningEffort;
    recommendedEfforts: readonly ReasoningEffort[];
  };
  usageGuidance: string;
}

export type DeepSeekModelCapability = ModelCapability;

export interface ProviderCatalogGroup {
  provider: string;
  displayName: string;
  source: ModelProviderSource;
  api?: string;
  baseURL?: string;
  apiKeyEnv?: string;
  keyStatus: KeyStatus;
  models: ModelCapability[];
}

export interface ModelCatalogSnapshot {
  provider: string;
  source: 'dsh-provider' | 'fallback';
  providerModulePath?: string;
  baseURL: string;
  defaultContextWindow: number;
  defaultMaxTokens: number;
  recommendedEfforts: readonly ReasoningEffort[];
  defaults: {
    provider: string;
    model: string;
    modelKey: string;
    reasoningEffort?: ReasoningEffort;
  };
  providers: ProviderCatalogGroup[];
  models: ModelCapability[];
}

export type DeepSeekCatalogSnapshot = ModelCatalogSnapshot;

export interface ResolvedModelSelection {
  provider: string;
  model: string;
  modelKey: string;
  reasoningEffort?: ReasoningEffort;
  wireReasoningEffort?: ReasoningEffort;
  apiKeyEnv?: string;
  capability: ModelCapability;
}

export type ResolvedDeepSeekSelection = ResolvedModelSelection;

interface RawResolvedEffort {
  id?: string;
  name?: string;
  description?: string;
}

interface RawResolvedModel {
  provider?: string;
  id?: string;
  name?: string;
  description?: string;
  inputModalities?: string[];
  context?: { contextWindow?: number };
  defaultMaxTokens?: number;
  systemPromptUpdate?: string;
  toolUpdate?: string;
  reasoning?: {
    efforts?: RawResolvedEffort[];
    defaultEffort?: string;
  };
}

interface RawCatalogEntry {
  id?: string;
  name?: string;
  description?: string;
  contextWindow?: number;
  maxTokens?: number;
  inputModalities?: string[];
  imageMaxBytes?: number;
  systemPromptUpdate?: string;
  toolUpdate?: string;
}

interface RawAdapterOptions {
  baseURL?: string;
  maxTokens?: number;
  defaultContextWindow?: number;
  models?: RawCatalogEntry[];
  maxRequestFilesBytes?: number;
  maxInlineRequestImageBytes?: number;
  maxImagesPerRequest?: number;
}

interface RawDeepSeekProviderModule {
  resolveAdapterOptions?: (cfg: Record<string, unknown>) => RawAdapterOptions;
  DeepSeekAdapter?: new (deps: {
    options: () => RawAdapterOptions;
    resolveAuth?: () => Promise<undefined>;
    resolveUserId?: () => string;
    prepareExtensions?: () => Promise<{ fields: Record<string, unknown> }>;
  }) => {
    resolveModel?: (provider: string, model: string) => Promise<RawResolvedModel>;
  };
}

interface RawBuiltinPiAiModel {
  id: string;
  name?: string;
  api?: string;
  provider?: string;
  baseUrl?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  thinkingLevelMap?: Partial<Record<string, string | null>>;
}

interface RawBuiltinPiAiProvider {
  id: string;
  name?: string;
  baseUrl?: string;
}

interface RawPiAiProvidersAllModule {
  builtinProviders?: () => RawBuiltinPiAiProvider[];
  getBuiltinModels?: (provider: string) => RawBuiltinPiAiModel[];
}

const DEFAULT_BASE_URL = 'https://api.deepseek.com/anthropic';
const DEFAULT_CONTEXT_WIN = 1_048_576;
const DEFAULT_MAX_OUT_TOKENS = 256_000;
const PI_AI_DEFAULT_CONTEXT_WIN = 1_000_000;
const PI_AI_DEFAULT_MAX_OUT = 128_000;
const PROVIDER_CACHE_TTL_MS = 60_000;

const EFFORT_DESCRIPTIONS: Record<ReasoningEffort, string> = {
  off: 'Use for simple tasks that do not need reasoning.',
  minimal: 'Very light reasoning budget.',
  low: 'Prefer for routine or latency-sensitive tasks.',
  medium: 'Moderate reasoning depth.',
  high: 'The default balance for most tasks.',
  xhigh: 'Extended high reasoning depth.',
  max: 'Reserve for the hardest quality-first tasks.',
};

const EFFORT_ADAPTIVE_PREFERENCE: readonly ReasoningEffort[] = [
  'high',
  'medium',
  'max',
  'xhigh',
  'low',
  'minimal',
  'off',
];

const FALLBACK_EFFORTS: ReasoningEffortOption[] = [
  { id: 'off', name: 'Off', description: EFFORT_DESCRIPTIONS.off },
  { id: 'low', name: 'Low', description: EFFORT_DESCRIPTIONS.low },
  { id: 'high', name: 'High', description: EFFORT_DESCRIPTIONS.high },
  { id: 'max', name: 'Max', description: EFFORT_DESCRIPTIONS.max },
];

const MODEL_GUIDANCE: Record<DeepSeekModelId, string> = {
  'deepseek-flash':
    'Default fast, economical workhorse (1M context, 256K max output, multimodal text+image). Prefer high effort by default, max for tricky bugs.',
  'deepseek-v4-pro':
    'Stronger agentic coding, knowledge, and difficult reasoning (1M context, 256K max output, text-only). Prefer high or max for hard architectural tasks.',
};

const FALLBACK_DEEPSEEK_MODELS: Record<DeepSeekModelId, Omit<ModelCapability, 'keyStatus'>> = {
  'deepseek-flash': {
    provider: DEEPSEEK_PROVIDER_ID,
    providerDisplayName: 'DeepSeek Official',
    modelKey: formatModelKey(DEEPSEEK_PROVIDER_ID, 'deepseek-flash'),
    id: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash',
    description: 'Fast, low-cost DeepSeek model with 1M context and multimodal image support.',
    api: 'deepseek-anthropic',
    baseURL: DEFAULT_BASE_URL,
    source: 'deepseek-official',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    contextWindow: DEFAULT_CONTEXT_WIN,
    defaultMaxTokens: DEFAULT_MAX_OUT_TOKENS,
    inputModalities: ['text', 'image'],
    supportsMultimodal: true,
    supportsReasoning: true,
    imageLimits: {
      imageMaxBytes: 2_097_152,
      maxImagesPerRequest: 600,
      maxRequestFilesBytes: 134_217_728,
      maxInlineRequestImageBytes: 20_971_520,
    },
    protocolCapabilities: {
      systemPromptUpdate: 'in-history',
      toolUpdate: 'addition-only',
    },
    reasoning: {
      efforts: FALLBACK_EFFORTS,
      defaultEffort: 'high',
      recommendedEfforts: RECOMMENDED_REASONING_EFFORTS,
    },
    usageGuidance: MODEL_GUIDANCE['deepseek-flash'],
  },
  'deepseek-v4-pro': {
    provider: DEEPSEEK_PROVIDER_ID,
    providerDisplayName: 'DeepSeek Official',
    modelKey: formatModelKey(DEEPSEEK_PROVIDER_ID, 'deepseek-v4-pro'),
    id: 'deepseek-v4-pro',
    name: 'DeepSeek-V4-Pro',
    description:
      'Stronger agentic coding, knowledge, and difficult reasoning; suited to complex or quality-critical tasks at higher cost.',
    api: 'deepseek-anthropic',
    baseURL: DEFAULT_BASE_URL,
    source: 'deepseek-official',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    contextWindow: DEFAULT_CONTEXT_WIN,
    defaultMaxTokens: DEFAULT_MAX_OUT_TOKENS,
    inputModalities: ['text'],
    supportsMultimodal: false,
    supportsReasoning: true,
    protocolCapabilities: {},
    reasoning: {
      efforts: FALLBACK_EFFORTS,
      defaultEffort: 'high',
      recommendedEfforts: RECOMMENDED_REASONING_EFFORTS,
    },
    usageGuidance: MODEL_GUIDANCE['deepseek-v4-pro'],
  },
};

interface CachedOfficialCatalog {
  cacheKey: string;
  loadedAt: number;
  source: 'dsh-provider' | 'fallback';
  providerModulePath?: string;
  baseURL: string;
  defaultContextWindow: number;
  defaultMaxTokens: number;
  models: Array<Omit<ModelCapability, 'keyStatus'>>;
}

let cachedOfficialCatalog: CachedOfficialCatalog | undefined;
let cachedBuiltinPiAi: { key: string; mod: RawPiAiProvidersAllModule | null } | undefined;

const dynamicRequire = createRequire(import.meta.url);

function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && (STANDARD_REASONING_EFFORTS as readonly string[]).includes(value);
}

function isDeepSeekReasoningEffort(value: unknown): value is (typeof DEEPSEEK_REASONING_EFFORTS)[number] {
  return typeof value === 'string' && (DEEPSEEK_REASONING_EFFORTS as readonly string[]).includes(value);
}

function makeEffortOption(id: ReasoningEffort, name?: string, description?: string): ReasoningEffortOption {
  return {
    id,
    name: typeof name === 'string' && name ? name : id.charAt(0).toUpperCase() + id.slice(1),
    description: typeof description === 'string' && description ? description : EFFORT_DESCRIPTIONS[id] ?? '',
  };
}

/**
 * Pick the optimal default thinking effort for a model:
 * - Non-reasoning models (only `['off']`): returns `undefined` (omit on wire to avoid gateway errors).
 * - Reasoning models: prefers `preferred` if supported, else closest supported level to `high`.
 */
export function pickAdaptiveDefaultEffort(
  capability: ModelCapability,
  preferred?: ReasoningEffort | string,
): ReasoningEffort | undefined {
  if (!capability.supportsReasoning) return undefined;
  const supported = capability.reasoning.efforts.map((e) => e.id);
  if (supported.length === 0) return undefined;
  const prefTrim = typeof preferred === 'string' ? preferred.trim() : '';
  if (isReasoningEffort(prefTrim) && supported.includes(prefTrim)) {
    return prefTrim;
  }
  for (const candidate of EFFORT_ADAPTIVE_PREFERENCE) {
    if (supported.includes(candidate)) return candidate;
  }
  return supported[0];
}

function deriveDshRootFromDeepSeekProvider(providerModulePath?: string): string | undefined {
  if (!providerModulePath) return undefined;
  const normalized = path.resolve(providerModulePath);
  const marker = `${path.sep}@deepseek-ai${path.sep}dsh`;
  const idx = normalized.toLowerCase().lastIndexOf(marker);
  if (idx < 0) return undefined;
  return normalized.slice(0, idx + marker.length);
}

/**
 * Derive `@deepseek-ai/dsh-llm-deepseek/lib/index.js` from an optional `dsh` binary path or installed npm root.
 */
export function locateDshDeepSeekProviderModule(): string | undefined {
  const explicit = process.env.AGY_DSH_DEEPSEEK_PROVIDER_PATH?.trim();
  if (explicit) {
    if (explicit.toLowerCase() === 'none') return undefined;
    return fs.existsSync(explicit) ? explicit : undefined;
  }

  const candidates: string[] = [];
  const sdkCmd = process.env.AGY_DSH_SDK_COMMAND?.trim();
  if (sdkCmd) {
    let binPath = sdkCmd;
    if (sdkCmd.startsWith('[')) {
      try {
        const parsed = JSON.parse(sdkCmd) as string[];
        binPath = parsed.find((p) => typeof p === 'string' && p.includes('dsh')) ?? '';
      } catch {
        binPath = '';
      }
    }
    if (binPath) {
      const normalized = path.resolve(binPath);
      const idx = normalized.toLowerCase().lastIndexOf(`${path.sep}@deepseek-ai${path.sep}dsh`);
      if (idx >= 0) {
        const dshRoot = normalized.slice(0, idx + `@deepseek-ai${path.sep}dsh`.length + 1);
        candidates.push(path.join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-llm-deepseek', 'lib', 'index.js'));
      }
    }
  }

  const detectedRoot = locateDshPackageRoot();
  if (detectedRoot) {
    candidates.push(path.join(detectedRoot, 'node_modules', '@deepseek-ai', 'dsh-llm-deepseek', 'lib', 'index.js'));
  }
  candidates.push(
    path.join(
      path.dirname(process.execPath),
      'node_modules',
      '@deepseek-ai',
      'dsh',
      'node_modules',
      '@deepseek-ai',
      'dsh-llm-deepseek',
      'lib',
      'index.js',
    ),
  );
  if (process.env.APPDATA) {
    candidates.push(
      path.join(
        process.env.APPDATA,
        'npm',
        'node_modules',
        '@deepseek-ai',
        'dsh',
        'node_modules',
        '@deepseek-ai',
        'dsh-llm-deepseek',
        'lib',
        'index.js',
      ),
    );
  }

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore invalid path
    }
  }
  return undefined;
}

export function locatePiAiProvidersAllModule(officialProviderPath?: string): string | undefined {
  const explicit = process.env.AGY_DSH_PI_AI_PROVIDER_PATH?.trim();
  if (explicit) {
    if (explicit.toLowerCase() === 'none') return undefined;
    return fs.existsSync(explicit) ? explicit : undefined;
  }

  const dshRoot = deriveDshRootFromDeepSeekProvider(officialProviderPath ?? locateDshDeepSeekProviderModule());
  const candidates: string[] = [];
  if (dshRoot) {
    candidates.push(
      path.join(dshRoot, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'all.js'),
    );
  }
  const detectedRoot = locateDshPackageRoot();
  if (detectedRoot) {
    candidates.push(path.join(detectedRoot, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'all.js'));
  }
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return undefined;
}

async function importExternalModule<T>(modulePath: string): Promise<T> {
  const runtimeTarget = modulePath;
  try {
    return dynamicRequire(runtimeTarget) as T;
  } catch {
    return (await import(pathToFileURL(runtimeTarget).href)) as T;
  }
}

async function loadBuiltinPiAiModule(officialProviderPath?: string): Promise<RawPiAiProvidersAllModule | null> {
  const modPath = locatePiAiProvidersAllModule(officialProviderPath);
  const key = modPath ?? 'none';
  if (cachedBuiltinPiAi && cachedBuiltinPiAi.key === key) {
    return cachedBuiltinPiAi.mod;
  }
  if (!modPath) {
    cachedBuiltinPiAi = { key, mod: null };
    return null;
  }
  try {
    const mod = await importExternalModule<RawPiAiProvidersAllModule>(modPath);
    cachedBuiltinPiAi = { key, mod };
    return mod;
  } catch {
    cachedBuiltinPiAi = { key, mod: null };
    return null;
  }
}

async function readOfficialCatalogRaw(refresh?: boolean): Promise<CachedOfficialCatalog> {
  const modulePath = locateDshDeepSeekProviderModule();
  const cacheKey = modulePath ?? 'none';

  if (
    !refresh &&
    cachedOfficialCatalog &&
    cachedOfficialCatalog.cacheKey === cacheKey &&
    Date.now() - cachedOfficialCatalog.loadedAt < PROVIDER_CACHE_TTL_MS
  ) {
    return cachedOfficialCatalog;
  }

  if (modulePath) {
    try {
      const mod = await importExternalModule<RawDeepSeekProviderModule>(modulePath);
      if (typeof mod.resolveAdapterOptions === 'function' && typeof mod.DeepSeekAdapter === 'function') {
        const opts = mod.resolveAdapterOptions({});
        const adapter = new mod.DeepSeekAdapter({
          options: () => opts,
          resolveAuth: async () => undefined,
          resolveUserId: () => 'agy-dsh-collab-catalog',
          prepareExtensions: async () => ({ fields: {} }),
        });
        const rawEntries = new Map<string, RawCatalogEntry>();
        for (const item of opts.models ?? []) {
          if (item?.id) rawEntries.set(item.id, item);
        }

        const baseURL = typeof opts.baseURL === 'string' && opts.baseURL ? opts.baseURL : DEFAULT_BASE_URL;
        const models: Array<Omit<ModelCapability, 'keyStatus'>> = [];

        for (const id of DEEPSEEK_MODEL_IDS) {
          const fb = FALLBACK_DEEPSEEK_MODELS[id];
          const resolved =
            typeof adapter.resolveModel === 'function'
              ? await adapter.resolveModel(DEEPSEEK_PROVIDER_ID, id)
              : undefined;
          const rawEntry = rawEntries.get(id);

          const inputModalities =
            Array.isArray(resolved?.inputModalities) && resolved.inputModalities.length > 0
              ? [...resolved.inputModalities]
              : Array.isArray(rawEntry?.inputModalities) && rawEntry.inputModalities.length > 0
                ? [...rawEntry.inputModalities]
                : [...fb.inputModalities];
          const supportsMultimodal = inputModalities.includes('image');

          const rawEfforts = Array.isArray(resolved?.reasoning?.efforts)
            ? resolved.reasoning.efforts
                .filter((e): e is { id: ReasoningEffort; name?: string; description?: string } =>
                  isDeepSeekReasoningEffort(e?.id),
                )
                .map((e) => makeEffortOption(e.id, e.name, e.description))
            : [];

          const efforts = rawEfforts.length > 0 ? rawEfforts : fb.reasoning.efforts.map((e) => ({ ...e }));
          const rawDefEffort = resolved?.reasoning?.defaultEffort;
          const defaultEffort: ReasoningEffort = isReasoningEffort(rawDefEffort) ? rawDefEffort : 'high';

          const contextWindow =
            typeof resolved?.context?.contextWindow === 'number' && resolved.context.contextWindow > 0
              ? resolved.context.contextWindow
              : typeof rawEntry?.contextWindow === 'number' && rawEntry.contextWindow > 0
                ? rawEntry.contextWindow
                : fb.contextWindow;

          const defaultMaxTokens =
            typeof resolved?.defaultMaxTokens === 'number' && resolved.defaultMaxTokens > 0
              ? resolved.defaultMaxTokens
              : typeof rawEntry?.maxTokens === 'number' && rawEntry.maxTokens > 0
                ? rawEntry.maxTokens
                : typeof opts.maxTokens === 'number' && opts.maxTokens > 0
                  ? opts.maxTokens
                  : fb.defaultMaxTokens;

          const systemPromptUpdate = resolved?.systemPromptUpdate ?? rawEntry?.systemPromptUpdate;
          const toolUpdate = resolved?.toolUpdate ?? rawEntry?.toolUpdate;

          models.push({
            provider: DEEPSEEK_PROVIDER_ID,
            providerDisplayName: 'DeepSeek Official',
            modelKey: formatModelKey(DEEPSEEK_PROVIDER_ID, id),
            id,
            name: resolved?.name || rawEntry?.name || fb.name,
            description: resolved?.description || rawEntry?.description || fb.description,
            api: 'deepseek-anthropic',
            baseURL,
            source: 'deepseek-official',
            apiKeyEnv: 'DEEPSEEK_API_KEY',
            contextWindow,
            defaultMaxTokens,
            inputModalities,
            supportsMultimodal,
            supportsReasoning: true,
            ...(supportsMultimodal
              ? {
                  imageLimits: {
                    ...(typeof rawEntry?.imageMaxBytes === 'number'
                      ? { imageMaxBytes: rawEntry.imageMaxBytes }
                      : fb.imageLimits?.imageMaxBytes
                        ? { imageMaxBytes: fb.imageLimits.imageMaxBytes }
                        : {}),
                    maxImagesPerRequest:
                      typeof opts.maxImagesPerRequest === 'number'
                        ? opts.maxImagesPerRequest
                        : fb.imageLimits?.maxImagesPerRequest ?? 600,
                    maxRequestFilesBytes:
                      typeof opts.maxRequestFilesBytes === 'number'
                        ? opts.maxRequestFilesBytes
                        : fb.imageLimits?.maxRequestFilesBytes ?? 134_217_728,
                    maxInlineRequestImageBytes:
                      typeof opts.maxInlineRequestImageBytes === 'number'
                        ? opts.maxInlineRequestImageBytes
                        : fb.imageLimits?.maxInlineRequestImageBytes ?? 20_971_520,
                  },
                }
              : {}),
            protocolCapabilities: {
              ...(systemPromptUpdate ? { systemPromptUpdate } : {}),
              ...(toolUpdate ? { toolUpdate } : {}),
            },
            reasoning: {
              efforts,
              defaultEffort,
              recommendedEfforts: RECOMMENDED_REASONING_EFFORTS,
            },
            usageGuidance: MODEL_GUIDANCE[id],
          });
        }

        const fresh: CachedOfficialCatalog = {
          cacheKey,
          loadedAt: Date.now(),
          source: 'dsh-provider',
          providerModulePath: modulePath,
          baseURL,
          defaultContextWindow:
            typeof opts.defaultContextWindow === 'number' && opts.defaultContextWindow > 0
              ? opts.defaultContextWindow
              : DEFAULT_CONTEXT_WIN,
          defaultMaxTokens:
            typeof opts.maxTokens === 'number' && opts.maxTokens > 0 ? opts.maxTokens : DEFAULT_MAX_OUT_TOKENS,
          models,
        };
        cachedOfficialCatalog = fresh;
        return fresh;
      }
    } catch {
      // Fallback cleanly below
    }
  }

  const fallback: CachedOfficialCatalog = {
    cacheKey,
    loadedAt: Date.now(),
    source: 'fallback',
    baseURL: DEFAULT_BASE_URL,
    defaultContextWindow: DEFAULT_CONTEXT_WIN,
    defaultMaxTokens: DEFAULT_MAX_OUT_TOKENS,
    models: DEEPSEEK_MODEL_IDS.map((id) => structuredClone(FALLBACK_DEEPSEEK_MODELS[id])),
  };
  cachedOfficialCatalog = fallback;
  return fallback;
}

const SECRET_FIELD_KEYS = new Set(['apikey', 'api_key', 'secret', 'token', 'bearer', 'password']);

/**
 * Deep-clone a `llm-pi-ai` provider configuration while stripping any accidental secret fields
 * so patches written to `<AGY_DSH_COLLAB_HOME>/patches/` NEVER persist credential literals.
 */
export function sanitizeProviderProfileForPatch(raw: Record<string, unknown>): Record<string, unknown> {
  const visit = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(visit);
    if (!val || typeof val !== 'object') return val;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SECRET_FIELD_KEYS.has(k.toLowerCase())) continue;
      if (v === undefined) continue;
      out[k] = visit(v);
    }
    return out;
  };
  return visit(raw) as Record<string, unknown>;
}

interface RawPiAiProviderEntry {
  source: ModelProviderSource;
  profile: Record<string, unknown>;
}

function extractPiAiProvidersFromPatchFile(filePath: string): Record<string, Record<string, unknown>> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = loadYamlSafe(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed)) return {};
    const providers: Record<string, Record<string, unknown>> = {};

    const collectRow = (entry: unknown): void => {
      if (!entry || typeof entry !== 'object') return;
      const obj = entry as { id?: unknown; name?: unknown; config?: unknown; insert?: unknown };
      if (Array.isArray(obj.insert)) {
        for (const inserted of obj.insert) {
          collectRow(inserted);
        }
      }
      if (obj.id === 'llm-pi-ai' || obj.name === '@deepseek-ai/dsh-llm-pi-ai') {
        const cfg = obj.config;
        if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
          const rawProv = (cfg as { providers?: unknown }).providers;
          if (rawProv && typeof rawProv === 'object' && !Array.isArray(rawProv)) {
            for (const [key, val] of Object.entries(rawProv as Record<string, unknown>)) {
              if (!key.trim() || !val || typeof val !== 'object' || Array.isArray(val)) continue;
              providers[key.trim()] = sanitizeProviderProfileForPatch(val as Record<string, unknown>);
            }
          }
        }
      } else if (obj.name === '@deepseek-ai/dsh-llm-pi-ai/provider') {
        const cfg = obj.config;
        if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
          const { provider: rawProvider, ...rest } = cfg as Record<string, unknown>;
          const providerId = typeof rawProvider === 'string' ? rawProvider.trim() : '';
          if (providerId) {
            providers[providerId] = sanitizeProviderProfileForPatch(rest);
          }
        }
      }
    };

    for (const entry of parsed) {
      collectRow(entry);
    }
    return providers;
  } catch {
    return {};
  }
}

export function locateCordisPatchFiles(userDshHome?: string): Array<{ path: string; source: ModelProviderSource }> {
  const home = resolveUserDshHome(userDshHome);
  return [
    { path: path.join(home, 'profiles', 'desktop', 'cordis.patch.yml'), source: 'dsh-desktop-patch' },
    { path: path.join(home, 'profiles', 'web', 'cordis.patch.yml'), source: 'dsh-web-patch' },
  ];
}

function collectDiscoveredPiAiProviders(options: {
  collabHome?: string;
  userDshHome?: string;
}): Map<string, RawPiAiProviderEntry> {
  const map = new Map<string, RawPiAiProviderEntry>();

  for (const srcFile of locateCordisPatchFiles(options.userDshHome)) {
    const found = extractPiAiProvidersFromPatchFile(srcFile.path);
    for (const [providerId, profile] of Object.entries(found)) {
      if (providerId === DEEPSEEK_PROVIDER_ID) continue;
      map.set(providerId, { source: srcFile.source, profile });
    }
  }

  const config = loadConfig(options.collabHome);
  if (config.customProviders && typeof config.customProviders === 'object') {
    for (const [providerId, rawProfile] of Object.entries(config.customProviders)) {
      const trimmed = providerId.trim();
      if (!trimmed || trimmed === DEEPSEEK_PROVIDER_ID) continue;
      if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) continue;
      map.set(trimmed, {
        source: 'collab-config',
        profile: sanitizeProviderProfileForPatch(rawProfile),
      });
    }
  }

  return map;
}

function resolvePiAiEntryReasoning(
  rawEfforts: unknown,
  builtinModel?: RawBuiltinPiAiModel,
): { supportsReasoning: boolean; efforts: ReasoningEffortOption[]; defaultEffort: ReasoningEffort } {
  if (rawEfforts === false) {
    return {
      supportsReasoning: false,
      efforts: [makeEffortOption('off')],
      defaultEffort: 'off',
    };
  }

  if (rawEfforts && typeof rawEfforts === 'object' && !Array.isArray(rawEfforts)) {
    const dict = rawEfforts as Record<string, unknown>;
    const efforts: ReasoningEffortOption[] = [];
    for (const level of STANDARD_REASONING_EFFORTS) {
      if (!Object.prototype.hasOwnProperty.call(dict, level)) continue;
      const wire = dict[level];
      if (level === 'off') {
        if (wire === null || typeof wire === 'string') {
          efforts.push(makeEffortOption('off'));
        }
      } else if (typeof wire === 'string' && wire.length > 0) {
        efforts.push(makeEffortOption(level));
      }
    }
    const supportsReasoning = efforts.some((e) => e.id !== 'off');
    if (!supportsReasoning) {
      return { supportsReasoning: false, efforts: [makeEffortOption('off')], defaultEffort: 'off' };
    }
    const preferred =
      EFFORT_ADAPTIVE_PREFERENCE.find((lvl) => efforts.some((e) => e.id === lvl)) ?? efforts[0]!.id;
    return { supportsReasoning: true, efforts, defaultEffort: preferred };
  }

  // Inherit from builtin pi-ai catalog model when present
  if (builtinModel) {
    if (!builtinModel.reasoning) {
      return { supportsReasoning: false, efforts: [makeEffortOption('off')], defaultEffort: 'off' };
    }
    const map = builtinModel.thinkingLevelMap ?? {};
    const levels = STANDARD_REASONING_EFFORTS.filter((level) => {
      const mapped = map[level];
      if (mapped === null) return false;
      if (level === 'xhigh' || level === 'max') return mapped !== undefined;
      return true;
    });
    const efforts = levels.map((lvl) => makeEffortOption(lvl));
    const supportsReasoning = efforts.some((e) => e.id !== 'off');
    if (!supportsReasoning) {
      return { supportsReasoning: false, efforts: [makeEffortOption('off')], defaultEffort: 'off' };
    }
    const preferred =
      EFFORT_ADAPTIVE_PREFERENCE.find((lvl) => efforts.some((e) => e.id === lvl)) ?? efforts[0]!.id;
    return { supportsReasoning: true, efforts, defaultEffort: preferred };
  }

  // Hand-declared model without reasoningEfforts does not reason (`["off"]`)
  return {
    supportsReasoning: false,
    efforts: [makeEffortOption('off')],
    defaultEffort: 'off',
  };
}

/**
 * Load sanitized provider config (without any credentials) for writing `<AGY_DSH_COLLAB_HOME>/patches/provider-<id>.yml`.
 */
export function getSanitizedPiAiProviderConfig(
  providerId: string,
  options: { collabHome?: string; userDshHome?: string } = {},
): Record<string, unknown> | undefined {
  if (providerId === DEEPSEEK_PROVIDER_ID) return undefined;
  const discovered = collectDiscoveredPiAiProviders(options);
  return discovered.get(providerId)?.profile;
}

/**
 * Read all official + discovered third-party (`llm-pi-ai`) providers & models in read-only mode.
 * Never exposes secret values (`keyStatus` is strictly `'ready' | 'missing'`).
 */
export async function loadModelCatalog(
  options: { collabHome?: string; userDshHome?: string; refresh?: boolean; processEnv?: NodeJS.ProcessEnv } = {},
): Promise<ModelCatalogSnapshot> {
  const officialRaw = await readOfficialCatalogRaw(options.refresh);
  const builtinPiAi = await loadBuiltinPiAiModule(officialRaw.providerModulePath);
  const config = loadConfig(options.collabHome);
  const pEnv = options.processEnv ?? process.env;

  const providers: ProviderCatalogGroup[] = [];
  const allModels: ModelCapability[] = [];

  // 1. Official DeepSeek provider
  const officialKeyStatus = checkProviderKeyStatus({
    provider: DEEPSEEK_PROVIDER_ID,
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    baseURL: officialRaw.baseURL,
    userDshHome: options.userDshHome,
    processEnv: pEnv,
  });
  const officialModels: ModelCapability[] = officialRaw.models.map((m) => ({
    ...structuredClone(m),
    keyStatus: officialKeyStatus,
  }));
  providers.push({
    provider: DEEPSEEK_PROVIDER_ID,
    displayName: 'DeepSeek Official',
    source: 'deepseek-official',
    api: 'deepseek-anthropic',
    baseURL: officialRaw.baseURL,
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    keyStatus: officialKeyStatus,
    models: officialModels,
  });
  allModels.push(...officialModels);

  // 2. Discovered llm-pi-ai providers (desktop patch -> web patch -> collab config overrides)
  const builtinProvidersMap = new Map<string, RawBuiltinPiAiProvider>();
  if (typeof builtinPiAi?.builtinProviders === 'function') {
    try {
      for (const bp of builtinPiAi.builtinProviders()) {
        if (bp?.id) builtinProvidersMap.set(bp.id, bp);
      }
    } catch {
      // ignore builtin lookup failure
    }
  }

  const piAiProviders = collectDiscoveredPiAiProviders({
    collabHome: options.collabHome,
    userDshHome: options.userDshHome,
  });

  for (const [providerId, { source, profile }] of piAiProviders.entries()) {
    const builtinProv = builtinProvidersMap.get(providerId);
    const builtinModelsList: RawBuiltinPiAiModel[] =
      builtinProv && typeof builtinPiAi?.getBuiltinModels === 'function'
        ? (() => {
            try {
              return builtinPiAi.getBuiltinModels!(providerId) ?? [];
            } catch {
              return [];
            }
          })()
        : [];
    const builtinById = new Map<string, RawBuiltinPiAiModel>();
    for (const bm of builtinModelsList) {
      if (bm?.id) builtinById.set(bm.id, bm);
    }

    const displayName =
      typeof profile.displayName === 'string' && profile.displayName.trim()
        ? profile.displayName.trim()
        : builtinProv?.name || providerId;
    const explicitApiKeyEnv =
      typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv.trim() ? profile.apiKeyEnv.trim() : undefined;
    const effectiveApiKeyEnv = resolveEffectiveApiKeyEnv(providerId, explicitApiKeyEnv);
    const routeApi = typeof profile.api === 'string' && profile.api.trim() ? profile.api.trim() : undefined;
    const routeBaseUrl =
      typeof profile.baseURL === 'string' && profile.baseURL.trim()
        ? profile.baseURL.trim()
        : builtinProv?.baseUrl || '';
    const defaultCtx =
      typeof profile.defaultContextWindow === 'number' && profile.defaultContextWindow > 0
        ? profile.defaultContextWindow
        : PI_AI_DEFAULT_CONTEXT_WIN;
    const defaultMaxTokens =
      typeof profile.defaultMaxTokens === 'number' && profile.defaultMaxTokens > 0
        ? profile.defaultMaxTokens
        : PI_AI_DEFAULT_MAX_OUT;
    const defaultInput =
      Array.isArray(profile.defaultInput) && profile.defaultInput.length > 0
        ? profile.defaultInput.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : ['text'];

    const keyStatus = checkProviderKeyStatus({
      provider: providerId,
      apiKeyEnv: explicitApiKeyEnv,
      baseURL: routeBaseUrl,
      userDshHome: options.userDshHome,
      processEnv: pEnv,
    });

    const configuredModels = Array.isArray(profile.models)
      ? profile.models.filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      : [];
    const overrides =
      profile.modelOverrides && typeof profile.modelOverrides === 'object' && !Array.isArray(profile.modelOverrides)
        ? (profile.modelOverrides as Record<string, Record<string, unknown>>)
        : {};

    const entries: Array<Record<string, unknown>> =
      configuredModels.length > 0
        ? configuredModels
        : builtinModelsList.map((bm) => ({ id: bm.id, ...(overrides[bm.id] ?? {}) }));

    const provModels: ModelCapability[] = [];
    const seenIds = new Set<string>();
    for (const entry of entries) {
      const modelId = typeof entry.id === 'string' ? entry.id.trim() : '';
      if (!modelId || seenIds.has(modelId)) continue;
      seenIds.add(modelId);

      const builtin = builtinById.get(modelId);
      const api = routeApi || builtin?.api || 'openai-completions';
      const baseURL = routeBaseUrl || builtin?.baseUrl || '';
      const ctxWin =
        typeof entry.contextWindow === 'number' && entry.contextWindow > 0
          ? entry.contextWindow
          : typeof builtin?.contextWindow === 'number' && builtin.contextWindow > 0
            ? builtin.contextWindow
            : defaultCtx;
      const maxTok =
        typeof entry.maxTokens === 'number' && entry.maxTokens > 0
          ? entry.maxTokens
          : typeof builtin?.maxTokens === 'number' && builtin.maxTokens > 0
            ? builtin.maxTokens
            : defaultMaxTokens;
      const entryInput =
        Array.isArray(entry.input) && entry.input.length > 0
          ? entry.input.filter((x): x is string => typeof x === 'string' && x.length > 0)
          : undefined;
      const builtinInput =
        Array.isArray(builtin?.input) && builtin.input.length > 0
          ? builtin.input.filter((x): x is string => typeof x === 'string' && x.length > 0)
          : undefined;
      const inputModalities = entryInput ?? builtinInput ?? [...defaultInput];
      const supportsMultimodal = inputModalities.includes('image');

      const reasoningMeta = resolvePiAiEntryReasoning(entry.reasoningEfforts, builtin);
      const routeReasoning = isReasoningEffort(profile.reasoning) ? profile.reasoning : undefined;
      const defaultEffort =
        reasoningMeta.supportsReasoning &&
        routeReasoning &&
        reasoningMeta.efforts.some((e) => e.id === routeReasoning)
          ? routeReasoning
          : reasoningMeta.defaultEffort;

      const modelName =
        typeof entry.name === 'string' && entry.name.trim()
          ? entry.name.trim()
          : builtin?.name || modelId;

      const cap: ModelCapability = {
        provider: providerId,
        providerDisplayName: displayName,
        modelKey: formatModelKey(providerId, modelId),
        id: modelId,
        name: modelName,
        description: `${displayName} (${api})`,
        api,
        baseURL,
        source,
        ...(effectiveApiKeyEnv ? { apiKeyEnv: effectiveApiKeyEnv } : {}),
        keyStatus,
        contextWindow: ctxWin,
        defaultMaxTokens: maxTok,
        inputModalities,
        supportsMultimodal,
        supportsReasoning: reasoningMeta.supportsReasoning,
        protocolCapabilities: {},
        reasoning: {
          efforts: reasoningMeta.efforts,
          defaultEffort,
          recommendedEfforts: reasoningMeta.supportsReasoning ? RECOMMENDED_REASONING_EFFORTS : ['off'],
        },
        usageGuidance: `${displayName} model "${modelId}" via ${api}${supportsMultimodal ? ', multimodal text+image' : ', text-only'}.`,
      };
      provModels.push(cap);
    }

    if (provModels.length > 0) {
      providers.push({
        provider: providerId,
        displayName,
        source,
        api: routeApi ?? provModels[0]?.api,
        baseURL: routeBaseUrl || provModels[0]?.baseURL,
        ...(effectiveApiKeyEnv ? { apiKeyEnv: effectiveApiKeyEnv } : {}),
        keyStatus,
        models: provModels,
      });
      allModels.push(...provModels);
    }
  }

  // Resolve active defaults
  const envModelRaw = process.env.AGY_DSH_DEFAULT_MODEL?.trim();
  const policyDefault = config.defaultModelPolicy?.defaultModelKey
    ? parseModelKey(config.defaultModelPolicy.defaultModelKey)
    : null;

  let defProvider = config.defaultProvider || DEEPSEEK_PROVIDER_ID;
  let defModel = envModelRaw || config.defaultModel || 'deepseek-flash';
  if (!envModelRaw && policyDefault && !config.defaultModel) {
    defProvider = policyDefault.provider;
    defModel = policyDefault.model;
  }

  const matchedDefault =
    allModels.find((m) => m.provider === defProvider && m.id === defModel) ??
    allModels.find((m) => m.id === defModel) ??
    allModels.find((m) => m.provider === DEEPSEEK_PROVIDER_ID && m.id === 'deepseek-flash') ??
    allModels[0]!;

  const envEffort = process.env.AGY_DSH_DEFAULT_REASONING_EFFORT?.trim();
  const defEffort = pickAdaptiveDefaultEffort(
    matchedDefault,
    isReasoningEffort(envEffort) ? envEffort : config.defaultReasoningEffort,
  );

  return {
    provider: matchedDefault.provider,
    source: officialRaw.source,
    ...(officialRaw.providerModulePath ? { providerModulePath: officialRaw.providerModulePath } : {}),
    baseURL: matchedDefault.baseURL || officialRaw.baseURL,
    defaultContextWindow: officialRaw.defaultContextWindow,
    defaultMaxTokens: officialRaw.defaultMaxTokens,
    recommendedEfforts: RECOMMENDED_REASONING_EFFORTS,
    defaults: {
      provider: matchedDefault.provider,
      model: matchedDefault.id,
      modelKey: matchedDefault.modelKey,
      ...(defEffort ? { reasoningEffort: defEffort } : {}),
    },
    providers,
    models: allModels,
  };
}

export const loadDeepSeekModelCatalog = loadModelCatalog;

/**
 * Validate and resolve `(provider, model, reasoningEffort)` against the multi-channel catalog
 * and Session Model Pool whitelist.
 */
export function resolveModelSelection(
  input: {
    provider?: string;
    model?: string;
    reasoningEffort?: string;
    allowUnlistedOverride?: boolean;
  },
  catalog: ModelCatalogSnapshot,
  sessionPolicy?: SessionModelPolicy,
  options: { requireReadyKey?: boolean | 'third-party-only' } = {},
): ResolvedModelSelection {
  const requireReadyMode = options.requireReadyKey ?? true;
  const rawProvider = input.provider?.trim();
  const rawModel = input.model?.trim();
  const knownProviders = new Set(catalog.providers.map((p) => p.provider));

  let targetProvider = rawProvider || '';
  let targetModel = rawModel || '';

  if (targetProvider && !knownProviders.has(targetProvider)) {
    throw new Error(
      `Unsupported provider "${targetProvider}". Discovered providers: ${[...knownProviders].join(', ')}.`,
    );
  }

  // Case 1: neither provider nor model passed -> use Session policy default (then catalog default)
  if (!targetProvider && !targetModel) {
    const defKey = sessionPolicy?.defaultModelKey || catalog.defaults.modelKey;
    const parsed = parseModelKey(defKey);
    if (parsed) {
      targetProvider = parsed.provider;
      targetModel = parsed.model;
    } else {
      targetProvider = catalog.defaults.provider;
      targetModel = catalog.defaults.model;
    }
  } else if (!targetProvider && targetModel) {
    // Case 2: model passed as `<provider>/<model>`
    const parsed = parseModelKey(targetModel);
    if (parsed && knownProviders.has(parsed.provider)) {
      targetProvider = parsed.provider;
      targetModel = parsed.model;
    } else {
      // Bare model id: prefer unique match inside Session policy first, then global catalog
      const policyMatches = (sessionPolicy?.models ?? [])
        .map((e) => catalog.models.find((m) => m.modelKey === e.modelKey))
        .filter((m): m is ModelCapability => Boolean(m && m.id === targetModel));
      if (policyMatches.length === 1) {
        targetProvider = policyMatches[0]!.provider;
        targetModel = policyMatches[0]!.id;
      } else if (policyMatches.length > 1) {
        throw new Error(
          `Ambiguous model "${targetModel}" across enabled Session channels (${policyMatches.map((m) => m.modelKey).join(', ')}). Pass provider explicitly or "<provider>/<model>".`,
        );
      } else {
        const allMatches = catalog.models.filter((m) => m.id === targetModel);
        if (allMatches.length === 1) {
          targetProvider = allMatches[0]!.provider;
          targetModel = allMatches[0]!.id;
        } else if (allMatches.length > 1) {
          throw new Error(
            `Ambiguous model "${targetModel}" exists in multiple providers (${allMatches.map((m) => m.modelKey).join(', ')}). Pass provider explicitly or "<provider>/<model>".`,
          );
        } else {
          throw new Error(
            `Unsupported model "${targetModel}". Discovered models: ${catalog.models.slice(0, 15).map((m) => m.modelKey).join(', ')}.`,
          );
        }
      }
    }
  } else if (targetProvider && !targetModel) {
    // Provider given without model -> pick first Session-enabled model for that provider, else first in catalog
    const inPolicy = (sessionPolicy?.models ?? []).find((e) => e.provider === targetProvider);
    const inCatalog = catalog.models.find((m) => m.provider === targetProvider);
    targetModel = inPolicy?.model ?? inCatalog?.id ?? '';
    if (!targetModel) {
      throw new Error(`Provider "${targetProvider}" has no discovered models.`);
    }
  }

  const capability = catalog.models.find((m) => m.provider === targetProvider && m.id === targetModel);
  if (!capability) {
    const availForProvider = catalog.models
      .filter((m) => m.provider === targetProvider)
      .map((m) => m.id);
    throw new Error(
      `Unsupported model "${targetModel}" on provider "${targetProvider}". Available models: ${availForProvider.join(', ') || 'none'}.`,
    );
  }

  // Enforce credential readiness BEFORE dispatch
  const shouldCheckKey =
    requireReadyMode === true || (requireReadyMode === 'third-party-only' && capability.provider !== DEEPSEEK_PROVIDER_ID);
  if (shouldCheckKey && capability.keyStatus !== 'ready') {
    const envHint = capability.apiKeyEnv ? ` (${capability.apiKeyEnv})` : '';
    throw new Error(
      `Provider "${capability.provider}" credential${envHint} is missing for "${capability.modelKey}". Configure it in DSH Web UI Models settings or ~/.dsh/.credentials.yaml.`,
    );
  }

  // Enforce Session Model Pool hard whitelist
  let matchedPolicyEntry = sessionPolicy?.models.find((e) => e.modelKey === capability.modelKey);
  if (sessionPolicy && sessionPolicy.models.length > 0 && !matchedPolicyEntry && input.allowUnlistedOverride !== true) {
    const allowed = sessionPolicy.models.map((e) => e.modelKey).join(', ');
    throw new Error(
      `Model "${capability.modelKey}" is not in the current Session's enabled model pool (allowed: ${allowed}). Enable it in the Sidecar Models tab or via dsh_set_session_models, or only pass allowUnlistedOverride=true when the user explicitly named this model.`,
    );
  }

  // Validate & resolve reasoningEffort
  const supportedEfforts = capability.reasoning.efforts.map((e) => e.id);
  const rawEffort = input.reasoningEffort?.trim();
  let resolvedEffort: ReasoningEffort | undefined;
  let wireReasoningEffort: ReasoningEffort | undefined;

  if (rawEffort) {
    if (!isReasoningEffort(rawEffort) || !supportedEfforts.includes(rawEffort)) {
      throw new Error(
        `Unsupported reasoningEffort "${rawEffort}" for ${capability.modelKey}. Supported values: ${supportedEfforts.join(', ')}.`,
      );
    }
    resolvedEffort = rawEffort;
    wireReasoningEffort = capability.supportsReasoning ? rawEffort : undefined;
  } else {
    const preferred =
      matchedPolicyEntry?.reasoningEffort ??
      (capability.modelKey === catalog.defaults.modelKey ? catalog.defaults.reasoningEffort : undefined);
    const adaptive = pickAdaptiveDefaultEffort(capability, preferred);
    resolvedEffort = adaptive;
    wireReasoningEffort = adaptive;
  }

  return {
    provider: capability.provider,
    model: capability.id,
    modelKey: capability.modelKey,
    ...(resolvedEffort ? { reasoningEffort: resolvedEffort } : {}),
    ...(wireReasoningEffort ? { wireReasoningEffort } : {}),
    ...(capability.apiKeyEnv ? { apiKeyEnv: capability.apiKeyEnv } : {}),
    capability,
  };
}

export const resolveDeepSeekSelection = resolveModelSelection;

export interface FormatCatalogCardView {
  defaults: ModelCatalogSnapshot['defaults'];
  rootConversationId?: string;
  policySource?: string;
  policy?: Pick<SessionModelPolicy, 'updatedAt'>;
  recommendedEfforts?: readonly ReasoningEffort[];
  source?: string;
  lockState?: { locked: boolean; activeCount: number; reason?: string };
  totalDiscoveredCount?: number;
  unselectedCount?: number;
  missingKeyCount?: number;
  models: ModelCapability[];
}

/**
 * Format compact model capability summary for `dsh_list_models`.
 */
export function formatModelCatalogCard(view: FormatCatalogCardView): string {
  const defEff = view.defaults.reasoningEffort ? ` (${view.defaults.reasoningEffort})` : ' (non-reasoning)';
  const lockStr = view.lockState?.locked ? ` | poolLock=LOCKED (${view.lockState.activeCount} running)` : '';
  const summaryCounts =
    typeof view.totalDiscoveredCount === 'number'
      ? ` | enabled=${view.models.length}/${view.totalDiscoveredCount}${view.unselectedCount ? `, unselected=${view.unselectedCount}` : ''}${view.missingKeyCount ? `, missingKey=${view.missingKeyCount}` : ''}`
      : '';
  const lines: string[] = [
    `[DSH Models] default=${view.defaults.modelKey}${defEff}${summaryCounts}${lockStr}`,
  ];
  if (view.policySource) {
    const scope = view.rootConversationId ? 'session' : 'global';
    const updatedAt = view.policySource !== 'builtin-default' && view.policy?.updatedAt;
    lines.push(`scope=${scope} | policySource=${view.policySource}${updatedAt ? ` | policyUpdatedAt=${updatedAt}` : ''}`);
  }
  lines.push(`recommended thinking effort: ${(view.recommendedEfforts ?? RECOMMENDED_REASONING_EFFORTS).join(' / ')}`);
  for (const m of view.models) {
    const ctxK = Math.round(m.contextWindow / 1024);
    const outK = Math.round(m.defaultMaxTokens / 1000);
    const modalities = m.inputModalities.join('+');
    const efforts = m.reasoning.efforts.map((e) => e.id).join(', ');
    lines.push(
      `- ${m.modelKey} (${m.name}) [${m.api}] key=${m.keyStatus}: ctx=${ctxK}K, maxOut=${outK}K, modalities=[${modalities}], efforts=[${efforts}] (default=${m.reasoning.defaultEffort})`,
    );
  }
  return lines.join('\n');
}
