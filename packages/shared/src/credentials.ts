import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CORE_SCHEMA,
  Schema,
  defineScalarTag,
  dump as yamlDump,
  load as yamlLoad,
} from 'js-yaml';
import { expandHomePrefix } from './paths.js';
import { DEEPSEEK_PROVIDER_ID, type KeyStatus } from './schema.js';

const INERT_JS_TAGS = [
  'tag:yaml.org,2002:js',
  'tag:yaml.org,2002:js/function',
  '!js',
  '!js/function',
].map((tagName) =>
  defineScalarTag(tagName, {
    implicit: false,
    resolve: (source: string) => source,
    identify: () => false,
  }),
);

const SAFE_CORDIS_YAML_SCHEMA = new Schema([...CORE_SCHEMA.tags, ...INERT_JS_TAGS]);

/**
 * Safely parse YAML (treating `!!js` Cordis tags as inert scalar strings without ever executing code).
 */
export function loadYamlSafe(text: string): unknown {
  return yamlLoad(text, { schema: SAFE_CORDIS_YAML_SCHEMA });
}

/**
 * Safely serialize plain JSON-compatible objects to YAML without custom/unsafe tags.
 */
export function dumpYamlSafe(value: unknown): string {
  return yamlDump(value, {
    noRefs: true,
    lineWidth: 120,
  });
}

export const NATIVE_PROVIDER_API_KEY_ENVS: Readonly<Record<string, string>> = {
  [DEEPSEEK_PROVIDER_ID]: 'DEEPSEEK_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  google: 'GEMINI_API_KEY',
  'google-generative-ai': 'GEMINI_API_KEY',
  'google-vertex': 'GOOGLE_VERTEX_API_KEY',
  zai: 'ZAI_API_KEY',
  xai: 'XAI_API_KEY',
  groq: 'GROQ_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  together: 'TOGETHER_API_KEY',
};

export function resolveUserDshHome(override?: string, env: NodeJS.ProcessEnv = process.env): string {
  const candidate = override?.trim() || env.AGY_DSH_USER_DSH_HOME?.trim();
  if (candidate && candidate.length > 0) {
    return path.resolve(expandHomePrefix(candidate));
  }
  return path.join(os.homedir(), '.dsh');
}

export function resolveEffectiveApiKeyEnv(provider: string, explicitApiKeyEnv?: string): string | undefined {
  const trimmed = explicitApiKeyEnv?.trim();
  if (trimmed) return trimmed;
  return NATIVE_PROVIDER_API_KEY_ENVS[provider.trim().toLowerCase()];
}

