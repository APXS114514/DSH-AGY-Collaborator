import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCollabPaths } from '@agy-dsh-collab/shared';
import {
  formatStatusCard,
  formatWaitAnyCard,
  TaskManager,
  toStructuredTaskView,
} from '../src/task-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mockSdkPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'mock-dsh-sdk-server.mjs');

type RunSnapshot = ReturnType<TaskManager['getTimeline']>['run'];

/**
 * Polls the live run entry until at least `minCount` approvals are queued.
 *
 * The SDK client dispatches incoming `approval/request` frames concurrently
 * (`void this.handleLine(...)`), and each handler enqueues its request and then
 * notifies the boundary. A `[MULTI_APPROVAL]` batch therefore fires a boundary
 * after the first request is queued, while the second is still being enqueued,
 * so `dispatch()` may legitimately return with only one pending approval.
 */
async function waitForPendingApprovals(
  mgr: TaskManager,
  taskId: string,
  minCount: number,
  timeoutMs = 10_000,
): Promise<RunSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let snapshot = mgr.getTimeline(taskId).run;
  while ((snapshot.pendingApprovals?.length ?? 0) < minCount) {
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
    snapshot = mgr.getTimeline(taskId).run;
  }
  return snapshot;
}

describe('TaskManager integration (mock DSH SDK)', () => {
  let collabHome: string;
  let workspaceDir: string;
  let manager: TaskManager;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-tm-home-'));
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-tm-ws-'));
    execFileSync('git', ['init'], { cwd: workspaceDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: workspaceDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: workspaceDir });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: workspaceDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: workspaceDir });

    manager = new TaskManager({
      collabHome,
      sdkCommandOverride: [process.execPath, mockSdkPath],
    });
  });

  afterEach(async () => {
    await manager.shutdownAll();
    fs.rmSync(collabHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('pauses on WAITING_APPROVAL and WAITING_QUESTION, resumes seamlessly, computes diff, and cleans up', async () => {
    const first = await manager.dispatch({
      prompt: 'Run check, ask-question, edit-file, and with-team',
      cwd: workspaceDir,
      maxWaitMs: 15000,
    });

    expect(first.status).toBe('WAITING_APPROVAL');
    expect(first.pendingApproval?.toolName).toBe('bash');

    const card1 = formatStatusCard(first);
    expect(card1.split('\n').length).toBeLessThanOrEqual(10);
    expect(Buffer.byteLength(JSON.stringify(toStructuredTaskView(first)), 'utf8')).toBeLessThan(4096);

    const afterApprove = await manager.decideApproval({
      taskId: first.taskId,
      requestId: first.pendingApproval!.requestId,
      outcome: 'allowed-once',
      maxWaitMs: 15000,
    });
    expect(afterApprove.status).toBe('WAITING_QUESTION');
    expect(afterApprove.pendingQuestion?.questions[0]?.id).toBe('target_mode');

    const finished = await manager.answerQuestion({
      taskId: first.taskId,
      requestId: afterApprove.pendingQuestion!.requestId,
      answers: [{ id: 'target_mode', selected: ['Compact (Recommended)'] }],
      maxWaitMs: 15000,
    });

    expect(finished.status).toBe('COMPLETED');
    expect(finished.changedFiles.some((f) => f.path === 'demo.txt')).toBe(true);
    expect(finished.usage.totalTokens).toBeGreaterThan(0);
    expect(finished.childSessionIds.length).toBe(1);

    const timeline = manager.getTimeline(first.taskId);
    expect(timeline.events.some((e) => e.kind === 'thought')).toBe(true);
    expect(timeline.events.some((e) => e.kind === 'analyzed')).toBe(true);
    expect(timeline.events.some((e) => e.kind === 'ran')).toBe(true);
    expect(timeline.events.some((e) => e.kind === 'edited')).toBe(true);
    expect(timeline.events.some((e) => e.kind === 'team')).toBe(true);

    const thoughtEv = timeline.events.find((e) => e.kind === 'thought')!;
    expect(thoughtEv.detail).toBeTruthy();
    const ranEv = timeline.events.find((e) => e.kind === 'ran')!;
    expect(ranEv.detail).toBeUndefined();
    const detailEv = manager.getEventDetail(first.taskId, ranEv.id);
    expect(detailEv.detail).toBeTruthy();

    const diff = await manager.getDiff(first.taskId, 'demo.txt');
    expect(diff.additions).toBe(1);
    expect(diff.diff).toContain('+hello from mock dsh');

    const paths = getCollabPaths(collabHome);
    expect(fs.existsSync(paths.runEventsPath(first.taskId))).toBe(true);

    const cleanup = await manager.deleteRuns({ taskIds: [first.taskId] });
    expect(cleanup.deletedTaskIds).toEqual([first.taskId]);
    expect(cleanup.deletedSessionDirs.length).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(paths.runEventsPath(first.taskId))).toBe(false);
    expect(manager.listRuns()).toHaveLength(0);
  });

  it('supports member role/name/parallel wait:false dispatch, listMembers, and sendMessage session continuation', async () => {
    const initial = await manager.dispatch({
      prompt: 'Run check no-escalate',
      cwd: workspaceDir,
      name: 'worker-alpha',
      role: 'Verifier',
      wait: false,
    });
    expect(initial.status).toBe('RUNNING');
    expect(initial.memberName).toBe('worker-alpha');
    expect(initial.role).toBe('Verifier');

    const rosterRunning = manager.listMembers({ cwd: workspaceDir, includeCompleted: false });
    expect(rosterRunning.some((m) => m.name === 'worker-alpha' && m.taskId === initial.taskId)).toBe(true);

    const done1 = await manager.waitForBoundary(initial.taskId, 15000);
    expect(done1.status).toBe('COMPLETED');
    const firstEventsCount = manager.getTimeline(initial.taskId).events.length;

    const continued = await manager.sendMessage({
      taskId: initial.taskId,
      message: 'Second turn no-escalate with-team',
      maxWaitMs: 15000,
    });
    expect(continued.taskId).toBe(initial.taskId);
    expect(continued.dshSessionId).toBe(initial.dshSessionId);
    expect(continued.status).toBe('COMPLETED');
    expect(continued.childSessionIds.length).toBe(1);

    const allEvents = manager.getTimeline(initial.taskId).events;
    expect(allEvents.length).toBeGreaterThan(firstEventsCount);
    for (let i = 1; i < allEvents.length; i++) {
      expect(allEvents[i]!.seq).toBeGreaterThan(allEvents[i - 1]!.seq);
    }
  });

  it('queues concurrent [MULTI_APPROVAL] requests FIFO without overwriting and supports Wait Any across parallel tasks', async () => {
    const dispatched = await manager.dispatch({
      prompt: 'Run [MULTI_APPROVAL] check',
      cwd: workspaceDir,
      maxWaitMs: 15_000,
    });
    expect(dispatched.status).toBe('WAITING_APPROVAL');

    // The first boundary can fire before the mock's second approval is enqueued,
    // so wait for the queue to hold both requests before asserting on it.
    const multiRun = await waitForPendingApprovals(manager, dispatched.taskId, 2);
    expect(multiRun.status).toBe('WAITING_APPROVAL');
    expect(multiRun.pendingApprovals?.length).toBeGreaterThanOrEqual(2);
    const firstReqId = multiRun.pendingApproval!.requestId;

    const afterFirst = await manager.decideApproval({
      taskId: multiRun.taskId,
      requestId: firstReqId,
      outcome: 'allowed-once',
      maxWaitMs: 15_000,
    });
    expect(afterFirst.status).toBe('WAITING_APPROVAL');
    expect(afterFirst.pendingApproval?.requestId).not.toBe(firstReqId);

    const afterSecond = await manager.decideApproval({
      taskId: multiRun.taskId,
      requestId: afterFirst.pendingApproval!.requestId,
      outcome: 'allowed-once',
      maxWaitMs: 15_000,
    });
    expect(afterSecond.status).toBe('COMPLETED');

    // Wait Any across one slow and one fast worker
    const slow = await manager.dispatch({
      prompt: 'Slow [SLEEP_MS=600] no-escalate',
      cwd: workspaceDir,
      name: 'slow-worker',
      wait: false,
    });
    const fast = await manager.dispatch({
      prompt: 'Fast [SLEEP_MS=40] no-escalate',
      cwd: workspaceDir,
      name: 'fast-worker',
      wait: false,
    });

    const waitAny = await manager.waitForAnyBoundary([slow.taskId, fast.taskId], 10_000);
    expect(waitAny.triggered.taskId).toBe(fast.taskId);
    expect(waitAny.triggered.status).toBe('COMPLETED');
    expect(formatWaitAnyCard(waitAny)).toContain('Other tracked workers:');

    const slowFinal = await manager.waitForBoundary(slow.taskId, 10_000);
    expect(slowFinal.status).toBe('COMPLETED');
  });

  it('applies default reasoningEffort, honors explicit model/effort selection, and allows switching on resume', async () => {
    const defRun = await manager.dispatch({
      prompt: 'Quick check no-escalate',
      cwd: workspaceDir,
      maxWaitMs: 15_000,
    });
    expect(defRun.provider).toBe('deepseek-official');
    expect(defRun.model).toBe('deepseek-flash');
    expect(defRun.reasoningEffort).toBe('high');
    expect(formatStatusCard(defRun)).toContain('model=deepseek-official/deepseek-flash (high)');
    expect(toStructuredTaskView(defRun).reasoningEffort).toBe('high');

    const proRun = await manager.dispatch({
      prompt: 'Deep analysis no-escalate',
      cwd: workspaceDir,
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
      maxWaitMs: 15_000,
    });
    expect(proRun.model).toBe('deepseek-v4-pro');
    expect(proRun.reasoningEffort).toBe('max');

    const switched = await manager.sendMessage({
      taskId: defRun.taskId,
      message: 'Continue with deeper model no-escalate',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
      maxWaitMs: 15_000,
    });
    expect(switched.status).toBe('COMPLETED');
    expect(switched.model).toBe('deepseek-v4-pro');
    expect(switched.reasoningEffort).toBe('max');
  });
});
