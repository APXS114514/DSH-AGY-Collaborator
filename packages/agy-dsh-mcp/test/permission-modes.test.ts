import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCollabPaths, locateDshBin } from '@agy-dsh-collab/shared';
import {
  DshSdkClient,
  ensureAgentTeamPatchFile,
  ensureAutoReviewPatchFile,
  ensureBoardMcpPatchFile,
  ensureProviderPatchFile,
} from '../src/dsh-sdk-client.js';
import { TaskManager } from '../src/task-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mockSdkPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'mock-dsh-sdk-server.mjs');
const realDshBin = locateDshBin();

describe('Permission presets and safety guardrails', () => {
  let collabHome: string;
  let workspaceDir: string;
  let manager: TaskManager;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-perm-home-'));
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-perm-ws-'));
    manager = new TaskManager({
      collabHome,
      sdkCommandOverride: [process.execPath, mockSdkPath],
    });
  });

  afterEach(async () => {
    await manager.shutdownAll();
    fs.rmSync(collabHome, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 });
    fs.rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 });
  });

  it('enforces danger-full-access confirmation redline on dispatch and setPermission', async () => {
    await expect(
      manager.dispatch({
        prompt: 'Run check no-escalate',
        cwd: workspaceDir,
        permissionMode: 'danger-full-access',
      }),
    ).rejects.toThrow(/danger-full-access/i);

    const run = await manager.dispatch({
      prompt: 'Run check no-escalate',
      cwd: workspaceDir,
      permissionMode: 'read-only',
      maxWaitMs: 10_000,
    });
    expect(run.permissionMode).toBe('read-only');
    expect(run.status).toBe('COMPLETED');
    if (process.platform === 'win32') expect(run.summary).toContain('[Windows read-only]');

    await expect(
      manager.setPermission({
        taskId: run.taskId,
        permissionMode: 'danger-full-access',
      }),
    ).rejects.toThrow(/confirmDangerFullAccess=true/i);

    const allowedFull = await manager.dispatch({
      prompt: 'Run check no-escalate',
      cwd: workspaceDir,
      permissionMode: 'danger-full-access',
      confirmDangerFullAccess: true,
      maxWaitMs: 10_000,
    });
    expect(allowedFull.permissionMode).toBe('danger-full-access');
    expect(allowedFull.status).toBe('COMPLETED');
    expect(allowedFull.summary).not.toContain('[Windows read-only]');
  });

  it('switches permission presets mid-session (workspace-write -> auto / read-only) via /permission', async () => {
    const first = await manager.dispatch({
      prompt: 'Run check [SLEEP_MS=250] no-escalate',
      cwd: workspaceDir,
      permissionMode: 'workspace-write',
      wait: false,
    });
    expect(first.permissionMode).toBe('workspace-write');

    const switched = await manager.setPermission({
      taskId: first.taskId,
      permissionMode: 'auto',
    });
    expect(switched.permissionMode).toBe('auto');

    const done = await manager.waitForBoundary(first.taskId, 10_000);
    expect(done.status).toBe('COMPLETED');
    expect(done.permissionMode).toBe('auto');

    const events = manager.getTimeline(first.taskId).events;
    expect(events.some((e) => e.kind === 'permission' && e.title.includes('auto'))).toBe(true);
  });

  it('generates valid DSH 0.3.0-rc.2 sdk patches for auto-review, agent-team, provider, and collab-board MCP', () => {
    const paths = getCollabPaths(collabHome);
    const autoPatch = ensureAutoReviewPatchFile(paths.dshHomeDir);
    const teamPatch = ensureAgentTeamPatchFile(paths.dshHomeDir);
    const providerPatch = ensureProviderPatchFile(paths.root, 'test-relay', {
      displayName: 'Test Relay',
      apiKeyEnv: 'TEST_RELAY_API_KEY',
      api: 'openai-completions',
      baseURL: 'https://example.com/v1',
      models: [
        {
          id: 'test-model',
          name: 'test-model',
          contextWindow: 128_000,
          maxTokens: 16_000,
          input: ['text'],
          reasoningEfforts: { off: null, high: 'high' },
        },
      ],
    });
    const boardPatch = ensureBoardMcpPatchFile(paths.dshHomeDir, {
      taskId: 'task_patch_test',
      mcpServerPath: path.resolve(__dirname, '..', 'dist', 'mcp-server.mjs'),
      collabHome,
      boardId: 'board-check',
      author: 'worker-check',
      channel: 'main',
    });

    expect(fs.existsSync(autoPatch)).toBe(true);
    expect(fs.existsSync(teamPatch)).toBe(true);
    expect(fs.existsSync(providerPatch)).toBe(true);
    expect(fs.existsSync(boardPatch)).toBe(true);

    if (realDshBin && fs.existsSync(realDshBin)) {
      const dumped = execFileSync(
        process.execPath,
        [
          realDshBin,
          '--profile',
          'sdk',
          '--patch',
          autoPatch,
          '--patch',
          teamPatch,
          '--patch',
          providerPatch,
          '--patch',
          boardPatch,
          '--dump-config',
        ],
        {
          env: { ...process.env, DSH_HOME: paths.dshHomeDir },
          encoding: 'utf8',
        },
      );
      expect(dumped).toContain('auto-review');
      expect(dumped).toContain('mcp-collab-board');
      expect(dumped).toContain('provider: spawn');
      expect(dumped).toContain('toolName: subagent');
      expect(dumped).toContain('provider: fork');
      expect(dumped).toContain('toolName: subagent_fork');
      expect(dumped).toContain('test-relay');
    }
  });

  it('boots live DSH 0.3.0-rc.2 sdk profile with all 4 patches cleanly without ValidationError', async () => {
    if (!realDshBin || !fs.existsSync(realDshBin)) return;
    const paths = getCollabPaths(collabHome);
    const autoPatch = ensureAutoReviewPatchFile(paths.dshHomeDir);
    const teamPatch = ensureAgentTeamPatchFile(paths.dshHomeDir);
    const providerPatch = ensureProviderPatchFile(paths.root, 'test-relay', {
      displayName: 'Test Relay',
      apiKeyEnv: 'TEST_RELAY_API_KEY',
      api: 'openai-completions',
      baseURL: 'https://example.com/v1',
      models: [
        {
          id: 'test-model',
          name: 'test-model',
          contextWindow: 128_000,
          maxTokens: 16_000,
          input: ['text'],
          reasoningEfforts: { off: null, high: 'high' },
        },
      ],
    });
    const boardPatch = ensureBoardMcpPatchFile(paths.dshHomeDir, {
      taskId: 'task_live_boot',
      mcpServerPath: path.resolve(__dirname, '..', 'dist', 'mcp-server.mjs'),
      collabHome,
      boardId: 'board-live-boot',
      author: 'worker-live',
      channel: 'main',
    });

    const stderrLines: string[] = [];
    const client = new DshSdkClient({
      dshHomeDir: paths.dshHomeDir,
      cwd: workspaceDir,
      provider: 'test-relay',
      apiKeyEnv: 'TEST_RELAY_API_KEY',
      reuseHomeCredentials: false,
      extraEnv: { TEST_RELAY_API_KEY: 'dummy-test-key' },
      patchPaths: [autoPatch, teamPatch, providerPatch, boardPatch],
      onStderr: (line) => {
        stderrLines.push(line);
      },
    });

    try {
      const initRes = await client.initialize({
        cwd: workspaceDir,
        provider: 'test-relay',
        model: 'test-model',
        reasoningEffort: 'high',
        approvalRequests: true,
        capabilities: { userQuestions: true },
      });
      expect(initRes.serverInfo?.name).toBe('deepseek-harness-sdk-runtime');

      const permRes = await client.setPermissionPreset('test_rc2_sess', 'auto');
      expect(permRes).toBeTruthy();

      await client.shutdown();
    } finally {
      client.forceClose();
    }

    const joinedStderr = stderrLines.join('\n');
    expect(joinedStderr).not.toContain('did not activate');
    expect(joinedStderr).not.toContain('ValidationError');
  }, 30_000);
});