function readCredentialsYamlRaw(userDshHome: string): Record<string, unknown> | undefined {
  const credFile = path.join(userDshHome, '.credentials.yaml');
  try {
    if (!fs.existsSync(credFile)) return undefined;
    const parsed = loadYamlSafe(fs.readFileSync(credFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore unreadable/malformed credentials file
  }
  return undefined;
}

function readHomeDotEnvVar(userDshHome: string, envName: string): string | undefined {
  const envFile = path.join(userDshHome, '.env');
  try {
    if (!fs.existsSync(envFile)) return undefined;
    const content = fs.readFileSync(envFile, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const cleaned = trimmed.startsWith('export ') ? trimmed.slice('export '.length).trim() : trimmed;
      const eqIdx = cleaned.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      if (key !== envName) continue;
      let val = cleaned.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      } else {
        val = val.replace(/\s+#.*$/, '').trim();
      }
      if (val.length > 0) return val;
    }
  } catch {
    // Ignore unreadable .env
  }
  return undefined;
}

/**
 * Strictly read-only lookup for a single credential env variable in:
 * 1) `processEnv`
 * 2) `<userDshHome>/.credentials.yaml` (`refs[envName]`, or top-level scalar fallback)
 * 3) `<userDshHome>/.env`
 *
 * NEVER logs, returns in status payloads, or copies to disk.
 */
export function readHomeCredentialEnvValue(
  envName: string,
  options: { userDshHome?: string; processEnv?: NodeJS.ProcessEnv } = {},
): string | undefined {
  const key = envName.trim();
  if (!key) return undefined;

  const pEnv = options.processEnv ?? process.env;
  const fromProc = pEnv[key]?.trim();
  if (fromProc) return fromProc;

  const userDshHome = resolveUserDshHome(options.userDshHome, pEnv);
  const credDoc = readCredentialsYamlRaw(userDshHome);
  if (credDoc) {
    const refs = credDoc.refs;
    if (refs && typeof refs === 'object' && !Array.isArray(refs)) {
      const refVal = (refs as Record<string, unknown>)[key];
      if (typeof refVal === 'string' && refVal.trim()) {
        return refVal.trim();
      }
    }
    const topVal = credDoc[key];
    if (typeof topVal === 'string' && topVal.trim()) {
      return topVal.trim();
    }
  }

  return readHomeDotEnvVar(userDshHome, key);
}

function getStoredProviderRecord(
  providerId: string,
  options: { userDshHome?: string; processEnv?: NodeJS.ProcessEnv } = {},
): Record<string, unknown> | undefined {
  const userDshHome = resolveUserDshHome(options.userDshHome, options.processEnv ?? process.env);
  const credDoc = readCredentialsYamlRaw(userDshHome);
  if (!credDoc) return undefined;
  const records = credDoc.records;
  if (!records || typeof records !== 'object' || Array.isArray(records)) return undefined;
  const recMap = records as Record<string, unknown>;
  for (const key of [`llm-pi-ai/${providerId}`, `llm-pi-ai:${providerId}`]) {
    const entry = recMap[key];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      return entry as Record<string, unknown>;
    }
  }
  return undefined;
}

/**
 * Read a stored API key string (`records["llm-pi-ai/<providerId>"].key` or legacy `records["llm-pi-ai:<providerId>"].key`)
 * from `<userDshHome>/.credentials.yaml`.
 * Only returns explicit API key scalars; never returns OAuth tokens that cannot be injected via env var.
 */
export function readStoredProviderApiKey(
  providerId: string,
  options: { userDshHome?: string; processEnv?: NodeJS.ProcessEnv } = {},
): string | undefined {
  const entry = getStoredProviderRecord(providerId, options);
  if (!entry) return undefined;
  const storedKey = entry.key;
  return typeof storedKey === 'string' && storedKey.trim().length > 0 ? storedKey.trim() : undefined;
}

/**
 * Read a stored provider environment variable (`records["llm-pi-ai/<providerId>"].env[envName]`
 * or legacy `records["llm-pi-ai:<providerId>"].env[envName]`) from `<userDshHome>/.credentials.yaml`.
 */
export function readStoredProviderRecordEnv(
  providerId: string,
  envName: string,
  options: { userDshHome?: string; processEnv?: NodeJS.ProcessEnv } = {},
): string | undefined {
  const trimmedEnv = envName.trim();
  if (!trimmedEnv) return undefined;
  const entry = getStoredProviderRecord(providerId, options);
  if (!entry) return undefined;
  const envMap = entry.env;
  if (!envMap || typeof envMap !== 'object' || Array.isArray(envMap)) return undefined;
  const val = (envMap as Record<string, unknown>)[trimmedEnv];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

/**
 * Check whether `<userDshHome>/.credentials.yaml` stores an OAuth / API-key record for `llm-pi-ai/<provider>` or `llm-pi-ai:<provider>`.
 * Never returns the record secret payload.
 */
export function hasStoredProviderRecord(
  providerId: string,
  options: { userDshHome?: string; processEnv?: NodeJS.ProcessEnv } = {},
): boolean {
  return Boolean(getStoredProviderRecord(providerId, options));
}

export function isLocalKeylessBaseUrl(baseURL?: string): boolean {
  const raw = baseURL?.trim();
  if (!raw) return false;
  return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(raw);
}

/**
 * Compute boolean readiness (`ready` | `missing`) without exposing any key material.
 */
export function checkProviderKeyStatus(opts: {
  provider: string;
  apiKeyEnv?: string;
  baseURL?: string;
  userDshHome?: string;
  processEnv?: NodeJS.ProcessEnv;
}): KeyStatus {
  const pEnv = opts.processEnv ?? process.env;
  const effectiveEnv = resolveEffectiveApiKeyEnv(opts.provider, opts.apiKeyEnv);

  if (effectiveEnv) {
    const val = readHomeCredentialEnvValue(effectiveEnv, {
      userDshHome: opts.userDshHome,
      processEnv: pEnv,
    });
    if (val) return 'ready';
    if (
      opts.provider !== DEEPSEEK_PROVIDER_ID &&
      (readStoredProviderRecordEnv(opts.provider, effectiveEnv, {
        userDshHome: opts.userDshHome,
        processEnv: pEnv,
      }) ||
        readStoredProviderApiKey(opts.provider, { userDshHome: opts.userDshHome, processEnv: pEnv }))
    ) {
      return 'ready';
    }
  }

  if (opts.provider !== DEEPSEEK_PROVIDER_ID && !opts.apiKeyEnv && isLocalKeylessBaseUrl(opts.baseURL)) {
    return 'ready';
  }

  return 'missing';
}

/**
 * Read ONLY the single credential env entry (plus optional DEEPSEEK_BASE_URL for official DeepSeek)
 * needed for launching one isolated `dsh --profile sdk` child process.
 * Strictly minimal: never exports sibling providers' keys.
 */
export function readSingleProviderInjectedEnv(opts: {
  provider: string;
  apiKeyEnv?: string;
  userDshHome?: string;
  processEnv?: NodeJS.ProcessEnv;
}): Record<string, string> {
  const pEnv = opts.processEnv ?? process.env;
  const out: Record<string, string> = {};

  if (opts.provider === DEEPSEEK_PROVIDER_ID) {
    if (!pEnv.DEEPSEEK_API_KEY?.trim()) {
      const apiKey = readHomeCredentialEnvValue('DEEPSEEK_API_KEY', {
        userDshHome: opts.userDshHome,
        processEnv: pEnv,
      });
      if (apiKey) out.DEEPSEEK_API_KEY = apiKey;
    }
    if (!pEnv.DEEPSEEK_BASE_URL?.trim()) {
      const baseUrl = readHomeCredentialEnvValue('DEEPSEEK_BASE_URL', {
        userDshHome: opts.userDshHome,
        processEnv: pEnv,
      });
      if (baseUrl) out.DEEPSEEK_BASE_URL = baseUrl;
    }
    return out;
  }

  const effectiveEnv = resolveEffectiveApiKeyEnv(opts.provider, opts.apiKeyEnv);
  if (!effectiveEnv) return out;
  if (!pEnv[effectiveEnv]?.trim()) {
    const val =
      readHomeCredentialEnvValue(effectiveEnv, {
        userDshHome: opts.userDshHome,
        processEnv: pEnv,
      }) ??
      readStoredProviderRecordEnv(opts.provider, effectiveEnv, {
        userDshHome: opts.userDshHome,
        processEnv: pEnv,
      }) ??
      readStoredProviderApiKey(opts.provider, {
        userDshHome: opts.userDshHome,
        processEnv: pEnv,
      });
    if (val) {
      out[effectiveEnv] = val;
    }
  }
  return out;
}
