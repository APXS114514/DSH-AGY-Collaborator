import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeCollabChangeBus, emptyTokenUsage, getCollabPaths, upsertRunEntry } from '@agy-dsh-collab/shared';
import { buildSdkChildEnv } from '../src/dsh-sdk-client.js';
import { TaskManager } from '../src/task-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const mockServerPath = path.join(repoRoot, 'scripts', 'mock-dsh-sdk-server.mjs');

describe('Multi-Channel Dispatch, Session Model Pool & Running Lock', () => {
  let collabHome: string;
  let userDshHome: string;
  let workspaceDir: string;
  let tm: TaskManager;
  const origRecordInit = process.env.MOCK_DSH_RECORD_INIT;
  const origOrKey = process.env.OPENROUTER_API_KEY;
  const origRelayKey = process.env.RELAY_API_KEY;
  const origDeepSeekKey = process.env.DEEPSEEK_API_KEY;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-mc-collab-'));
    userDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-mc-user-'));
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-mc-ws-'));
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Multi-Channel Workspace\n');

    const webDir = path.join(userDshHome, 'profiles', 'web');
    fs.mkdirSync(webDir, { recursive: true });
    fs.writeFileSync(
      path.join(webDir, 'cordis.patch.yml'),
      [
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        '      openrouter:',
        '        apiKeyEnv: OPENROUTER_API_KEY',
        '        displayName: OpenRouter',
        '        api: openai-completions',
        '        baseURL: https://openrouter.ai/api/v1',
        '        models:',
        '          - id: anthropic/claude-opus-4-6',
        '            name: Claude Opus 4.6',
        '            contextWindow: 200000',
        '            maxTokens: 32768',
        '            input: [text, image]',
        '            reasoningEfforts:',
        '              low: low',
        '              medium: medium',
        '              high: high',
        '              xhigh: xhigh',
        '      custom-plain:',
        '        apiKeyEnv: RELAY_API_KEY',
        '        displayName: Non-Reasoning Relay',
        '        api: openai-completions',
        '        baseURL: https://plain.example.com/v1',
        '        models:',
        '          - id: plain-chat',
        '            name: Plain Chat',
        '            reasoningEfforts: false',
        '      unconfigured:',
        '        apiKeyEnv: UNCONFIGURED_API_KEY',
        '        displayName: Missing Key Channel',
        '        api: openai-completions',
        '        baseURL: https://missing.example.com/v1',
        '        models:',
        '          - id: secret-model',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(userDshHome, '.credentials.yaml'),
      [
        'refs:',
        '  DEEPSEEK_API_KEY: "ds-secret-test-key"',
        '  OPENROUTER_API_KEY: "or-secret-test-key"',
        '  RELAY_API_KEY: "relay-secret-test-key"',
      ].join('\n'),
      'utf8',
    );

    delete process.env.OPENROUTER_API_KEY;
    delete process.env.RELAY_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    process.env.MOCK_DSH_RECORD_INIT = '1';

    tm = new TaskManager({
      collabHome,
      userDshHome,
      sdkCommandOverride: [process.execPath, mockServerPath],
    });
  });

  afterEach(async () => {
    await tm.shutdownAll();
    closeCollabChangeBus(collabHome);
    if (origRecordInit === undefined) delete process.env.MOCK_DSH_RECORD_INIT;
    else process.env.MOCK_DSH_RECORD_INIT = origRecordInit;
    if (origOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = origOrKey;
    if (origRelayKey === undefined) delete process.env.RELAY_API_KEY;
    else process.env.RELAY_API_KEY = origRelayKey;
    if (origDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = origDeepSeekKey;

    fs.rmSync(collabHome, { recursive: true, force: true });
    fs.rmSync(userDshHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('enforces single-key env isolation, isolated provider patch, non-reasoning effort omission, whitelist & parent-child policy inheritance', async () => {
    // Verify single-key injection excludes sibling keys
    const isolatedOrEnv = buildSdkChildEnv({
      dshHomeDir: path.join(collabHome, 'dsh-home'),
      provider: 'openrouter',
      apiKeyEnv: 'OPENROUTER_API_KEY',
      userDshHome,
      baseEnv: { PATH: process.env.PATH ?? '' },
    });
    expect(isolatedOrEnv.OPENROUTER_API_KEY).toBe('or-secret-test-key');
    expect(isolatedOrEnv.RELAY_API_KEY).toBeUndefined();
    expect(isolatedOrEnv.DEEPSEEK_API_KEY).toBeUndefined();

    // Configure session pool for root conversation
    const rootConv = 'root-session-1111';
    const childSubConv = 'sub-session-2222';
    const setRes = await tm.setSessionModels({
      conversationId: rootConv,
      defaultModelKey: 'custom-plain/plain-chat',
      models: [
        { modelKey: 'custom-plain/plain-chat', reasoningEffort: 'off' },
        { modelKey: 'openrouter/anthropic/claude-opus-4-6', reasoningEffort: 'xhigh' },
      ],
    });
    expect(setRes.lockState.locked).toBe(false);
    expect(setRes.policy.defaultModelKey).toBe('custom-plain/plain-chat');

    // Child subagent (linked via parentConversationId) must obey root's whitelist & defaults
    await expect(
      tm.dispatch({
        cwd: workspaceDir,
        prompt: 'no-escalate test unlisted',
        conversationId: childSubConv,
        parentConversationId: rootConv,
        model: 'deepseek-official/deepseek-flash',
        wait: false,
      }),
    ).rejects.toThrow(/not in the current Session's enabled model pool/);

    // Invalid effort produces clear supported tiers
    await expect(
      tm.dispatch({
        cwd: workspaceDir,
        prompt: 'no-escalate test effort',
        conversationId: rootConv,
        provider: 'custom-plain',
        model: 'plain-chat',
        reasoningEffort: 'high',
        wait: false,
      }),
    ).rejects.toThrow(/Supported values: off/);

    // Missing key rejected even with allowUnlistedOverride
    await expect(
      tm.dispatch({
        cwd: workspaceDir,
        prompt: 'no-escalate test missing key',
        conversationId: rootConv,
        provider: 'unconfigured',
        model: 'secret-model',
        allowUnlistedOverride: true,
        wait: false,
      }),
    ).rejects.toThrow(/credential.*missing/i);

    // Non-reasoning default model runs from child subagent -> omits wire reasoningEffort and generates isolated patch
    const plainRes = await tm.dispatch({
      cwd: workspaceDir,
      prompt: 'no-escalate [SLEEP_MS=400] run plain relay task',
      conversationId: childSubConv,
      parentConversationId: rootConv,
      wait: false,
    });
    expect(plainRes.provider).toBe('custom-plain');
    expect(plainRes.model).toBe('plain-chat');

    // Running child run locks root session model pool modification!
    await expect(
      tm.setSessionModels({
        conversationId: rootConv,
        models: [{ modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' }],
      }),
    ).rejects.toMatchObject({ code: 'SESSION_LOCKED' });

    // Wait for completion -> auto-unlocks
    const waitPlain = await tm.waitForBoundary(plainRes.taskId, 8000);
    expect(waitPlain.status).toBe('COMPLETED');

    const paths = getCollabPaths(collabHome);
    const patchFile = path.join(paths.patchesDir, 'provider-custom-plain.yml');
    expect(fs.existsSync(patchFile)).toBe(true);
    const patchContent = fs.readFileSync(patchFile, 'utf8');
    expect(patchContent).toContain('custom-plain');
    expect(patchContent).not.toContain('openrouter');
    expect(patchContent).not.toContain('relay-secret-test-key');
    expect(fs.existsSync(path.join(paths.dshHomeDir, '.credentials.yaml'))).toBe(false);

    const lastInit = JSON.parse(
      fs.readFileSync(path.join(paths.dshHomeDir, 'last-initialize.json'), 'utf8'),
    ) as {
      provider: string;
      model: string;
      hasReasoningEffort: boolean;
      injectedApiKeyEnvNames: string[];
    };
    expect(lastInit.provider).toBe('custom-plain');
    expect(lastInit.model).toBe('plain-chat');
    expect(lastInit.hasReasoningEffort).toBe(false);
    expect(lastInit.injectedApiKeyEnvNames).toContain('RELAY_API_KEY');
    expect(lastInit.injectedApiKeyEnvNames).not.toContain('OPENROUTER_API_KEY');

    // Now unlocked: switch pool to deepseek-flash ONLY
    const unlockedSave = await tm.setSessionModels({
      conversationId: rootConv,
      models: [{ modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' }],
    });
    expect(unlockedSave.policy.defaultModelKey).toBe('deepseek-official/deepseek-flash');

    // Explicit allowUnlistedOverride succeeds for OpenRouter even though pool only has deepseek-flash
    const overrideRes = await tm.dispatch({
      cwd: workspaceDir,
      prompt: 'no-escalate run one-shot openrouter',
      conversationId: rootConv,
      model: 'openrouter/anthropic/claude-opus-4-6',
      reasoningEffort: 'xhigh',
      allowUnlistedOverride: true,
      wait: true,
      maxWaitMs: 8000,
    });
    expect(overrideRes.status).toBe('COMPLETED');
    expect(overrideRes.provider).toBe('openrouter');
    expect(overrideRes.model).toBe('anthropic/claude-opus-4-6');
    expect(overrideRes.reasoningEffort).toBe('xhigh');

    // Resuming the custom-plain task preserves custom-plain/plain-chat despite pool having changed!
    const resumed = await tm.sendMessage({
      taskId: plainRes.taskId,
      message: 'no-escalate follow up preserving channel',
      wait: true,
      maxWaitMs: 8000,
    });
    expect(resumed.status).toBe('COMPLETED');
    expect(resumed.provider).toBe('custom-plain');
    expect(resumed.model).toBe('plain-chat');
  });

  it('locks setSessionModels for WAITING_APPROVAL, WAITING_QUESTION, and NEEDS_ASSISTANCE until resolved or cancelled', async () => {
    const convId = 'lock-states-conv-1';
    for (const status of ['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE'] as const) {
      await upsertRunEntry(
        {
          taskId: `task_${status}`,
          title: status,
          prompt: 'test',
          cwd: workspaceDir,
          dshSessionId: `sess_${status}`,
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status,
          agyConversationId: convId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          durationMs: 100,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      );
      await expect(
        tm.setSessionModels({
          conversationId: convId,
          models: [{ modelKey: 'deepseek-official/deepseek-flash' }],
        }),
      ).rejects.toMatchObject({ code: 'SESSION_LOCKED' });

      await upsertRunEntry(
        {
          taskId: `task_${status}`,
          title: status,
          prompt: 'test',
          cwd: workspaceDir,
          dshSessionId: `sess_${status}`,
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'CANCELLED',
          agyConversationId: convId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          durationMs: 150,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      );
      const res = await tm.setSessionModels({
        conversationId: convId,
        models: [{ modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' }],
      });
      expect(res.lockState.locked).toBe(false);
    }
  });
});
