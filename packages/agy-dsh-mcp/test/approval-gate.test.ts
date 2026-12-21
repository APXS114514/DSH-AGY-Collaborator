import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '@agy-dsh-collab/shared';
import { ApprovalGateQueue, evaluateApprovalPolicy } from '../src/approval-gate.js';

describe('ApprovalGate', () => {
  const cwd = process.platform === 'win32' ? 'N:\\demo\\workspace' : '/tmp/demo/workspace';

  it('auto-approves whitelisted read-only tools and safe workspace commands', () => {
    const readRes = evaluateApprovalPolicy(
      { sessionId: 's1', toolName: 'read', reason: 'Read file' },
      cwd,
      DEFAULT_CONFIG,
      { file_path: 'src/index.ts' },
    );
    expect(readRes.decision).toBe('allow');

    const gitRes = evaluateApprovalPolicy(
      { sessionId: 's1', toolName: 'bash' },
      cwd,
      DEFAULT_CONFIG,
      { command: 'git status' },
    );
    expect(gitRes.decision).toBe('allow');
  });

  it('escalates chained commands and paths outside workspace cwd', () => {
    const chained = evaluateApprovalPolicy(
      { sessionId: 's1', toolName: 'bash' },
      cwd,
      DEFAULT_CONFIG,
      { command: 'git status && rm -rf build' },
    );
    expect(chained.decision).toBe('escalate');

    const outsidePath = process.platform === 'win32' ? 'C:\\Windows\\System32\\drivers\\etc\\hosts' : '/etc/passwd';
    const outside = evaluateApprovalPolicy(
      { sessionId: 's1', toolName: 'read' },
      cwd,
      DEFAULT_CONFIG,
      { file_path: outsidePath },
    );
    expect(outside.decision).toBe('escalate');
  });

  it('auto-denies dangerous destructive commands', () => {
    const denied = evaluateApprovalPolicy(
      { sessionId: 's1', toolName: 'bash' },
      cwd,
      DEFAULT_CONFIG,
      { command: 'git push origin main --force' },
    );
    expect(denied.decision).toBe('deny');
  });

  it('queues and resolves pending approvals and questions asynchronously', async () => {
    const gate = new ApprovalGateQueue();
    const apr = gate.enqueueApproval({ sessionId: 's1', toolName: 'bash' }, { command: 'node build.mjs' });
    const aprPromise = apr.promise;
    const resolvedApr = gate.decideApproval(apr.request.requestId, 'allowed-once');
    expect(resolvedApr?.requestId).toBe(apr.request.requestId);
    expect(await aprPromise).toEqual({ outcome: 'allowed-once' });

    const q = gate.enqueueQuestion({
      requestId: 'q-1',
      sessionId: 's1',
      questions: [{ id: 'mode', question: 'Pick mode' }],
    });
    const resolvedQ = gate.answerQuestion('q-1', { answers: [{ id: 'mode', selected: ['Fast'] }] });
    expect(resolvedQ?.requestId).toBe('q-1');
    expect(await q.promise).toEqual({ answers: [{ id: 'mode', selected: ['Fast'] }] });
  });
});
