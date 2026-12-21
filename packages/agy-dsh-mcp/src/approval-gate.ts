import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  CollabConfig,
  PendingApproval,
  PendingQuestion,
} from '@agy-dsh-collab/shared';
import type {
  DshApprovalOutcome,
  DshApprovalRequestParams,
  DshUserQuestionAnswer,
  DshUserQuestionRequestParams,
} from './dsh-sdk-client.js';

export type PolicyDecision =
  | { decision: 'allow'; outcome: 'allowed-once'; matchedRule: string }
  | { decision: 'deny'; outcome: 'rejected'; matchedRule: string }
  | { decision: 'escalate'; reason: string };

const SHELL_CHAIN_OPERATORS = /[;&|><`]|(\$\()/;
const WINDOWS_ABS_PATH_RE = /[A-Za-z]:\\[^\s"'`]+/g;
const POSIX_ABS_PATH_RE = /(?:^|[\s"'])\/[a-zA-Z0-9._/-]+/g;
const WINDOWS_ACL_REPAIR_RE = /diagnose-windows-sandbox-acl(?:\.ps1)?/i;
const WINDOWS_ACL_GRANT_FAILED_RE =
  /windows-acl\s+workspace\s+grant\s+failed|SetNamedSecurityInfoW\s+failed\s*\(Win32\s*5\)|grantWrite\(/i;

export type WindowsSandboxAclKind = 'repair-script' | 'grant-failed';

export function classifyWindowsSandboxAclRequest(
  req: DshApprovalRequestParams,
  toolArgs?: Record<string, unknown>,
): WindowsSandboxAclKind | undefined {
  let argsText = '';
  if (toolArgs) {
    try {
      argsText = JSON.stringify(toolArgs);
    } catch {
      argsText = '';
    }
  }
  const text = `${req.reason ?? ''} ${extractCandidateCommand(req, toolArgs) ?? ''} ${argsText}`;
  if (WINDOWS_ACL_REPAIR_RE.test(text)) return 'repair-script';
  if (WINDOWS_ACL_GRANT_FAILED_RE.test(text)) return 'grant-failed';
  return undefined;
}

export function isWindowsSandboxAclApproval(
  approval: Pick<PendingApproval, 'toolName' | 'reason' | 'command' | 'filePath'>,
): boolean {
  const text = `${approval.reason ?? ''} ${approval.command ?? ''} ${approval.filePath ?? ''}`;
  return WINDOWS_ACL_REPAIR_RE.test(text) || WINDOWS_ACL_GRANT_FAILED_RE.test(text);
}

function extractCandidateCommand(req: DshApprovalRequestParams, toolArgs?: Record<string, unknown>): string | undefined {
  if (toolArgs) {
    for (const k of ['command', 'cmd', 'script']) {
      if (typeof toolArgs[k] === 'string' && toolArgs[k]!.trim().length > 0) {
        return toolArgs[k]!.trim();
      }
    }
  }
  if (req.reason) {
    const m = req.reason.match(/(?:command|run|execute)\s*:\s*(.+)$/i);
    if (m?.[1]) return m[1].trim();
  }
  return undefined;
}

function extractCandidatePaths(req: DshApprovalRequestParams, toolArgs?: Record<string, unknown>): string[] {
  const paths: string[] = [];
  if (toolArgs) {
    for (const k of ['file_path', 'path', 'filePath', 'target_file', 'cwd', 'dir']) {
      const v = toolArgs[k];
      if (typeof v === 'string' && v.trim().length > 0) paths.push(v.trim());
    }
  }
  const text = `${req.reason ?? ''} ${extractCandidateCommand(req, toolArgs) ?? ''}`;
  for (const m of text.matchAll(WINDOWS_ABS_PATH_RE)) paths.push(m[0]);
  for (const m of text.matchAll(POSIX_ABS_PATH_RE)) paths.push(m[0].trim());
  return paths;
}

function isPathInsideWorkspace(candidatePath: string, cwd: string): boolean {
  const resolvedCwd = path.resolve(cwd);
  const resolvedCandidate = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(resolvedCwd, candidatePath);
  const rel = path.relative(resolvedCwd, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Tier-1 deterministic approval policy evaluator.
 */
export function evaluateApprovalPolicy(
  req: DshApprovalRequestParams,
  cwd: string,
  config: CollabConfig,
  toolArgs?: Record<string, unknown>,
): PolicyDecision {
  const command = extractCandidateCommand(req, toolArgs);
  const candidatePaths = extractCandidatePaths(req, toolArgs);

  if (req.toolName.startsWith('mcp__collab_board__')) {
    return { decision: 'allow', outcome: 'allowed-once', matchedRule: 'tool:collab-board' };
  }

  const aclKind = classifyWindowsSandboxAclRequest(req, toolArgs);
  if (aclKind === 'repair-script') {
    return {
      decision: 'escalate',
      reason:
        'Windows Sandbox ACL repair script (diagnose-windows-sandbox-acl.ps1) modifies NTFS permissions unconfined — requires Tier-3 user approval',
    };
  }
  if (aclKind === 'grant-failed') {
    return {
      decision: 'escalate',
      reason:
        'Windows Sandbox ACL grant failed (Win32 5: workspace lacks NTFS WRITE_OWNER / Full Control) — requires Tier-3 user decision',
    };
  }

  if (config.policy.escalateOutsideCwd) {
    for (const p of candidatePaths) {
      if (path.isAbsolute(p) && !isPathInsideWorkspace(p, cwd)) {
        return { decision: 'escalate', reason: `Path outside workspace: ${p}` };
      }
    }
  }

  if (command) {
    for (const pattern of config.policy.autoDenyCommandPatterns) {
      try {
        if (new RegExp(pattern, 'i').test(command)) {
          return { decision: 'deny', outcome: 'rejected', matchedRule: `deny:${pattern}` };
        }
      } catch {
        // Ignore invalid regex in user config
      }
    }
  }

  if (config.policy.autoApproveTools.includes(req.toolName)) {
    return { decision: 'allow', outcome: 'allowed-once', matchedRule: `tool:${req.toolName}` };
  }

  if (command && !SHELL_CHAIN_OPERATORS.test(command)) {
    for (const pattern of config.policy.autoApproveCommandPatterns) {
      try {
        if (new RegExp(pattern, 'i').test(command)) {
          return { decision: 'allow', outcome: 'allowed-once', matchedRule: `cmd:${pattern}` };
        }
      } catch {
        // Ignore invalid regex
      }
    }
  }

  return { decision: 'escalate', reason: 'Requires model or user review' };
}

interface DeferredApproval {
  pending: PendingApproval;
  resolve: (outcome: DshApprovalOutcome) => void;
}

interface DeferredQuestion {
  pending: PendingQuestion;
  resolve: (answer: DshUserQuestionAnswer) => void;
}

/**
 * Manages pending Tier-2/Tier-3 approval and question queues per task.
 */
export class ApprovalGateQueue {
  private approvals = new Map<string, DeferredApproval>();
  private questions = new Map<string, DeferredQuestion>();

  enqueueApproval(
    params: DshApprovalRequestParams,
    meta: { command?: string; filePath?: string } = {},
  ): { request: PendingApproval; promise: Promise<DshApprovalOutcome> } {
    const requestId = `apr_${randomUUID().slice(0, 12)}`;
    const pending: PendingApproval = {
      requestId,
      sessionId: params.sessionId,
      toolName: params.toolName,
      ...(params.callId ? { callId: params.callId } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
      ...(meta.command ? { command: meta.command } : {}),
      ...(meta.filePath ? { filePath: meta.filePath } : {}),
      createdAt: new Date().toISOString(),
    };
    const promise = new Promise<DshApprovalOutcome>((resolve) => {
      this.approvals.set(requestId, { pending, resolve });
    });
    return { request: pending, promise };
  }

  decideApproval(requestId: string, outcome: DshApprovalOutcome['outcome']): PendingApproval | undefined {
    const entry = this.approvals.get(requestId);
    if (!entry) return undefined;
    this.approvals.delete(requestId);
    entry.resolve({ outcome });
    return entry.pending;
  }

  enqueueQuestion(params: DshUserQuestionRequestParams): {
    request: PendingQuestion;
    promise: Promise<DshUserQuestionAnswer>;
  } {
    const requestId = params.requestId || `q_${randomUUID().slice(0, 12)}`;
    const pending: PendingQuestion = {
      requestId,
      sessionId: params.sessionId,
      questions: params.questions,
      createdAt: new Date().toISOString(),
    };
    const promise = new Promise<DshUserQuestionAnswer>((resolve) => {
      this.questions.set(requestId, { pending, resolve });
    });
    return { request: pending, promise };
  }

  answerQuestion(requestId: string, answer: DshUserQuestionAnswer): PendingQuestion | undefined {
    const entry = this.questions.get(requestId);
    if (!entry) return undefined;
    this.questions.delete(requestId);
    entry.resolve(answer);
    return entry.pending;
  }

  listApprovals(): PendingApproval[] {
    return [...this.approvals.values()].map((e) => e.pending);
  }

  listQuestions(): PendingQuestion[] {
    return [...this.questions.values()].map((e) => e.pending);
  }

  hasPendingApprovals(): boolean {
    return this.approvals.size > 0;
  }

  hasPendingQuestions(): boolean {
    return this.questions.size > 0;
  }

  cancelAll(): void {
    for (const [id, entry] of this.approvals.entries()) {
      this.approvals.delete(id);
      entry.resolve({ outcome: 'cancelled' });
    }
    for (const [id, entry] of this.questions.entries()) {
      this.questions.delete(id);
      entry.resolve({ cancelled: true });
    }
  }
}
