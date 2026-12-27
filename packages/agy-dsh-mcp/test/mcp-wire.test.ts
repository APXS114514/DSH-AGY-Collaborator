import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverBundlePath = path.resolve(__dirname, '..', 'dist', 'mcp-server.mjs');

describe('MCP Wire Protocol', () => {
  let tempHome: string | undefined;
  let userDshHome: string | undefined;
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close().catch(() => undefined);
    if (tempHome) fs.rmSync(tempHome, { recursive: true, force: true });
    if (userDshHome) fs.rmSync(userDshHome, { recursive: true, force: true });
  });

  it('exposes 17 model tools, 12 app-only tools, ui:// resource, and session model pool controls', async () => {
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-wire-'));
    userDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-wire-user-'));
    fs.writeFileSync(
      path.join(userDshHome, '.credentials.yaml'),
      'refs:\n  DEEPSEEK_API_KEY: "ds-wire-test"\n',
      'utf8',
    );
    const agyCfgPath = path.join(tempHome, 'agy-config.json');
    fs.writeFileSync(
      agyCfgPath,
      JSON.stringify({ userSettings: { conversationWidth: 'CONVERSATION_WIDTH_FILL' } }),
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverBundlePath],
      env: {
        ...process.env,
        AGY_DSH_COLLAB_HOME: tempHome,
        AGY_DSH_USER_DSH_HOME: userDshHome,
        AGY_CONFIG_PATH: agyCfgPath,
      },
    });
    client = new Client({ name: 'wire-test-client', version: '0.1.0' });
    await client.connect(transport);
    expect(client.getInstructions()).toContain('dsh_list_models');
    expect(client.getInstructions()).toContain('NEEDS_ASSISTANCE');

    const toolsRes = await client.listTools();
    const names = toolsRes.tools.map((t) => t.name);
    expect(names).toEqual([
      'dsh_dispatch',
      'dsh_wait',
      'dsh_send_message',
      'dsh_set_permission',
      'dsh_worktree',
      'dsh_list_members',
      'dsh_list_models',
      'dsh_set_session_models',
      'dsh_decide_approval',
      'dsh_answer_question',
      'dsh_cancel',
      'dsh_board_post',
      'dsh_board_read',
      'dsh_board_wait',
      'dsh_board_members',
      'dsh_plan_swarm',
      'dsh_open_board',
      'dsh_app_list_runs',
      'dsh_app_get_timeline',
      'dsh_app_get_event_detail',
      'dsh_app_get_diff',
      'dsh_app_delete_runs',
      'dsh_app_list_boards',
      'dsh_app_get_board',
      'dsh_app_wait_change',
      'dsh_app_get_models',
      'dsh_app_set_defaults',
      'dsh_app_get_session_models',
      'dsh_app_set_session_models',
    ]);

    const appOnly = toolsRes.tools.filter((t) => t.name.startsWith('dsh_app_'));
    for (const t of appOnly) {
      expect((t as { _meta?: { ui?: { visibility?: string[] } } })._meta?.ui?.visibility).toEqual(['app']);
    }

    const boardTool = toolsRes.tools.find((t) => t.name === 'dsh_open_board') as {
      _meta?: { ui?: { resourceUri?: string }; 'com.google.antigravity/ui'?: { entrypoints?: unknown[] } };
    };
    expect(boardTool._meta?.ui?.resourceUri).toBe('ui://agy-dsh-collab/app.html');
    expect(boardTool._meta?.['com.google.antigravity/ui']?.entrypoints).toEqual([
      { type: 'global', title: 'DSH Collab' },
    ]);

    const resList = await client.listResources();
    expect(resList.resources[0]?.uri).toBe('ui://agy-dsh-collab/app.html');
    expect(resList.resources[0]?.mimeType).toBe('text/html;profile=mcp-app');

    const readRes = await client.readResource({ uri: 'ui://agy-dsh-collab/app.html' });
    const content0 = readRes.contents[0] as {
      mimeType?: string;
      text?: string;
      _meta?: {
        ui?: { csp?: { resourceDomains?: string[] } };
        'com.google.antigravity/ui'?: { scrollable?: boolean };
      };
    };
    expect(content0?.mimeType).toBe('text/html;profile=mcp-app');
    expect(content0?.text).toContain('DSH Collab');
    expect(content0?.text).toContain('data-width="fill"');
    expect(content0?._meta?.ui?.csp?.resourceDomains).toEqual([
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com',
    ]);
    expect(content0?._meta?.['com.google.antigravity/ui']?.scrollable).toBe(false);

    const boardCall = await client.callTool({ name: 'dsh_open_board', arguments: {} });
    expect(boardCall.isError).not.toBe(true);
    expect((boardCall.structuredContent as { view?: string; conversationWidth?: string })?.view).toBe('board');
    expect((boardCall.structuredContent as { conversationWidth?: string })?.conversationWidth).toBe('fill');

    // Verify dsh_wait no longer attaches duplicate inline UI while dsh_dispatch keeps it
    const dispatchTool = toolsRes.tools.find((t) => t.name === 'dsh_dispatch') as {
      _meta?: { ui?: { resourceUri?: string } };
    };
    const waitTool = toolsRes.tools.find((t) => t.name === 'dsh_wait') as {
      _meta?: unknown;
    };
    expect(dispatchTool._meta?.ui?.resourceUri).toBe('ui://agy-dsh-collab/app.html');
    expect(waitTool._meta).toBeUndefined();

    // Static Swarm plan tool: save -> overwrite -> clear round-trip (with inline Swarm card UI)
    const planTool = toolsRes.tools.find((t) => t.name === 'dsh_plan_swarm') as {
      _meta?: { ui?: { resourceUri?: string } };
      description?: string;
    };
    expect(planTool).toBeDefined();
    expect(planTool._meta?.ui?.resourceUri).toBe('ui://agy-dsh-collab/app.html');
    expect(planTool.description).toContain('plan.json');

    const planConvId = 'wire-plan-conv-1';
    const expectedPlanPath = path.join(tempHome, 'sessions', planConvId, 'plan.json');
    const planOpenBoard = '[Open DSH Collab](sidecar://agy-dsh-collab/dsh_board/)';

    const planSaveCall = await client.callTool({
      name: 'dsh_plan_swarm',
      arguments: {
        conversationId: planConvId,
        title: 'Checkpoint 2 Swarm',
        goal: { title: 'Ship Plan B', line: 'shared + MCP + sidecar' },
        tasks: { t1: 'Backend', t2: 'UI' },
        threads: [
          { id: 'w1', title: 'Backend Worker', goal: 'implement shared plan', tasks: ['plan.ts'] },
          { id: 'w2', title: 'UI Worker', tasks: ['overview'] },
        ],
        boardId: 'board-plan-1',
        supervisorName: 'boss',
      },
    });
    expect(planSaveCall.isError).not.toBe(true);
    const planSave = planSaveCall.structuredContent as {
      view?: string;
      rev?: number;
      runs?: unknown[];
      rootConversationId?: string;
      plan?: {
        title?: string;
        goal?: { title?: string; line?: string };
        tasks?: Record<string, string>;
        threads?: Array<{ id?: string; title?: string; tasks?: string[] }>;
        boardId?: string;
        supervisorName?: string;
      };
      planPath?: string;
      openBoard?: string;
    };
    expect(planSave.view).toBe('swarm');
    expect(typeof planSave.rev).toBe('number');
    expect(Array.isArray(planSave.runs)).toBe(true);
    expect(planSave.rootConversationId).toBe(planConvId);
    expect(planSave.plan?.title).toBe('Checkpoint 2 Swarm');
    expect(planSave.plan?.goal).toEqual({ title: 'Ship Plan B', line: 'shared + MCP + sidecar' });
    expect(planSave.plan?.tasks).toEqual({ t1: 'Backend', t2: 'UI' });
    expect(planSave.plan?.threads?.map((t) => t.id)).toEqual(['w1', 'w2']);
    expect(planSave.plan?.threads?.[0]?.tasks).toEqual(['plan.ts']);
    expect(planSave.plan?.boardId).toBe('board-plan-1');
    expect(planSave.plan?.supervisorName).toBe('boss');
    expect(planSave.planPath).toBe(expectedPlanPath);
    expect(planSave.openBoard).toBe(planOpenBoard);
    expect(fs.existsSync(expectedPlanPath)).toBe(true);

    const planOverwriteCall = await client.callTool({
      name: 'dsh_plan_swarm',
      arguments: {
        conversationId: planConvId,
        title: 'Checkpoint 2 Swarm v2',
        goal: { title: 'Ship Plan B v2' },
        threads: [{ id: 'w3', title: 'Reviewer', tasks: ['verify'] }],
      },
    });
    expect(planOverwriteCall.isError).not.toBe(true);
    const planOverwrite = planOverwriteCall.structuredContent as {
      plan?: { title?: string; threads?: Array<{ id?: string }> };
      openBoard?: string;
    };
    expect(planOverwrite.plan?.title).toBe('Checkpoint 2 Swarm v2');
    expect(planOverwrite.plan?.threads?.map((t) => t.id)).toEqual(['w3']);
    expect(planOverwrite.openBoard).toBe(planOpenBoard);

    const planMissingGoalCall = await client.callTool({
      name: 'dsh_plan_swarm',
      arguments: { conversationId: planConvId },
    });
    expect(planMissingGoalCall.isError).toBe(true);

    // Seed a child subagent run to confirm dsh_app_get_timeline resolves lineageRole
    // and dsh_app_list_runs returns scopedRuns + plan for rootConversationId.
    const runsDir = path.join(tempHome, 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    const subTaskId = 'task_sub_lineage_1';
    fs.writeFileSync(
      path.join(runsDir, `${subTaskId}.meta.json`),
      JSON.stringify({
        taskId: subTaskId,
        dshSessionId: 'dsh_sub_lineage_1',
        title: 'Subagent QA run',
        prompt: 'Check lineageRole resolution',
        cwd: tempHome,
        agyConversationId: 'child-conv-1',
        parentConversationId: planConvId,
        rootConversationId: planConvId,
        memberName: 'qa-checker',
        role: 'Verifier',
        boardId: 'board-plan-1',
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        reasoningEffort: 'high',
        permissionMode: 'read-only',
        workspaceMode: 'inherit',
        status: 'COMPLETED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durationMs: 1200,
        changedFiles: [],
        members: [],
        teamTasks: [],
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, totalTokens: 0 },
      }),
      'utf8',
    );
    const scopedListRunsCall = await client.callTool({
      name: 'dsh_app_list_runs',
      arguments: { rootConversationId: planConvId, boardId: 'board-plan-1' },
    });
    expect(scopedListRunsCall.isError).not.toBe(true);
    const scopedListRuns = scopedListRunsCall.structuredContent as {
      scopedRuns?: Array<{ taskId?: string; lineageRole?: string }>;
      plan?: { title?: string } | null;
    };
    expect(scopedListRuns.plan?.title).toBe('Checkpoint 2 Swarm v2');
    expect(scopedListRuns.scopedRuns?.map((r) => r.taskId)).toContain(subTaskId);

    const timelineCall = await client.callTool({
      name: 'dsh_app_get_timeline',
      arguments: { taskId: subTaskId },
    });
    expect(timelineCall.isError).not.toBe(true);
    expect(
      (timelineCall.structuredContent as { run?: { lineageRole?: string } })?.run?.lineageRole,
    ).toBe('subagent');

    const planClearCall = await client.callTool({
      name: 'dsh_plan_swarm',
      arguments: { conversationId: planConvId, clear: true },
    });
    expect(planClearCall.isError).not.toBe(true);
    const planClear = planClearCall.structuredContent as {
      view?: string;
      rootConversationId?: string;
      cleared?: boolean;
      plan?: unknown;
      planPath?: string;
      openBoard?: string;
    };
    expect(planClear.view).toBe('swarm');
    expect(planClear.rootConversationId).toBe(planConvId);
    expect(planClear.cleared).toBe(true);
    expect(planClear.plan).toBeNull();
    expect(planClear.planPath).toBe(expectedPlanPath);
    expect(planClear.openBoard).toBe(planOpenBoard);
    expect(fs.existsSync(expectedPlanPath)).toBe(false);

    const waitCall = await client.callTool({
      name: 'dsh_app_wait_change',
      arguments: { sinceRev: 999999, timeoutMs: 400 },
    });
    expect(waitCall.isError).not.toBe(true);
    expect((waitCall.structuredContent as { changed?: boolean; scope?: string })).toMatchObject({
      changed: false,
      scope: 'timeout',
    });

    const listModelsCall = await client.callTool({ name: 'dsh_list_models', arguments: {} });
    expect(listModelsCall.isError).not.toBe(true);
    const catalog = listModelsCall.structuredContent as {
      provider?: string;
      defaults?: { model?: string; reasoningEffort?: string };
      models?: Array<{ id?: string }>;
    };
    expect(catalog.provider).toBe('deepseek-official');
    expect(catalog.models?.map((m) => m.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);

    const setSessionRes = await client.callTool({
      name: 'dsh_set_session_models',
      arguments: {
        conversationId: 'wire-conv-1',
        defaultModelKey: 'deepseek-official/deepseek-v4-pro',
        models: [{ modelKey: 'deepseek-official/deepseek-v4-pro', reasoningEffort: 'high' }],
      },
    });
    expect(setSessionRes.isError).not.toBe(true);
    expect(
      (setSessionRes.structuredContent as { policy?: { defaultModelKey?: string } })?.policy
        ?.defaultModelKey,
    ).toBe('deepseek-official/deepseek-v4-pro');

    const scopedListRes = await client.callTool({
      name: 'dsh_list_models',
      arguments: { conversationId: 'wire-conv-1' },
    });
    expect(scopedListRes.isError).not.toBe(true);
    expect(
      (scopedListRes.structuredContent as { models?: Array<{ modelKey?: string }> })?.models?.map(
        (m) => m.modelKey,
      ),
    ).toEqual(['deepseek-official/deepseek-v4-pro']);

    const setDefaultsCall = await client.callTool({
      name: 'dsh_app_set_defaults',
      arguments: { model: 'deepseek-v4-pro', reasoningEffort: 'max' },
    });
    expect(setDefaultsCall.isError).not.toBe(true);
    expect((setDefaultsCall.structuredContent as { defaults?: unknown }).defaults).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      modelKey: 'deepseek-official/deepseek-v4-pro',
      reasoningEffort: 'max',
    });

    const getSessionModelsGlobalCall = await client.callTool({
      name: 'dsh_app_get_session_models',
      arguments: {},
    });
    expect(getSessionModelsGlobalCall.isError).not.toBe(true);
    const globalModelsView = getSessionModelsGlobalCall.structuredContent as {
      scope?: string;
      conversationId?: string | null;
      rootConversationId?: string | null;
      locked?: boolean;
      activeTaskIds?: string[];
      providers?: Array<{ provider?: string }>;
      models?: Array<{ modelKey?: string }>;
    };
    expect(globalModelsView.scope).toBe('global');
    expect(globalModelsView.conversationId).toBeNull();
    expect(globalModelsView.rootConversationId).toBeNull();
    expect(globalModelsView.locked).toBe(false);
    expect(globalModelsView.activeTaskIds).toEqual([]);
    expect(globalModelsView.providers?.length).toBeGreaterThan(0);

    const getSessionModelsScopedCall = await client.callTool({
      name: 'dsh_app_get_session_models',
      arguments: { conversationId: 'wire-conv-1' },
    });
    expect(getSessionModelsScopedCall.isError).not.toBe(true);
    const scopedModelsView = getSessionModelsScopedCall.structuredContent as {
      scope?: string;
      conversationId?: string | null;
      rootConversationId?: string | null;
      policy?: { defaultModelKey?: string };
    };
    expect(scopedModelsView.scope).toBe('session');
    expect(scopedModelsView.conversationId).toBe('wire-conv-1');
    expect(scopedModelsView.rootConversationId).toBe('wire-conv-1');
    expect(scopedModelsView.policy?.defaultModelKey).toBe('deepseek-official/deepseek-v4-pro');

    const appSetSessionCall = await client.callTool({
      name: 'dsh_app_set_session_models',
      arguments: {
        conversationId: 'wire-conv-1',
        defaultModelKey: 'deepseek-official/deepseek-flash',
        models: [{ modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' }],
      },
    });
    expect(appSetSessionCall.isError).not.toBe(true);
    const appSetSessionView = appSetSessionCall.structuredContent as {
      scope?: string;
      policy?: { defaultModelKey?: string; models?: Array<{ modelKey?: string; reasoningEffort?: string }> };
      providers?: Array<{ provider?: string }>;
      models?: Array<{ modelKey?: string }>;
    };
    expect(appSetSessionView.scope).toBe('session');
    expect(appSetSessionView.policy?.defaultModelKey).toBe('deepseek-official/deepseek-flash');
    expect(appSetSessionView.policy?.models).toHaveLength(1);
    expect(appSetSessionView.policy?.models?.[0]?.modelKey).toBe('deepseek-official/deepseek-flash');
    expect(appSetSessionView.policy?.models?.[0]?.reasoningEffort).toBe('high');
    expect(appSetSessionView.providers?.map((p) => p.provider)).toContain('deepseek-official');
    expect(appSetSessionView.models?.map((m) => m.modelKey)).toEqual([
      'deepseek-official/deepseek-flash',
      'deepseek-official/deepseek-v4-pro',
    ]);

    const appSetSessionGlobalCall = await client.callTool({
      name: 'dsh_app_set_session_models',
      arguments: {
        conversationId: 'wire-conv-1',
        saveAsGlobalDefault: true,
        defaultModelKey: 'deepseek-official/deepseek-v4-pro',
        models: [
          { modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' },
          { modelKey: 'deepseek-official/deepseek-v4-pro', reasoningEffort: 'high' },
        ],
      },
    });
    expect(appSetSessionGlobalCall.isError).not.toBe(true);
    const appSetSessionGlobalView = appSetSessionGlobalCall.structuredContent as {
      policy?: { defaultModelKey?: string; models?: Array<{ modelKey?: string }> };
      defaults?: { modelKey?: string };
      providers?: Array<{ provider?: string }>;
      models?: Array<{ modelKey?: string }>;
    };
    expect(appSetSessionGlobalView.policy?.defaultModelKey).toBe('deepseek-official/deepseek-v4-pro');
    expect(appSetSessionGlobalView.policy?.models?.map((m) => m.modelKey)).toEqual([
      'deepseek-official/deepseek-flash',
      'deepseek-official/deepseek-v4-pro',
    ]);
    expect(appSetSessionGlobalView.defaults?.modelKey).toBe('deepseek-official/deepseek-v4-pro');
    expect(appSetSessionGlobalView.providers?.map((p) => p.provider)).toContain('deepseek-official');
    expect(appSetSessionGlobalView.models?.map((m) => m.modelKey)).toEqual([
      'deepseek-official/deepseek-flash',
      'deepseek-official/deepseek-v4-pro',
    ]);

    const globalDefaultCall = await client.callTool({
      name: 'dsh_app_get_session_models',
      arguments: {},
    });
    expect(globalDefaultCall.isError).not.toBe(true);
    expect(
      (globalDefaultCall.structuredContent as { defaults?: { modelKey?: string } }).defaults?.modelKey,
    ).toBe('deepseek-official/deepseek-v4-pro');

    // A first read can inherit Pro before the Models UI saves a Flash override for this conversation.
    const conversationId = 'wire-new-session';
    const list = { name: 'dsh_list_models', arguments: { conversationId, includeAll: true } };
    const inherited = await client.callTool(list);
    expect(inherited.structuredContent).toMatchObject({
      rootConversationId: conversationId,
      policySource: 'global-default',
      defaults: { model: 'deepseek-v4-pro' },
    });
    expect(inherited.content).toMatchObject([{ text: expect.stringContaining('scope=session | policySource=global-default') }]);
    expect(fs.existsSync(path.join(tempHome, 'sessions', conversationId, 'model-policy.json'))).toBe(false);
    const saved = await client.callTool({
      name: 'dsh_app_set_session_models',
      arguments: {
        conversationId,
        defaultModelKey: 'deepseek-official/deepseek-flash',
        models: [{ modelKey: 'deepseek-official/deepseek-flash', reasoningEffort: 'high' }],
      },
    });
    expect(saved.isError).not.toBe(true);
    const updated = await client.callTool(list);
    expect(updated.structuredContent).toMatchObject({ policySource: 'session', defaults: { model: 'deepseek-flash' } });
    const { updatedAt } = (saved.structuredContent as { policy: { updatedAt: string } }).policy;
    expect(updated.content).toMatchObject([{ text: expect.stringContaining(`scope=session | policySource=session | policyUpdatedAt=${updatedAt}`) }]);
    const global = await client.callTool({ name: 'dsh_list_models', arguments: {} });
    expect(global.structuredContent).toMatchObject({ policySource: 'global-default', defaults: { model: 'deepseek-v4-pro' } });
    expect(global.content).toMatchObject([{ text: expect.stringContaining('scope=global | policySource=global-default') }]);

    // Reading legacy policies without updatedAt must not make the policy appear newly saved.
    for (const file of [path.join(tempHome, 'config.json'), path.join(tempHome, 'sessions', conversationId, 'model-policy.json')]) {
      const config = JSON.parse(fs.readFileSync(file, 'utf8'));
      delete (config.defaultModelPolicy ?? config).updatedAt;
      fs.writeFileSync(file, JSON.stringify(config));
      fs.utimesSync(file, 1700000000, 1700000000);
      const legacy = await client.callTool({ name: 'dsh_list_models', arguments: config.defaultModelPolicy ? {} : { conversationId } });
      expect(legacy.content).toMatchObject([{ text: expect.stringContaining('policyUpdatedAt=2023-11-14T22:13:20.000Z') }]);
    }
  });
});
