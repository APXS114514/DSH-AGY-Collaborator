import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendTimelineEvents,
  clearSessionPlan,
  closeCollabChangeBus,
  emptyTokenUsage,
  getSessionPlanSignature,
  notifyCollabChange,
  postBoardMessage,
  saveSessionPlan,
  upsertBoardMember,
  upsertRunEntry,
} from '@agy-dsh-collab/shared';
import { createSidecarApi } from '../src/sidecar-handlers.js';

describe('sidecar runtime diagnostics', () => {
  const mockSdk = fileURLToPath(new URL('../../../scripts/mock-dsh-sdk-server.mjs', import.meta.url));
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('launches an npm CLI with its SDK profile and reports the CLI release', async () => {
    const pkg = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-cli-'));
    try {
      fs.mkdirSync(path.join(pkg, 'lib'));
      fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ type: 'module' }));
      fs.writeFileSync(path.join(pkg, 'lib', 'bin.js'), [
        "if (process.argv[2] === '--version') console.log('0.3.0-rc.3');",
        "else if (process.argv.slice(2).join(' ') === '--profile sdk') await import(" + JSON.stringify(pathToFileURL(mockSdk).href) + ");",
        "else process.exitCode = 1;",
      ].join('\n'));
      vi.stubEnv('AGY_DSH_SDK_COMMAND', undefined);
      vi.stubEnv('AGY_DSH_ROOT', pkg);
      const api = createSidecarApi({ collabHome: pkg });
      await expect(api.checkRuntime()).resolves.toEqual({ source: 'npm', ready: true, version: '0.3.0-rc.3' });
    } finally {
      fs.rmSync(pkg, { recursive: true, force: true });
    }
  });

  it('shares an isolated SDK handshake without presenting the protocol version as a custom CLI version', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-sc-probe-'));
    try {
      vi.stubEnv('DSH_HOME', home);
      vi.stubEnv('AGY_DSH_SDK_COMMAND', JSON.stringify([process.execPath, mockSdk]));
      const api = createSidecarApi({ collabHome: home });
      const check = api.checkRuntime();
      expect(api.checkRuntime()).toBe(check);
      await expect(check).resolves.toEqual({ source: 'custom', ready: true });
      expect(fs.readdirSync(home)).toEqual([]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('reports a failed SDK launch without exposing the configured command and allows a retry', async () => {
    const missing = fileURLToPath(new URL('./missing-runtime-sentinel', import.meta.url));
    vi.stubEnv('AGY_DSH_SDK_COMMAND', JSON.stringify([missing]));
    const api = createSidecarApi();
    const check = api.checkRuntime();
    const result = await check;
    expect(result).toMatchObject({ ready: false, errorCode: 'launch_failed', error: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain('missing-runtime-sentinel');
    const retry = api.checkRuntime();
    expect(retry).not.toBe(check);
    await expect(retry).resolves.toEqual(result);
    vi.stubEnv('AGY_DSH_SDK_COMMAND', '[]');
    await expect(api.checkRuntime()).resolves.toMatchObject({ source: 'custom', ready: false, errorCode: 'invalid_command' });
  });
});

describe('createSidecarApi', () => {
  let collabHome: string;
  let ws1: string;
  let ws2: string;
  let testAppDataDir: string;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-sc-home-'));
    ws1 = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-sc-ws1-'));
    ws2 = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-sc-ws2-'));
    testAppDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-sc-appdata-'));
    fs.mkdirSync(path.join(testAppDataDir, 'brain'), { recursive: true });

    execFileSync('git', ['init'], { cwd: ws1 });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: ws1 });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: ws1 });
    fs.writeFileSync(path.join(ws1, 'a.txt'), 'line1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: ws1 });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: ws1 });
    fs.writeFileSync(path.join(ws1, 'a.txt'), 'line1\nline2\n', 'utf8');
  });

  afterEach(() => {
    closeCollabChangeBus(collabHome);
    fs.rmSync(collabHome, { recursive: true, force: true });
    fs.rmSync(ws1, { recursive: true, force: true });
    fs.rmSync(ws2, { recursive: true, force: true });
    fs.rmSync(testAppDataDir, { recursive: true, force: true });
  });

  it('supports ETag short-circuiting, workspace filter preserving workspaces, flattened members/tasks, diff fileUri, and deleteRuns', async () => {
    await upsertRunEntry(
      {
        taskId: 'task_sc1',
        title: 'Build sidecar API',
        prompt: 'build api',
        cwd: ws1,
        dshSessionId: 'sess_sc1',
        childSessionIds: ['sub_sc1'],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        status: 'COMPLETED',
        memberName: 'backend-1',
        role: 'Backend Implementer',
        teamEnabled: true,
        members: [
          {
            id: 'sess_sc1',
            name: 'backend-1',
            role: 'Backend Implementer',
            kind: 'executor',
            sessionId: 'sess_sc1',
            status: 'completed',
            updatedAt: '2026-12-02T01:00:00.000Z',
          },
          {
            id: 'sub_sc1',
            name: 'reviewer',
            role: 'Review changes',
            kind: 'subagent',
            sessionId: 'sub_sc1',
            parentSessionId: 'sess_sc1',
            status: 'completed',
            updatedAt: '2026-12-02T01:00:00.000Z',
          },
        ],
        teamTasks: [
          {
            id: 'task-1',
            revision: 2,
            subject: 'Verify API handler',
            status: 'completed',
            owner: 'reviewer',
            blockedBy: [],
            writeScopes: ['src/'],
          },
        ],
        createdAt: '2026-12-02T01:00:00.000Z',
        updatedAt: '2026-12-02T01:01:00.000Z',
        durationMs: 4200,
        stats: { exploredFiles: 1, commandsRun: 1, editedFiles: 1, thoughts: 1, subagents: 1 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      collabHome,
    );

    await upsertRunEntry(
      {
        taskId: 'task_sc2',
        title: 'Active run in ws2',
        prompt: 'active work',
        cwd: ws2,
        dshSessionId: 'sess_sc2',
        childSessionIds: [],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        status: 'RUNNING',
        createdAt: '2026-12-02T01:02:00.000Z',
        updatedAt: '2026-12-02T01:02:10.000Z',
        durationMs: 1000,
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      collabHome,
    );

    await appendTimelineEvents(
      'task_sc1',
      [
        {
          seq: 0,
          id: 'ev_1',
          timestamp: '2026-12-02T01:00:05.000Z',
          kind: 'thought',
          title: 'Thought for 2s',
          hasDetail: true,
          detail: 'full reasoning text',
        },
      ],
      collabHome,
    );

    const api = createSidecarApi({ collabHome, appDataDirs: [testAppDataDir] });
    const snap1 = api.listRunsSnapshot({}) as {
      unchanged: boolean;
      etag: string;
      policySig: string;
      runs: unknown[];
      members: unknown[];
      teamTasks: unknown[];
      workspaces: string[];
    };
    expect(snap1.unchanged).toBe(false);
    expect(typeof snap1.policySig).toBe('string');
    expect(snap1.policySig.length).toBeGreaterThan(0);
    expect(snap1.runs).toHaveLength(2);
    expect(snap1.members).toHaveLength(3);
    expect(snap1.teamTasks).toHaveLength(1);
    expect(snap1.workspaces).toHaveLength(2);

    const snapCached = api.listRunsSnapshot({ etag: snap1.etag });
    expect(snapCached).toEqual({ unchanged: true, etag: snap1.etag });

    const snapFiltered = api.listRunsSnapshot({ cwd: ws1 }) as {
      runs: Array<{ taskId: string }>;
      workspaces: string[];
    };
    expect(snapFiltered.runs.map((r) => r.taskId)).toEqual(['task_sc1']);
    expect(snapFiltered.workspaces).toHaveLength(2);

    const tl1 = api.getTimelineSnapshot({ taskId: 'task_sc1', afterSeq: -1 }) as {
      unchanged: boolean;
      etag: string;
      events: Array<{ id: string }>;
    };
    expect(tl1.events).toHaveLength(1);
    expect(api.getTimelineSnapshot({ taskId: 'task_sc1', afterSeq: -1, etag: tl1.etag })).toEqual({
      unchanged: true,
      etag: tl1.etag,
    });
    expect(api.getTimelineSnapshot({ taskId: 'task_sc1', afterSeq: 0 })).toMatchObject({ events: [] });

    const detail = api.getEventDetail({ taskId: 'task_sc1', eventId: 'ev_1' }) as {
      event?: { detail?: string };
    };
    expect(detail.event?.detail).toBe('full reasoning text');

    const diff = (await api.getDiff({ taskId: 'task_sc1', filePath: 'a.txt' })) as {
      additions: number;
      diff: string;
      fileUri: string;
    };
    expect(diff.additions).toBe(1);
    expect(diff.diff).toContain('+line2');
    expect(diff.fileUri).toMatch(/^file:\/\//);

    const del = (await api.deleteRuns({ mode: 'completed' })) as {
      deletedTaskIds: string[];
      skippedRunningTaskIds: string[];
    };
    expect(del.deletedTaskIds).toEqual(['task_sc1']);
    expect(del.skippedRunningTaskIds).toEqual([]);
  });

  it('scopes listRunsSnapshot by conversationId and supports selective multi-delete by taskIds', async () => {
    const conv1 = 'aaaa1111-1111-4111-8111-111111111111';
    const conv2 = 'bbbb2222-2222-4222-8222-222222222222';
    const appDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-sc-appdata-'));
    try {
      const trDir1 = path.join(appDataDir, 'brain', conv1, '.system_generated', 'logs');
      fs.mkdirSync(trDir1, { recursive: true });
      fs.writeFileSync(
        path.join(trDir1, 'transcript.jsonl'),
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\nSession One Work\n</USER_REQUEST>',
        }) +
          '\n' +
          JSON.stringify({ content: 'taskId=task_c1a' }) +
          '\n',
        'utf8',
      );

      await upsertRunEntry(
        {
          taskId: 'task_c1a',
          title: 'Conv1 Run A',
          prompt: 'run 1a',
          cwd: ws1,
          dshSessionId: 'sess_c1a',
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'COMPLETED',
          createdAt: '2026-12-02T01:00:00.000Z',
          updatedAt: '2026-12-02T01:01:00.000Z',
          durationMs: 1200,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      );
      await upsertRunEntry(
        {
          taskId: 'task_c1b',
          title: 'Conv1 Run B',
          prompt: 'run 1b',
          cwd: ws1,
          agyConversationId: conv1,
          dshSessionId: 'sess_c1b',
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'COMPLETED',
          createdAt: '2026-12-02T01:02:00.000Z',
          updatedAt: '2026-12-02T01:03:00.000Z',
          durationMs: 1500,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      );
      await upsertRunEntry(
        {
          taskId: 'task_c2a',
          title: 'Conv2 Run A',
          prompt: 'run 2a',
          cwd: ws2,
          agyConversationId: conv2,
          dshSessionId: 'sess_c2a',
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'COMPLETED',
          createdAt: '2026-12-02T01:04:00.000Z',
          updatedAt: '2026-12-02T01:05:00.000Z',
          durationMs: 1800,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      );

      const api = createSidecarApi({ collabHome, appDataDirs: [appDataDir] });

      const scoped1 = api.listRunsSnapshot({ conversationId: conv1 }) as {
        scope: string;
        conversationTitle: string;
        totalGlobalRuns: number;
        runs: Array<{ taskId: string }>;
        members: Array<{ taskId: string }>;
      };
      expect(scoped1.scope).toBe('session');
      expect(scoped1.conversationTitle).toBe('Session One Work');
      expect(scoped1.totalGlobalRuns).toBe(3);
      expect(scoped1.runs.map((r) => r.taskId)).toEqual(['task_c1b', 'task_c1a']);
      expect(scoped1.members).toHaveLength(2);

      const scopedOther = api.listRunsSnapshot({ conversationId: 'cccc3333-3333-4333-8333-333333333333' }) as {
        scope: string;
        totalGlobalRuns: number;
        runs: unknown[];
      };
      expect(scopedOther.scope).toBe('session');
      expect(scopedOther.totalGlobalRuns).toBe(3);
      expect(scopedOther.runs).toHaveLength(0);

      // Multi-select delete deletes only chosen taskIds
      const selDel = (await api.deleteRuns({ taskIds: ['task_c1a'] })) as {
        deletedTaskIds: string[];
      };
      expect(selDel.deletedTaskIds).toEqual(['task_c1a']);
      const after = api.listRunsSnapshot({}) as { runs: Array<{ taskId: string }> };
      expect(after.runs.map((r) => r.taskId)).toEqual(['task_c2a', 'task_c1b']);
    } finally {
      fs.rmSync(appDataDir, { recursive: true, force: true });
    }
  });

  it('supports long-poll waitRunsSnapshot wake/timeout and backfills edited line stats on timeline read', async () => {
    const api = createSidecarApi({ collabHome, appDataDirs: [testAppDataDir] });
    await upsertRunEntry(
      {
        taskId: 'task_stats1',
        title: 'Edit stats run',
        prompt: 'Modify file',
        cwd: ws1,
        dshSessionId: 'agy_stats1',
        childSessionIds: [],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        status: 'COMPLETED',
        createdAt: '2026-12-02T01:00:00.000Z',
        updatedAt: '2026-12-02T01:00:10.000Z',
        durationMs: 1200,
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 1, thoughts: 0, subagents: 0 },
        changedFiles: [{ path: 'src/foo.ts', status: 'modified', additions: 7, deletions: 3 }],
        usage: emptyTokenUsage(),
      },
      collabHome,
    );
    await appendTimelineEvents(
      'task_stats1',
      [
        {
          id: 'ev_edit_1',
          taskId: 'task_stats1',
          sessionId: 'agy_stats1',
          seq: 1,
          ts: '2026-12-02T01:00:05.000Z',
          kind: 'edited',
          title: 'Edited foo.ts',
          filePath: 'src/foo.ts',
          hasDetail: true,
        },
      ],
      collabHome,
    );

    const tl = api.getTimelineSnapshot({ taskId: 'task_stats1' }) as {
      events: Array<{ id: string; additions?: number; deletions?: number }>;
    };
    expect(tl.events[0]).toMatchObject({ id: 'ev_edit_1', additions: 7, deletions: 3 });

    const snap = api.listRunsSnapshot({}) as { etag: string; rev?: number };
    const timeoutRes = (await api.waitRunsSnapshot({ etag: snap.etag, waitMs: 350 })) as {
      unchanged?: boolean;
    };
    expect(timeoutRes.unchanged).toBe(true);

    const waitPromise = api.waitRunsSnapshot({ etag: snap.etag, waitMs: 3000 }) as Promise<{
      unchanged?: boolean;
      runs?: Array<{ taskId: string }>;
    }>;
    setTimeout(() => {
      void upsertRunEntry(
        {
          taskId: 'task_stats2',
          title: 'Wakeup run',
          prompt: 'Trigger change bus',
          cwd: ws1,
          dshSessionId: 'agy_stats2',
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'RUNNING',
          createdAt: '2026-12-02T01:01:00.000Z',
          updatedAt: '2026-12-02T01:01:01.000Z',
          durationMs: 100,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      ).then(() => {
        notifyCollabChange(collabHome, 'runs');
      });
    }, 60);

    const woken = await waitPromise;
    expect(woken.unchanged).toBe(false);
    expect(woken.runs?.some((r) => r.taskId === 'task_stats2')).toBe(true);

    const origUserDsh = process.env.AGY_DSH_USER_DSH_HOME;
    const isolatedUserDsh = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sidecar-dsh-'));
    try {
      process.env.AGY_DSH_USER_DSH_HOME = isolatedUserDsh;
      const webDir = path.join(isolatedUserDsh, 'profiles', 'web');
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
          '      unconfigured:',
          '        apiKeyEnv: UNCONFIGURED_KEY',
          '        displayName: Unconfigured',
          '        api: openai-completions',
          '        baseURL: https://missing.example.com/v1',
          '        models:',
          '          - id: locked-out',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(isolatedUserDsh, '.credentials.yaml'),
        'refs:\n  DEEPSEEK_API_KEY: "ds-sc-1"\n  OPENROUTER_API_KEY: "or-sc-1"\n',
        'utf8',
      );

      const models = (await api.getModelsSnapshot({})) as {
        defaults: { model: string; reasoningEffort?: string };
        models: Array<{ modelKey: string }>;
      };
      expect(models.models.map((m) => m.modelKey)).toEqual([
        'deepseek-official/deepseek-flash',
        'deepseek-official/deepseek-v4-pro',
        'openrouter/anthropic/claude-opus-4-6',
        'unconfigured/locked-out',
      ]);

      const saved = (await api.setModelDefaults({
        model: 'deepseek-v4-pro',
        reasoningEffort: 'max',
      })) as { defaults: { provider: string; model: string; modelKey: string; reasoningEffort: string } };
      expect(saved.defaults).toMatchObject({
        provider: 'deepseek-official',
        model: 'deepseek-v4-pro',
        modelKey: 'deepseek-official/deepseek-v4-pro',
        reasoningEffort: 'max',
      });

      // Session Model Pool API + 409 running lock + unlock + ETag change
      const convPool = '11112222-3333-4444-8555-666677778888';
      const initialSnap = api.listRunsSnapshot({ conversationId: convPool }) as { etag: string };

      const missingRes = await api.setSessionModels({
        conversationId: convPool,
        models: [{ modelKey: 'unconfigured/locked-out' }],
      });
      expect(missingRes.status).toBe(400);

      const okRes = await api.setSessionModels({
        conversationId: convPool,
        defaultModelKey: 'openrouter/anthropic/claude-opus-4-6',
        models: [
          { modelKey: 'openrouter/anthropic/claude-opus-4-6', reasoningEffort: 'high' },
          { modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' },
        ],
        saveAsGlobalDefault: true,
      });
      expect(okRes.status).toBe(200);
      expect((okRes.body as { policy: { defaultModelKey: string } }).policy.defaultModelKey).toBe(
        'openrouter/anthropic/claude-opus-4-6',
      );

      const afterPolicySnap = api.listRunsSnapshot({
        conversationId: convPool,
        etag: initialSnap.etag,
      }) as { unchanged: boolean };
      expect(afterPolicySnap.unchanged).toBe(false);

      // Active run in this session locks POST /api/session-models with 409 Conflict
      await upsertRunEntry(
        {
          taskId: 'task_lock_sc',
          title: 'Active Lock Run',
          prompt: 'lock',
          cwd: ws1,
          dshSessionId: 'agy_lock_sc',
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'RUNNING',
          agyConversationId: convPool,
          createdAt: '2026-12-06T01:00:00.000Z',
          updatedAt: '2026-12-06T01:00:01.000Z',
          durationMs: 50,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      );
      const lockedRes = await api.setSessionModels({
        conversationId: convPool,
        models: [{ modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' }],
      });
      expect(lockedRes.status).toBe(409);
      expect((lockedRes.body as { code?: string }).code).toBe('SESSION_LOCKED');

      // Completion unlocks -> 200 OK
      await upsertRunEntry(
        {
          taskId: 'task_lock_sc',
          title: 'Active Lock Run',
          prompt: 'lock',
          cwd: ws1,
          dshSessionId: 'agy_lock_sc',
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'COMPLETED',
          agyConversationId: convPool,
          createdAt: '2026-12-06T01:00:00.000Z',
          updatedAt: '2026-12-06T01:00:05.000Z',
          durationMs: 120,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        collabHome,
      );
      const unlockedRes = await api.setSessionModels({
        conversationId: convPool,
        models: [{ modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' }],
      });
      expect(unlockedRes.status).toBe(200);
    } finally {
      if (origUserDsh === undefined) delete process.env.AGY_DSH_USER_DSH_HOME;
      else process.env.AGY_DSH_USER_DSH_HOME = origUserDsh;
      fs.rmSync(isolatedUserDsh, { recursive: true, force: true });
    }

    const origCfg = process.env.AGY_CONFIG_PATH;
    const cfgPath = path.join(collabHome, 'agy-config.json');
    try {
      process.env.AGY_CONFIG_PATH = cfgPath;
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({ userSettings: { conversationWidth: 'CONVERSATION_WIDTH_WIDE' } }),
      );
      const wideSnap = api.listRunsSnapshot({}) as { etag: string; conversationWidth: string };
      expect(wideSnap.conversationWidth).toBe('wide');
      const wideTl = api.getTimelineSnapshot({ taskId: 'task_stats1' }) as { conversationWidth: string };
      expect(wideTl.conversationWidth).toBe('wide');

      fs.writeFileSync(
        cfgPath,
        JSON.stringify({ userSettings: { conversationWidth: 'CONVERSATION_WIDTH_FILL' } }),
      );
      const fillSnap = api.listRunsSnapshot({ etag: wideSnap.etag }) as {
        unchanged: boolean;
        conversationWidth?: string;
      };
      expect(fillSnap.unchanged).toBe(false);
      expect(fillSnap.conversationWidth).toBe('fill');
    } finally {
      if (origCfg === undefined) delete process.env.AGY_CONFIG_PATH;
      else process.env.AGY_CONFIG_PATH = origCfg;
    }
  }, 15_000);

  it('exposes session plan snapshots and invalidates runs etag when plan.json is saved or cleared', async () => {
    const convId = 'dddd4444-4444-4444-8444-444444444444';
    const api = createSidecarApi({ collabHome, appDataDirs: [testAppDataDir] });

    const globalPlanSnap = api.getSessionPlanSnapshot({});
    expect(globalPlanSnap.status).toBe(200);
    expect(globalPlanSnap.body.scope).toBe('global');
    expect(globalPlanSnap.body.conversationId).toBeNull();
    expect(globalPlanSnap.body.rootConversationId).toBeNull();
    expect(globalPlanSnap.body.plan).toBeNull();
    expect(globalPlanSnap.body.planSig).toBe('missing');

    const snap0 = api.listRunsSnapshot({ conversationId: convId }) as {
      unchanged: boolean;
      etag: string;
      planSig: string;
      sessionPlan: unknown;
    };
    expect(snap0.unchanged).toBe(false);
    expect(snap0.planSig).toBe(`${convId}|missing`);
    expect(snap0.sessionPlan).toBeNull();

    const emptyPlanSnap = api.getSessionPlanSnapshot({ conversationId: convId });
    expect(emptyPlanSnap.status).toBe(200);
    expect(emptyPlanSnap.body.scope).toBe('session');
    expect(emptyPlanSnap.body.conversationId).toBe(convId);
    expect(emptyPlanSnap.body.rootConversationId).toBe(convId);
    expect(emptyPlanSnap.body.plan).toBeNull();
    expect(emptyPlanSnap.body.planSig).toBe(`${convId}|missing`);

    const saved = await saveSessionPlan(
      convId,
      {
        title: 'Sidecar Plan',
        goal: { title: 'Sidecar Plan Goal', line: 'plan line' },
        tasks: { t1: 'task one' },
        threads: [{ id: 'w1', title: 'Worker 1', tasks: ['a'] }],
      },
      collabHome,
    );

    const snap1 = api.listRunsSnapshot({ conversationId: convId, etag: snap0.etag }) as {
      unchanged: boolean;
      etag: string;
      planSig: string;
      sessionPlan: { title?: string; threads?: Array<{ id: string }> } | null;
    };
    expect(snap1.unchanged).toBe(false);
    expect(snap1.planSig).toBe(getSessionPlanSignature(convId, collabHome));
    expect(snap1.planSig).not.toBe('missing');
    expect(snap1.sessionPlan?.title).toBe('Sidecar Plan');
    expect(snap1.sessionPlan?.threads?.map((t) => t.id)).toEqual(['w1']);

    const planSnap = api.getSessionPlanSnapshot({ conversationId: convId });
    expect(planSnap.status).toBe(200);
    expect(planSnap.body.plan).toEqual(saved);
    expect(planSnap.body.planSig).toBe(snap1.planSig);

    const snap1Cached = api.listRunsSnapshot({ conversationId: convId, etag: snap1.etag });
    expect(snap1Cached).toEqual({ unchanged: true, etag: snap1.etag });

    expect(clearSessionPlan(convId, collabHome)).toBe(true);

    const snap2 = api.listRunsSnapshot({ conversationId: convId, etag: snap1.etag }) as {
      unchanged: boolean;
      etag: string;
      planSig: string;
      sessionPlan: unknown;
    };
    expect(snap2.unchanged).toBe(false);
    expect(snap2.planSig).toBe(`${convId}|missing`);
    expect(snap2.sessionPlan).toBeNull();

    const clearedPlanSnap = api.getSessionPlanSnapshot({ conversationId: convId });
    expect(clearedPlanSnap.status).toBe(200);
    expect(clearedPlanSnap.body.plan).toBeNull();
    expect(clearedPlanSnap.body.planSig).toBe(`${convId}|missing`);
  });

  it('enriches BoardSummary with project, session, and cwd metadata from runs, plan.json, and members, and filters by cwd', async () => {
    const convRun = 'conv-board-run-1';
    const convPlan = 'conv-board-plan-2';
    const convMem = 'conv-board-mem-3';

    await upsertRunEntry(
      {
        taskId: 'task_b1',
        title: 'Run linked to board',
        prompt: 'board work',
        cwd: ws1,
        dshSessionId: 'sess_b1',
        childSessionIds: [],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        agyConversationId: convRun,
        agyConversationTitle: 'Alpha Session',
        agyProjectId: 'proj-alpha',
        agyProjectName: 'Alpha Project',
        boardId: 'board-run',
        status: 'COMPLETED',
        createdAt: '2026-12-03T01:00:00.000Z',
        updatedAt: '2026-12-03T01:01:00.000Z',
        durationMs: 1200,
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      collabHome,
    );
    postBoardMessage(
      {
        boardId: 'board-run',
        author: 'worker-1',
        authorKind: 'dsh',
        taskId: 'task_b1',
        channel: '#main',
        body: 'run-linked message',
      },
      collabHome,
    );

    await saveSessionPlan(
      convPlan,
      {
        title: 'Plan Only Session',
        goal: { title: 'Goal' },
        boardId: 'board-plan',
      },
      collabHome,
    );
    postBoardMessage(
      {
        boardId: 'board-plan',
        author: 'boss',
        authorKind: 'boss',
        channel: 'main',
        body: 'plan-linked message',
      },
      collabHome,
    );

    upsertBoardMember(
      'board-mem',
      {
        name: 'mem-only',
        kind: 'dsh',
        conversationId: convMem,
        channel: 'main',
        status: 'active',
      },
      collabHome,
    );

    const api = createSidecarApi({ collabHome, appDataDirs: [testAppDataDir] });
    const allSnap = api.listRunsSnapshot({}) as {
      boards: Array<{
        boardId: string;
        cwd?: string;
        agyProjectId?: string;
        agyProjectName?: string;
        agyConversationId?: string;
        agyConversationTitle?: string;
        channels: string[];
      }>;
    };
    const byId = new Map(allSnap.boards.map((b) => [b.boardId, b]));
    expect(byId.get('board-run')).toMatchObject({
      cwd: ws1,
      agyProjectId: 'proj-alpha',
      agyProjectName: 'Alpha Project',
      agyConversationId: convRun,
      agyConversationTitle: 'Alpha Session',
      channels: ['main'],
    });
    expect(byId.get('board-plan')?.agyConversationId).toBe(convPlan);
    expect(byId.get('board-mem')?.agyConversationId).toBe(convMem);

    const filteredWs1 = api.listRunsSnapshot({ cwd: ws1 }) as { boards: Array<{ boardId: string }> };
    expect(filteredWs1.boards.map((b) => b.boardId)).toEqual(['board-run']);

    const filteredWs2 = api.listRunsSnapshot({ cwd: ws2 }) as { boards: Array<{ boardId: string }> };
    expect(filteredWs2.boards).toEqual([]);

    const boardsOnly = api.listBoardsSnapshot({}) as { boards: Array<{ boardId: string; agyProjectId?: string }> };
    expect(boardsOnly.boards.find((b) => b.boardId === 'board-run')?.agyProjectId).toBe('proj-alpha');
  });
});
