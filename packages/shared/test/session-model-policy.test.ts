import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  emptyTokenUsage,
  evaluateSessionLockState,
  loadModelCatalog,
  loadSessionModelPolicy,
  saveGlobalDefaultModelPolicy,
  saveSessionModelPolicy,
  validateSessionModelPolicyInput,
  type RunIndexEntry,
  type RunStatus,
} from '../src/index.js';

function makeRun(taskId: string, status: RunStatus, convId: string, rootConvId?: string): RunIndexEntry {
  return {
    taskId,
    title: `Run ${taskId}`,
    prompt: 'test',
    cwd: 'N:/repo',
    dshSessionId: `sess_${taskId}`,
    childSessionIds: [],
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    status,
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:01.000Z',
    durationMs: 10,
    agyConversationId: convId,
    ...(rootConvId ? { rootConversationId: rootConvId } : {}),
    stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
    changedFiles: [],
    usage: emptyTokenUsage(),
  };
}

describe('Session Model Policy & Running Lock', () => {
  let collabHome: string;
  let userDshHome: string;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-policy-'));
    userDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-user-dsh-policy-'));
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
        '            reasoningEfforts:',
        '              low: low',
        '              high: high',
        '              max: max',
        '      no-key:',
        '        apiKeyEnv: NO_SUCH_KEY',
        '        displayName: Missing Key',
        '        api: openai-completions',
        '        baseURL: https://nokey.example.com/v1',
        '        models:',
        '          - id: m1',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(userDshHome, '.credentials.yaml'),
      'refs:\n  DEEPSEEK_API_KEY: "ds-1"\n  OPENROUTER_API_KEY: "or-1"\n',
      'utf8',
    );
  });

  afterEach(() => {
    fs.rmSync(collabHome, { recursive: true, force: true });
    fs.rmSync(userDshHome, { recursive: true, force: true });
  });

  it('inherits builtin -> global default -> per-session policy without cross-session pollution', async () => {
    const catalog = await loadModelCatalog({ collabHome, userDshHome, processEnv: {} });

    const initial = loadSessionModelPolicy('sess-alpha', catalog, collabHome);
    expect(initial.source).toBe('builtin-default');
    expect(initial.policy.defaultModelKey).toBe('deepseek-official/deepseek-flash');
    expect(initial.policy.models.map((m) => m.modelKey)).toEqual([
      'deepseek-official/deepseek-flash',
      'deepseek-official/deepseek-v4-pro',
    ]);

    const globalPolicy = validateSessionModelPolicyInput(
      {
        defaultModelKey: 'openrouter/anthropic/claude-opus-4-6',
        models: [
          { modelKey: 'openrouter/anthropic/claude-opus-4-6', reasoningEffort: 'max' },
          { modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' },
        ],
      },
      catalog,
    );
    await saveGlobalDefaultModelPolicy(globalPolicy, collabHome);

    const betaInherited = loadSessionModelPolicy('sess-beta', catalog, collabHome);
    expect(betaInherited.source).toBe('global-default');
    expect(betaInherited.policy.defaultModelKey).toBe('openrouter/anthropic/claude-opus-4-6');

    const alphaCustom = validateSessionModelPolicyInput(
      {
        defaultModelKey: 'deepseek-official/deepseek-v4-pro',
        models: [{ modelKey: 'deepseek-official/deepseek-v4-pro', reasoningEffort: 'high' }],
      },
      catalog,
    );
    await saveSessionModelPolicy('sess-alpha', alphaCustom, collabHome);

    const alphaLoaded = loadSessionModelPolicy('sess-alpha', catalog, collabHome);
    expect(alphaLoaded.source).toBe('session');
    expect(alphaLoaded.policy.defaultModelKey).toBe('deepseek-official/deepseek-v4-pro');

    // sess-beta stays completely unaffected by sess-alpha override
    const betaAgain = loadSessionModelPolicy('sess-beta', catalog, collabHome);
    expect(betaAgain.source).toBe('global-default');
    expect(betaAgain.policy.defaultModelKey).toBe('openrouter/anthropic/claude-opus-4-6');

    // Validation guards
    expect(() => validateSessionModelPolicyInput({ models: [] }, catalog)).toThrow(/Select at least 1/);
    expect(() =>
      validateSessionModelPolicyInput({ models: [{ modelKey: 'no-key/m1' }] }, catalog),
    ).toThrow(/credential.*missing/i);
    expect(() =>
      validateSessionModelPolicyInput(
        {
          models: [{ modelKey: 'deepseek-official/deepseek-flash' }],
          defaultModelKey: 'openrouter/anthropic/claude-opus-4-6',
        },
        catalog,
      ),
    ).toThrow(/must be one of the enabled models/);
  });

  it('locks during RUNNING/WAITING_APPROVAL/WAITING_QUESTION/NEEDS_ASSISTANCE and unlocks when terminal', () => {
    const lineage = ['root-conv', 'child-subagent'];
    for (const activeStatus of [
      'RUNNING',
      'WAITING_APPROVAL',
      'WAITING_QUESTION',
      'NEEDS_ASSISTANCE',
    ] as const) {
      const lock = evaluateSessionLockState(lineage, [
        makeRun('t1', activeStatus, 'child-subagent', 'root-conv'),
      ]);
      expect(lock.locked).toBe(true);
      expect(lock.activeCount).toBe(1);
      expect(lock.activeTaskIds).toEqual(['t1']);
    }

    for (const idleStatus of ['COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED'] as const) {
      const lock = evaluateSessionLockState(lineage, [
        makeRun('t2', idleStatus, 'child-subagent', 'root-conv'),
      ]);
      expect(lock.locked).toBe(false);
      expect(lock.activeCount).toBe(0);
    }

    // Active run in an unrelated conversation does NOT lock this lineage
    const unrelated = evaluateSessionLockState(lineage, [
      makeRun('t3', 'RUNNING', 'other-root'),
    ]);
    expect(unrelated.locked).toBe(false);
  });
});
