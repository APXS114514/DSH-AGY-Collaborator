import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  postBoardMessage,
  readBoardRoster,
} from '@agy-dsh-collab/shared';
import { formatStatusCard, TaskManager } from '../src/task-manager.js';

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
});
