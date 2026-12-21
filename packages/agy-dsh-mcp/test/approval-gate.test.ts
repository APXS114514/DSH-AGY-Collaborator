import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '@agy-dsh-collab/shared';
import {
  ApprovalGateQueue,
  classifyWindowsSandboxAclRequest,
  evaluateApprovalPolicy,
  isWindowsSandboxAclApproval,
} from '../src/approval-gate.js';
import { formatStatusCard } from '../src/task-manager.js';
import { emptyTokenUsage, type RunIndexEntry } from '@agy-dsh-collab/shared';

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

  it('escalates Windows Sandbox ACL repair and Win32 5 grant failures as Tier-3 with clear hints', () => {
    const repairReq = {
      sessionId: 's1',
      toolName: 'pwsh',
      reason: 'Run ACL diagnosis script unconfined',
    };
    const repairArgs = {
      command:
        "& 'C:\\tmp\\skill\\scripts\\diagnose-windows-sandbox-acl.ps1' -Path 'N:\\ws' -AllowRoot 'N:\\ws' -Out 'N:\\out'",
    };
    expect(classifyWindowsSandboxAclRequest(repairReq, repairArgs)).toBe('repair-script');
    const repairDecision = evaluateApprovalPolicy(repairReq, cwd, DEFAULT_CONFIG, repairArgs);
    expect(repairDecision.decision).toBe('escalate');
    if (repairDecision.decision === 'escalate') {
      expect(repairDecision.reason).toContain('diagnose-windows-sandbox-acl.ps1');
      expect(repairDecision.reason).toContain('Tier-3');
    }

    const grantReq = {
      sessionId: 's1',
      toolName: 'pwsh',
      reason: 'sandbox-local: windows-acl workspace grant failed: Win32Error: SetNamedSecurityInfoW failed (Win32 5)',
    };
    expect(classifyWindowsSandboxAclRequest(grantReq, { command: 'git status' })).toBe('grant-failed');
    const grantDecision = evaluateApprovalPolicy(grantReq, cwd, DEFAULT_CONFIG, { command: 'git status' });
    expect(grantDecision.decision).toBe('escalate');
    if (grantDecision.decision === 'escalate') {
      expect(grantDecision.reason).toContain('WRITE_OWNER');
    }

    const pendingApproval = {
      requestId: 'apr_acl1',
      sessionId: 's1',
      toolName: 'pwsh',
      reason: grantReq.reason,
      command: repairArgs.command,
      createdAt: new Date().toISOString(),
    };
    expect(isWindowsSandboxAclApproval(pendingApproval)).toBe(true);
    expect(
      isWindowsSandboxAclApproval({
        requestId: 'apr_normal',
        sessionId: 's1',
        toolName: 'pwsh',
        command: 'pnpm test',
        createdAt: new Date().toISOString(),
      }),
    ).toBe(false);

    const sampleRun: RunIndexEntry = {
      taskId: 'task_acl',
      title: 'ACL test',
      prompt: 'test',
      cwd,
      dshSessionId: 'agy_acl',
      childSessionIds: [],
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      status: 'WAITING_APPROVAL',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      durationMs: 1000,
      stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
      changedFiles: [],
      usage: emptyTokenUsage(),
      pendingApproval,
    };
    const card = formatStatusCard(sampleRun);
    expect(card).toContain('HINT (Windows Sandbox ACL / Win32 5)');
    expect(card).toContain('diagnose-windows-sandbox-acl.ps1');
    expect(card).toContain('icacls');
  });
});
