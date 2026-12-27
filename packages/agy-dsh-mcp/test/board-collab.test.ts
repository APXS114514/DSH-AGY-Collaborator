import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  postBoardMessage,
  readBoardMessages,
  readBoardRoster,
} from '@agy-dsh-collab/shared';
import { formatStatusCard, formatWaitAnyCard, TaskManager } from '../src/task-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mockSdkPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'mock-dsh-sdk-server.mjs');

describe('Cross-engine 0-token Shared Message Board & Upward Help', () => {
  let collabHome: string;
  let workspaceDir: string;
  let manager: TaskManager;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-board-home-'));
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-board-ws-'));
    manager = new TaskManager({
      collabHome,
      sdkCommandOverride: [process.execPath, mockSdkPath],
      boardPollIntervalMs: 80,
    });
  });

  afterEach(async () => {
    await manager.shutdownAll();
    fs.rmSync(collabHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('auto-wakes @member via 0-token BoardWatcher with deliveredSeq dedup and supports board_wait', async () => {
    const run = await manager.dispatch({
      prompt: 'Run check no-escalate',
      cwd: workspaceDir,
      name: 'coder-1',
      role: 'Implementer',
      boardId: 'b-wake',
      boardChannel: 'backend',
      supervisor: 'boss',
      maxWaitMs: 10_000,
    });
    expect(run.status).toBe('COMPLETED');
    const timelineBefore = manager.getTimeline(run.taskId).events.length;

    // Wait async for message arriving on board while posting @coder-1
    const waitPromise = manager.boardWatcher.waitForBoardMessage({
      boardId: 'b-wake',
      afterSeq: 0,
      forMember: 'coder-1',
      timeoutMs: 5000,
    });

    const msg = postBoardMessage(
      {
        boardId: 'b-wake',
        author: 'boss',
        authorKind: 'boss',
        channel: 'backend',
        body: '@coder-1 Run check no-escalate followup',
      },
      collabHome,
    );

    const waited = await waitPromise;
    expect(waited.timedOut).toBe(false);
    expect(waited.messages[0]?.seq).toBe(msg.seq);

    await manager.notifyBoardUpdated('b-wake');
    // Second scan should not deliver duplicate message
    await manager.notifyBoardUpdated('b-wake');

    const deadline = Date.now() + 5000;
    let eventsNow = manager.getTimeline(run.taskId).events;
    while (eventsNow.length <= timelineBefore + 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 60));
      eventsNow = manager.getTimeline(run.taskId).events;
    }

    const wakeEvents = eventsNow.filter(
      (e) => e.kind === 'status' && e.title.includes(`Board #${msg.seq}`),
    );
    expect(wakeEvents).toHaveLength(1);
    expect(readBoardRoster('b-wake', collabHome).members['coder-1']?.deliveredSeq).toBe(msg.seq);
  });

  it.each([0, 1])('delivers only unread directives after worker board_read since=%i, ignoring report citations', async (since) => {
    const boardId = 'read-while-running';
    const run = await manager.dispatch({ prompt: 'Run check', cwd: workspaceDir, name: 'worker-b', boardId });
    expect(run.status).toBe('WAITING_APPROVAL');
    const peer = { boardId, author: 'worker-a', authorKind: 'dsh' as const };
    postBoardMessage({ ...peer, kind: 'handoff', body: '@worker-b unread directive no-escalate' }, collabHome);
    postBoardMessage({ ...peer, body: '@worker-b SALES_RESULT no-escalate' }, collabHome);
    postBoardMessage({ ...peer, body: '@worker-b data update no-escalate' }, collabHome);
    await manager.notifyBoardUpdated(boardId);
    const wakes = () => manager.getTimeline(run.taskId).events.filter((ev) => ev.kind === 'status' && ev.title.includes('Board #'));
    expect(wakes()).toHaveLength(0);
    expect(readBoardMessages(boardId, { forMember: 'worker-b' }, collabHome)).toHaveLength(3);
    expect(readBoardRoster(boardId, collabHome).members['worker-b']?.readSeqs).toBeUndefined();

    const client = new Client({ name: 'board-reader', version: '1.0.0' });
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve(__dirname, '../dist/mcp-server.mjs'), '--board-mcp', '--collab-home', collabHome,
          '--board-id', boardId, '--author', 'worker-b', '--task-id', run.taskId],
      }));
      const expectedReads = since === 0 ? [1, 2, 3] : [2, 3];
      const result = await client.callTool({ name: 'board_read', arguments: { since } });
      expect(result.structuredContent).toMatchObject({ messages: expectedReads.map((seq) => ({ seq })) });
      await client.callTool({ name: 'board_read', arguments: { since } });
      expect(readBoardRoster(boardId, collabHome).members['worker-b']?.readSeqs).toEqual(expectedReads);
    } finally {
      await client.close();
    }
    const done = await manager.decideApproval({
      taskId: run.taskId, requestId: run.pendingApproval!.requestId, outcome: 'allowed-once', maxWaitMs: 8000,
    });
    expect(done.status).toBe('COMPLETED');
    const expectedWakes = since === 0 ? [] : [expect.stringContaining('Board #1 ')];
    expect(wakes().map((ev) => ev.title)).toEqual(expectedWakes);
    expect(manager.getTimeline(run.taskId).events.filter((ev) => ev.kind === 'prompt')).toHaveLength(expectedWakes.length);
    if (since === 1) expect(done.summary).toContain('Board #1 ');
    const member = readBoardRoster(boardId, collabHome).members['worker-b'];
    expect(member?.deliveredSeq).toBe(3);
    expect(member?.readSeqs).toBeUndefined();
    postBoardMessage({ ...peer, kind: 'report', body: '@boss FINANCE_RESULT based on @worker-b #2' }, collabHome);
    await manager.notifyBoardUpdated(boardId);
    expect(readBoardRoster(boardId, collabHome).members['worker-b']?.status).toBe('completed');
    expect(wakes()).toHaveLength(expectedWakes.length);
  }, 15000);

  it('transitions run to NEEDS_ASSISTANCE on [NEED_HELP] upward boundary and resumes via sendMessage', async () => {
    const run = await manager.dispatch({
      prompt: 'Trigger [NEED_HELP] no-escalate',
      cwd: workspaceDir,
      name: 'helper-1',
      role: 'Investigator',
      boardId: 'b-help',
      boardChannel: 'triage',
      supervisor: 'supervisor-ui',
      maxWaitMs: 10_000,
    });

    expect(run.status).toBe('NEEDS_ASSISTANCE');
    expect(run.pendingAssistance?.blocker).toContain('schema mismatch');
    expect(formatStatusCard(run)).toContain('NEEDS ASSISTANCE');
    expect(readBoardRoster('b-help', collabHome).members['helper-1']?.status).toBe('needs_assistance');

    const resumed = await manager.sendMessage({
      taskId: run.taskId,
      message: 'Run check no-escalate resolved by supervisor',
      maxWaitMs: 10_000,
    });
    expect(resumed.status).toBe('COMPLETED');
    expect(resumed.pendingAssistance).toBeUndefined();
    expect(readBoardRoster('b-help', collabHome).members['helper-1']?.status).toBe('completed');
  });

  it('captures board_request_help tool call without [need-help] text and prevents stale help re-trigger after resolution', async () => {
    const run = await manager.dispatch({
      prompt: 'Trigger [BOARD_HELP_TOOL] no-escalate',
      cwd: workspaceDir,
      name: 'tool-helper',
      role: 'Investigator',
      boardId: 'b-help-tool',
      boardChannel: 'main',
      supervisor: 'dsh-supervisor',
      maxWaitMs: 10_000,
    });

    expect(run.status).toBe('NEEDS_ASSISTANCE');
    expect(run.pendingAssistance?.blocker).toContain('board_request_help tool blocker');
    expect(run.pendingAssistance?.seq).toBe(1);
    expect(readBoardRoster('b-help-tool', collabHome).members['tool-helper']?.status).toBe(
      'needs_assistance',
    );

    // Post the matching help record onto the board simulating the MCP child write before resuming
    postBoardMessage(
      {
        boardId: 'b-help-tool',
        author: 'tool-helper',
        authorKind: 'dsh',
        taskId: run.taskId,
        channel: 'main',
        kind: 'help',
        mentions: ['@dsh-supervisor'],
        body: '@dsh-supervisor [need-help] Blocker: Simulated board_request_help tool blocker',
        helpPayload: {
          blocker: 'Simulated board_request_help tool blocker',
          tried: 'Attempted local inspection',
          need: 'Supervisor decision',
        },
      },
      collabHome,
    );

    const resumed = await manager.sendMessage({
      taskId: run.taskId,
      message: 'Run check no-escalate resolved',
      maxWaitMs: 10_000,
    });
    expect(resumed.status).toBe('COMPLETED');
    expect(resumed.pendingAssistance).toBeUndefined();
    expect(resumed.lastResolvedHelpSeq).toBeGreaterThanOrEqual(1);

    // Re-scanning the board (and direct offline raiseAssistance with seq <= lastResolvedHelpSeq) must NOT flip back
    await manager.notifyBoardUpdated('b-help-tool');
    const afterScan = await manager.raiseAssistance(run.taskId, {
      seq: 1,
      blocker: 'Old stale blocker',
      tried: 'Old',
      need: 'Old',
    });
    expect(afterScan.status).toBe('COMPLETED');
    expect(afterScan.pendingAssistance).toBeUndefined();
  });

  it('wakes needs_assistance worker ONLY for direct @member replies from boss or supervisor', async () => {
    const run = await manager.dispatch({
      prompt: 'Trigger [NEED_HELP] no-escalate',
      cwd: workspaceDir,
      name: 'paused-w',
      role: 'Investigator',
      boardId: 'b-wake-help',
      boardChannel: 'main',
      supervisor: 'dsh-supervisor',
      maxWaitMs: 10_000,
    });
    expect(run.status).toBe('NEEDS_ASSISTANCE');

    // Peer DSH message mentioning @paused-w must NOT wake it
    postBoardMessage(
      {
        boardId: 'b-wake-help',
        author: 'other-worker',
        authorKind: 'dsh',
        channel: 'main',
        body: '@paused-w hey peer ping',
      },
      collabHome,
    );
    // Supervisor broadcast @all must NOT wake a needs_assistance worker
    postBoardMessage(
      {
        boardId: 'b-wake-help',
        author: 'dsh-supervisor',
        authorKind: 'supervisor',
        channel: 'main',
        body: '@all general update',
      },
      collabHome,
    );
    await manager.notifyBoardUpdated('b-wake-help');
    await new Promise((r) => setTimeout(r, 120));
    expect(manager.getTimeline(run.taskId).run?.status).toBe('NEEDS_ASSISTANCE');

    // Direct @paused-w reply from supervisor MUST wake and resolve it
    postBoardMessage(
      {
        boardId: 'b-wake-help',
        author: 'dsh-supervisor',
        authorKind: 'supervisor',
        channel: 'main',
        body: '@paused-w Run check no-escalate proceed with option A',
      },
      collabHome,
    );
    await manager.notifyBoardUpdated('b-wake-help');

    const deadline = Date.now() + 8000;
    let current = manager.getTimeline(run.taskId).run;
    while (current?.status !== 'COMPLETED' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
      current = manager.getTimeline(run.taskId).run;
    }
    expect(current?.status).toBe('COMPLETED');
    expect(current?.pendingAssistance).toBeUndefined();
  });

  it('prioritizes NEEDS_ASSISTANCE over COMPLETED in waitForAnyBoundary and surfaces actionable others', async () => {
    const doneRun = await manager.dispatch({
      prompt: 'Run check no-escalate quick',
      cwd: workspaceDir,
      name: 'done-w',
      role: 'Worker',
      maxWaitMs: 10_000,
    });
    const helpRun = await manager.dispatch({
      prompt: 'Trigger [NEED_HELP] no-escalate',
      cwd: workspaceDir,
      name: 'help-w',
      role: 'Investigator',
      maxWaitMs: 10_000,
    });
    expect(doneRun.status).toBe('COMPLETED');
    expect(helpRun.status).toBe('NEEDS_ASSISTANCE');

    // Passing COMPLETED first must still trigger on NEEDS_ASSISTANCE
    const waitRes = await manager.waitForAnyBoundary([doneRun.taskId, helpRun.taskId], 5000);
    expect(waitRes.triggered.taskId).toBe(helpRun.taskId);
    expect(waitRes.triggered.status).toBe('NEEDS_ASSISTANCE');
    expect(waitRes.others.map((o) => o.taskId)).toEqual([doneRun.taskId]);

    // And formatWaitAnyCard must surface actionable details for any blocked run in `others`
    const card = formatWaitAnyCard({ triggered: doneRun, others: [helpRun] });
    expect(card).toContain('ACTION REQUIRED (needs-assistance)');
    expect(card).toContain('schema mismatch');
  });
});
