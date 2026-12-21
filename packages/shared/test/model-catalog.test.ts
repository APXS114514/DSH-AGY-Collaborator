import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkProviderKeyStatus,
  formatModelCatalogCard,
  loadConfig,
  loadDeepSeekModelCatalog,
  loadModelCatalog,
  locateDshDeepSeekProviderModule,
  readSingleProviderInjectedEnv,
  resolveDeepSeekSelection,
  resolveModelSelection,
  updateModelDefaults,
  type SessionModelPolicy,
} from '../src/index.js';

describe('DeepSeek & Multi-Channel Model Catalog', () => {
  let collabHome: string;
  let userDshHome: string;
  const origProviderEnv = process.env.AGY_DSH_DEEPSEEK_PROVIDER_PATH;
  const origUserDshEnv = process.env.AGY_DSH_USER_DSH_HOME;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-catalog-'));
    userDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-user-dsh-'));
    delete process.env.AGY_DSH_DEEPSEEK_PROVIDER_PATH;
    process.env.AGY_DSH_USER_DSH_HOME = userDshHome;
  });

  afterEach(() => {
    if (origProviderEnv === undefined) {
      delete process.env.AGY_DSH_DEEPSEEK_PROVIDER_PATH;
    } else {
      process.env.AGY_DSH_DEEPSEEK_PROVIDER_PATH = origProviderEnv;
    }
    if (origUserDshEnv === undefined) {
      delete process.env.AGY_DSH_USER_DSH_HOME;
    } else {
      process.env.AGY_DSH_USER_DSH_HOME = origUserDshEnv;
    }
    fs.rmSync(collabHome, { recursive: true, force: true });
    fs.rmSync(userDshHome, { recursive: true, force: true });
  });

  it('reads live DSH @deepseek-ai/dsh-llm-deepseek capabilities when present, or falls back cleanly', async () => {
    const providerPath = locateDshDeepSeekProviderModule();
    const live = await loadDeepSeekModelCatalog({ collabHome, userDshHome, refresh: true });

    if (providerPath) {
      expect(live.source).toBe('dsh-provider');
    } else {
      expect(live.source).toBe('fallback');
    }

    expect(live.provider).toBe('deepseek-official');
    expect(live.recommendedEfforts).toEqual(['high', 'max']);
    expect(live.defaults).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      modelKey: 'deepseek-official/deepseek-flash',
      reasoningEffort: 'high',
    });

    const flash = live.models.find((m) => m.id === 'deepseek-flash');
    const pro = live.models.find((m) => m.id === 'deepseek-v4-pro');
    expect(flash).toMatchObject({
      modelKey: 'deepseek-official/deepseek-flash',
      contextWindow: 1048576,
      defaultMaxTokens: 256000,
      inputModalities: ['text', 'image'],
      supportsMultimodal: true,
      supportsReasoning: true,
    });
    expect(pro).toMatchObject({
      modelKey: 'deepseek-official/deepseek-v4-pro',
      contextWindow: 1048576,
      defaultMaxTokens: 256000,
      inputModalities: ['text'],
      supportsMultimodal: false,
      supportsReasoning: true,
    });
    expect(flash?.reasoning.efforts.map((e) => e.id)).toEqual(['off', 'low', 'high', 'max']);
    expect(flash?.reasoning.defaultEffort).toBe('high');

    process.env.AGY_DSH_DEEPSEEK_PROVIDER_PATH = 'none';
    const fb = await loadDeepSeekModelCatalog({ collabHome, userDshHome, refresh: true });
    expect(fb.source).toBe('fallback');
    expect(fb.models.map((m) => m.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);

    const card = formatModelCatalogCard(fb);
    expect(card).toContain('deepseek-official/deepseek-flash');
    expect(card).toContain('deepseek-official/deepseek-v4-pro');
    expect(card).toContain('high / max');
  });

  it('persists defaults via updateModelDefaults and validates selections cleanly', async () => {
    const updated = await updateModelDefaults(
      { defaultModel: 'deepseek-v4-pro', defaultReasoningEffort: 'max' },
      collabHome,
    );
    expect(updated.defaultProvider).toBe('deepseek-official');
    expect(updated.defaultModel).toBe('deepseek-v4-pro');
    expect(updated.defaultReasoningEffort).toBe('max');

    const reloaded = loadConfig(collabHome);
    expect(reloaded.defaultModel).toBe('deepseek-v4-pro');
    expect(reloaded.defaultReasoningEffort).toBe('max');

    const catalog = await loadDeepSeekModelCatalog({ collabHome, userDshHome });
    expect(catalog.defaults).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      modelKey: 'deepseek-official/deepseek-v4-pro',
      reasoningEffort: 'max',
    });

    const readyFlashPolicy: SessionModelPolicy = {
      version: 1,
      updatedAt: new Date().toISOString(),
      defaultModelKey: 'deepseek-official/deepseek-v4-pro',
      models: [
        { modelKey: 'deepseek-official/deepseek-flash', provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
        { modelKey: 'deepseek-official/deepseek-v4-pro', provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'max' },
      ],
    };
    const pickedDefault = resolveDeepSeekSelection({}, catalog, readyFlashPolicy, { requireReadyKey: false });
    expect(pickedDefault.model).toBe('deepseek-v4-pro');
    expect(pickedDefault.reasoningEffort).toBe('max');

    const pickedOverride = resolveDeepSeekSelection(
      { model: 'deepseek-flash', reasoningEffort: 'high' },
      catalog,
      readyFlashPolicy,
      { requireReadyKey: false },
    );
    expect(pickedOverride.model).toBe('deepseek-flash');
    expect(pickedOverride.reasoningEffort).toBe('high');

    expect(() => resolveDeepSeekSelection({ provider: 'openai' }, catalog, readyFlashPolicy, { requireReadyKey: false })).toThrow(/Unsupported provider/);
    expect(() => resolveDeepSeekSelection({ model: 'gpt-4o' }, catalog, readyFlashPolicy, { requireReadyKey: false })).toThrow(/Unsupported model/);
    expect(() => resolveDeepSeekSelection({ reasoningEffort: 'turbo' }, catalog, readyFlashPolicy, { requireReadyKey: false })).toThrow(
      /Unsupported reasoningEffort/,
    );
  });

  it('discovers third-party llm-pi-ai providers safely, strips secrets, and injects only the single selected provider key', async () => {
    const webDir = path.join(userDshHome, 'profiles', 'web');
    fs.mkdirSync(webDir, { recursive: true });
    fs.writeFileSync(
      path.join(webDir, 'cordis.patch.yml'),
      [
        '- id: foo-plugin',
        '  handler: !!js/function "() => { throw new Error(\'must-never-exec\'); }"',
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        '      openrouter:',
        '        apiKeyEnv: OPENROUTER_API_KEY',
        '        displayName: OpenRouter Proxy',
        '        api: openai-completions',
        '        baseURL: https://openrouter.ai/api/v1',
        '        models:',
        '          - id: anthropic/claude-opus-4-6',
        '            name: Claude Opus 4.6 (OR)',
        '            contextWindow: 200000',
        '            maxTokens: 32768',
        '            input: [text, image]',
        '            reasoningEfforts:',
        '              low: low',
        '              medium: medium',
        '              high: high',
        '              xhigh: xhigh',
        '      custom-relay:',
        '        apiKeyEnv: RELAY_API_KEY',
        '        displayName: Custom Non-Reasoning Relay',
        '        api: openai-responses',
        '        baseURL: https://relay.example.com/v1',
        '        models:',
        '          - id: gpt-4o-mini-relay',
        '            name: GPT-4o Mini Relay',
        '            contextWindow: 128000',
        '            maxTokens: 16384',
        '            input: [text]',
        '            reasoningEfforts: false',
        '      missing-key-provider:',
        '        apiKeyEnv: MISSING_PROVIDER_KEY',
        '        displayName: Unconfigured Relay',
        '        api: openai-completions',
        '        baseURL: https://unconfigured.example.com/v1',
        '        models:',
        '          - id: deep-custom',
        '            name: Deep Custom',
      ].join('\n'),
      'utf8',
    );

    const secretOpenRouter = 'sk-or-secret-value-111';
    const secretRelay = 'sk-relay-secret-222';
    const secretDeepSeek = 'sk-deepseek-secret-333';
    fs.writeFileSync(
      path.join(userDshHome, '.credentials.yaml'),
      [
        'refs:',
        `  OPENROUTER_API_KEY: "${secretOpenRouter}"`,
        `  DEEPSEEK_API_KEY: "${secretDeepSeek}"`,
        'records:',
        '  "llm-pi-ai:custom-relay":',
        '    type: api_key',
        `    key: "${secretRelay}"`,
      ].join('\n'),
      'utf8',
    );

    const catalog = await loadModelCatalog({
      collabHome,
      userDshHome,
      refresh: true,
      processEnv: {},
    });

    // Ensure raw secrets NEVER appear anywhere in serialized catalog
    const jsonDump = JSON.stringify(catalog);
    expect(jsonDump).not.toContain(secretOpenRouter);
    expect(jsonDump).not.toContain(secretRelay);
    expect(jsonDump).not.toContain(secretDeepSeek);

    const claudeOr = catalog.models.find((m) => m.modelKey === 'openrouter/anthropic/claude-opus-4-6');
    expect(claudeOr).toMatchObject({
      provider: 'openrouter',
      id: 'anthropic/claude-opus-4-6',
      keyStatus: 'ready',
      supportsMultimodal: true,
      supportsReasoning: true,
      contextWindow: 200000,
      defaultMaxTokens: 32768,
    });
    expect(claudeOr?.reasoning.efforts.map((e) => e.id)).toEqual(['low', 'medium', 'high', 'xhigh']);

    const relay = catalog.models.find((m) => m.modelKey === 'custom-relay/gpt-4o-mini-relay');
    expect(relay).toMatchObject({
      provider: 'custom-relay',
      id: 'gpt-4o-mini-relay',
      keyStatus: 'ready',
      supportsMultimodal: false,
      supportsReasoning: false,
    });
    expect(relay?.reasoning.efforts.map((e) => e.id)).toEqual(['off']);

    const missing = catalog.models.find((m) => m.modelKey === 'missing-key-provider/deep-custom');
    expect(missing?.keyStatus).toBe('missing');

    // Single-key minimal injection: NEVER exports sibling keys
    const injectedOr = readSingleProviderInjectedEnv({
      provider: 'openrouter',
      apiKeyEnv: 'OPENROUTER_API_KEY',
      userDshHome,
      processEnv: {},
    });
    expect(injectedOr).toEqual({ OPENROUTER_API_KEY: secretOpenRouter });

    const injectedRelay = readSingleProviderInjectedEnv({
      provider: 'custom-relay',
      apiKeyEnv: 'RELAY_API_KEY',
      userDshHome,
      processEnv: {},
    });
    expect(injectedRelay).toEqual({ RELAY_API_KEY: secretRelay });

    // Local keyless endpoint treated as ready without API key
    expect(
      checkProviderKeyStatus({
        provider: 'local-ollama',
        baseURL: 'http://127.0.0.1:11434/v1',
        userDshHome,
        processEnv: {},
      }),
    ).toBe('ready');

    // Hard whitelist & adaptive effort tests
    const pool: SessionModelPolicy = {
      version: 1,
      updatedAt: new Date().toISOString(),
      defaultModelKey: 'openrouter/anthropic/claude-opus-4-6',
      models: [
        {
          modelKey: 'openrouter/anthropic/claude-opus-4-6',
          provider: 'openrouter',
          model: 'anthropic/claude-opus-4-6',
          reasoningEffort: 'xhigh',
        },
        {
          modelKey: 'custom-relay/gpt-4o-mini-relay',
          provider: 'custom-relay',
          model: 'gpt-4o-mini-relay',
          reasoningEffort: 'off',
        },
      ],
    };

    // First-slash split preserves nested model id ("anthropic/claude-opus-4-6")
    const pickedSlash = resolveModelSelection(
      { model: 'openrouter/anthropic/claude-opus-4-6' },
      catalog,
      pool,
    );
    expect(pickedSlash.provider).toBe('openrouter');
    expect(pickedSlash.model).toBe('anthropic/claude-opus-4-6');
    expect(pickedSlash.reasoningEffort).toBe('xhigh');
    expect(pickedSlash.wireReasoningEffort).toBe('xhigh');

    // Non-reasoning model omits wireReasoningEffort (both when omitted and when 'off' is passed explicitly)
    const pickedRelay = resolveModelSelection(
      { provider: 'custom-relay', model: 'gpt-4o-mini-relay' },
      catalog,
      pool,
    );
    expect(pickedRelay.reasoningEffort).toBeUndefined();
    expect(pickedRelay.wireReasoningEffort).toBeUndefined();

    const pickedRelayExplicitOff = resolveModelSelection(
      { provider: 'custom-relay', model: 'gpt-4o-mini-relay', reasoningEffort: 'off' },
      catalog,
      pool,
    );
    expect(pickedRelayExplicitOff.reasoningEffort).toBe('off');
    expect(pickedRelayExplicitOff.wireReasoningEffort).toBeUndefined();

    // Unsupported effort rejected with clear supported list
    expect(() =>
      resolveModelSelection(
        { provider: 'custom-relay', model: 'gpt-4o-mini-relay', reasoningEffort: 'high' },
        catalog,
        pool,
      ),
    ).toThrow(/Supported values: off/);

    // Unlisted model rejected unless allowUnlistedOverride: true
    expect(() =>
      resolveModelSelection({ model: 'deepseek-official/deepseek-flash' }, catalog, pool),
    ).toThrow(/not in the current Session's enabled model pool/);

    const overridden = resolveModelSelection(
      { model: 'deepseek-official/deepseek-flash', allowUnlistedOverride: true },
      catalog,
      pool,
    );
    expect(overridden.provider).toBe('deepseek-official');
    expect(overridden.model).toBe('deepseek-flash');

    // Missing-key model rejected even with override
    expect(() =>
      resolveModelSelection(
        { provider: 'missing-key-provider', model: 'deep-custom', allowUnlistedOverride: true },
        catalog,
        pool,
      ),
    ).toThrow(/credential.*missing/i);
  });

  it('supports DSH 0.3.0-rc.2 llm-pi-ai/<id> credential records, record.env, and standalone /provider Cordis rows', async () => {
    const webDir = path.join(userDshHome, 'profiles', 'web');
    fs.mkdirSync(webDir, { recursive: true });
    fs.writeFileSync(
      path.join(webDir, 'cordis.patch.yml'),
      [
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        '      override-gw:',
        '        apiKeyEnv: OVERRIDE_GW_KEY',
        '        displayName: Old Name',
        '        api: openai-completions',
        '        baseURL: https://old.example.com/v1',
        '        models:',
        '          - id: old-model',
        '- id: llm-pi-ai-row-direct',
        '  name: "@deepseek-ai/dsh-llm-pi-ai/provider"',
        '  config:',
        '    provider: env-gw',
        '    displayName: Env Record Gateway',
        '    apiKeyEnv: ENV_GW_KEY',
        '    apiKey: "sk-must-be-stripped-1"',
        '    api: openai-completions',
        '    baseURL: https://envgw.example.com/v1',
        '    models:',
        '      - id: env-model-1',
        '        reasoningEfforts:',
        '          low: low',
        '          high: high',
        '- insert:',
        '    - id: llm-pi-ai-row-inserted',
        '      name: "@deepseek-ai/dsh-llm-pi-ai/provider"',
        '      config:',
        '        provider: override-gw',
        '        displayName: New Override Gateway',
        '        apiKeyEnv: OVERRIDE_GW_KEY',
        '        api: anthropic-messages',
        '        baseURL: https://new.example.com/v1',
        '        models:',
        '          - id: new-model-2',
        '            input: [text, image]',
        '            reasoningEfforts:',
        '              high: high',
        '              max: max',
      ].join('\n'),
      'utf8',
    );

    const rc2Key = 'sk-rc2-slash-record-key';
    const rc2EnvSecret = 'sk-rc2-record-env-secret';
    const legacyColonKey = 'sk-legacy-colon-record-key';
    fs.writeFileSync(
      path.join(userDshHome, '.credentials.yaml'),
      [
        'version: 1',
        'records:',
        '  "llm-pi-ai/override-gw":',
        '    kind: api-key',
        `    key: "${rc2Key}"`,
        '  "llm-pi-ai/env-gw":',
        '    kind: api-key',
        '    env:',
        `      ENV_GW_KEY: "${rc2EnvSecret}"`,
        '  "llm-pi-ai:legacy-gw":',
        '    type: api_key',
        `    key: "${legacyColonKey}"`,
      ].join('\n'),
      'utf8',
    );

    const catalog = await loadModelCatalog({
      collabHome,
      userDshHome,
      refresh: true,
      processEnv: {},
    });

    const jsonDump = JSON.stringify(catalog);
    expect(jsonDump).not.toContain(rc2Key);
    expect(jsonDump).not.toContain(rc2EnvSecret);
    expect(jsonDump).not.toContain(legacyColonKey);
    expect(jsonDump).not.toContain('sk-must-be-stripped-1');

    // Standalone /provider row overrides llm-pi-ai dict last-wins
    const newModel = catalog.models.find((m) => m.modelKey === 'override-gw/new-model-2');
    expect(newModel).toMatchObject({
      provider: 'override-gw',
      providerDisplayName: 'New Override Gateway',
      api: 'anthropic-messages',
      keyStatus: 'ready',
      supportsMultimodal: true,
      supportsReasoning: true,
    });
    expect(catalog.models.find((m) => m.modelKey === 'override-gw/old-model')).toBeUndefined();

    // Inserted /provider row with record.env credential
    const envModel = catalog.models.find((m) => m.modelKey === 'env-gw/env-model-1');
    expect(envModel).toMatchObject({
      provider: 'env-gw',
      keyStatus: 'ready',
      supportsReasoning: true,
    });

    // Single-key injection reads slash record key, slash record env, and legacy colon key
    expect(
      readSingleProviderInjectedEnv({
        provider: 'override-gw',
        apiKeyEnv: 'OVERRIDE_GW_KEY',
        userDshHome,
        processEnv: {},
      }),
    ).toEqual({ OVERRIDE_GW_KEY: rc2Key });

    expect(
      readSingleProviderInjectedEnv({
        provider: 'env-gw',
        apiKeyEnv: 'ENV_GW_KEY',
        userDshHome,
        processEnv: {},
      }),
    ).toEqual({ ENV_GW_KEY: rc2EnvSecret });

    expect(
      checkProviderKeyStatus({
        provider: 'legacy-gw',
        apiKeyEnv: 'LEGACY_GW_KEY',
        userDshHome,
        processEnv: {},
      }),
    ).toBe('ready');
    expect(
      readSingleProviderInjectedEnv({
        provider: 'legacy-gw',
        apiKeyEnv: 'LEGACY_GW_KEY',
        userDshHome,
        processEnv: {},
      }),
    ).toEqual({ LEGACY_GW_KEY: legacyColonKey });
  });
});
