import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  DEEPSEEK_PROVIDER_ID,
  dumpYamlSafe,
  locateDshBin,
  readHomeCredentialEnvValue,
  readSingleProviderInjectedEnv,
  sanitizeId,
  sanitizeProviderProfileForPatch,
  type PermissionMode,
} from '@agy-dsh-collab/shared';

export interface DshInitializeParams {
  cwd: string;
  provider: string;
  model: string;
  reasoningEffort?: string;
  maxTokens?: number;
  approvalRequests: boolean;
  capabilities: { userQuestions: boolean };
}

export interface DshApprovalRequestParams {
  sessionId: string;
  toolName: string;
  callId?: string;
  reason?: string;
}

export interface DshApprovalOutcome {
  outcome: 'allowed-once' | 'rejected' | 'cancelled';
}

export interface DshUserQuestionRequestParams {
  requestId: string;
  sessionId: string;
  questions: Array<{
    id: string;
    question: string;
    header?: string;
    options?: Array<{ label: string; description?: string }>;
    multiSelect?: boolean;
  }>;
}

export type DshUserQuestionAnswer =
  | { cancelled: true }
  | { answers: Array<{ id: string; selected: string[]; custom?: string }> };

export interface DshSdkClientOptions {
  dshHomeDir: string;
  cwd: string;
  provider?: string;
  apiKeyEnv?: string;
  userDshHome?: string;
  extraEnv?: Record<string, string>;
  permissionMode?: PermissionMode;
  reuseHomeCredentials?: boolean;
  commandOverride?: string[];
  patchPaths?: string[];
  onNotification?: (method: string, params: Record<string, unknown>) => void;
  onApprovalRequest?: (params: DshApprovalRequestParams) => Promise<DshApprovalOutcome>;
  onUserQuestion?: (params: DshUserQuestionRequestParams) => Promise<DshUserQuestionAnswer>;
  onStderr?: (line: string) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

const AGENT_TEAM_PATCH_YAML = [
  '- id: agent-team',
  '  config:',
  '    defaultEnabled: true',
  '- id: tool-subagent',
  '  config:',
  '    provider: spawn',
  '    toolName: subagent',
  '    modelSelection: true',
  '    modelDiscovery: true',
  '',
].join('\n');

/**
 * Write an isolated DSH Cordis patch file enabling Agent Teams + subagent model selection
 * inside `<dshHomeDir>/patches/` (never touching `~/.dsh`).
 */
export function ensureAgentTeamPatchFile(dshHomeDir: string): string {
  const patchDir = path.join(dshHomeDir, 'patches');
  fs.mkdirSync(patchDir, { recursive: true });
  const patchPath = path.join(patchDir, 'agent-team.yml');
  if (!fs.existsSync(patchPath) || fs.readFileSync(patchPath, 'utf8') !== AGENT_TEAM_PATCH_YAML) {
    fs.writeFileSync(patchPath, AGENT_TEAM_PATCH_YAML, 'utf8');
  }
  return patchPath;
}

const AUTO_REVIEW_PATCH_YAML = [
  '- insert:',
  '    - id: auto-review',
  "      name: '@deepseek-ai/dsh-experimental-auto-review'",
  '',
].join('\n');

/**
 * Write an isolated DSH Cordis patch file enabling `@deepseek-ai/dsh-experimental-auto-review`
 * inside `<dshHomeDir>/patches/` (inactive and zero-cost unless permission preset is switched to `auto`).
 */
export function ensureAutoReviewPatchFile(dshHomeDir: string): string {
  const patchDir = path.join(dshHomeDir, 'patches');
  fs.mkdirSync(patchDir, { recursive: true });
  const patchPath = path.join(patchDir, 'auto-review.yml');
  if (!fs.existsSync(patchPath) || fs.readFileSync(patchPath, 'utf8') !== AUTO_REVIEW_PATCH_YAML) {
    fs.writeFileSync(patchPath, AUTO_REVIEW_PATCH_YAML, 'utf8');
  }
  return patchPath;
}

export interface BoardMcpPatchOptions {
  taskId: string;
  mcpServerPath: string;
  collabHome: string;
  boardId: string;
  author: string;
  channel: string;
  supervisor?: string;
}

/**
 * Write a per-task isolated DSH Cordis patch mounting `mcp-server.mjs --board-mcp` via `@deepseek-ai/dsh-mcp-client`
 * strictly when Shared Message Board collaboration is requested.
 */
export function ensureBoardMcpPatchFile(dshHomeDir: string, opts: BoardMcpPatchOptions): string {
  const patchDir = path.join(dshHomeDir, 'patches');
  fs.mkdirSync(patchDir, { recursive: true });
  const patchPath = path.join(patchDir, `board-${sanitizeId(opts.taskId)}.yml`);
  const args = [
    opts.mcpServerPath,
    '--board-mcp',
    '--collab-home',
    opts.collabHome,
    '--board-id',
    opts.boardId,
    '--author',
    opts.author,
    '--task-id',
    opts.taskId,
    '--channel',
    opts.channel,
    ...(opts.supervisor ? ['--supervisor', opts.supervisor] : []),
  ];
  const yaml = [
    '- insert:',
    '    - id: mcp-collab-board',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        transport: stdio',
    '        serverName: collab_board',
    `        command: ${JSON.stringify(process.execPath)}`,
    '        args:',
    ...args.map((a) => `          - ${JSON.stringify(a)}`),
    '        env:',
    `          AGY_DSH_COLLAB_HOME: ${JSON.stringify(opts.collabHome)}`,
    '        startupTimeoutMs: 10000',
    '        reconnect: {}',
    '',
  ].join('\n');
  fs.writeFileSync(patchPath, yaml, 'utf8');
  return patchPath;
}

/**
 * Resolve how to launch `dsh --profile sdk`.
 */
export function resolveDshLaunchCommand(
  override?: string[],
  patchPaths?: string[],
): { command: string; args: string[] } {
  if (override && override.length > 0) {
    return { command: override[0]!, args: override.slice(1) };
  }
  const patchArgs: string[] = [];
  for (const p of patchPaths ?? []) {
    if (p) patchArgs.push('--patch', p);
  }
  const envOverride = process.env.AGY_DSH_SDK_COMMAND?.trim();
  if (envOverride) {
    if (envOverride.startsWith('[')) {
      const parsed = JSON.parse(envOverride) as string[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return { command: parsed[0]!, args: [...parsed.slice(1), ...patchArgs] };
      }
    }
    return { command: envOverride, args: patchArgs };
  }
  const dshBin = locateDshBin();
  if (dshBin) {
    return { command: process.execPath, args: [dshBin, '--profile', 'sdk', ...patchArgs] };
  }
  return {
    command: process.platform === 'win32' ? 'dsh.cmd' : 'dsh',
    args: ['--profile', 'sdk', ...patchArgs],
  };
}

/**
 * Read DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL from ~/.dsh/.env or ~/.dsh/.credentials.yaml without ever logging them.
 */
export function readHomeDeepSeekCredentials(): { apiKey?: string; baseUrl?: string } {
  const apiKey = readHomeCredentialEnvValue('DEEPSEEK_API_KEY', { processEnv: {} });
  const baseUrl = readHomeCredentialEnvValue('DEEPSEEK_BASE_URL', { processEnv: {} });
  return {
    ...(apiKey ? { apiKey } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Write an isolated DSH Cordis patch file mounting ONLY the target `llm-pi-ai` provider
 * inside `<collabRootDir>/patches/provider-<providerId>.yml`.
 * Never copies secrets and never touches `~/.dsh`.
 */
export function ensureProviderPatchFile(
  collabRootDir: string,
  providerId: string,
  providerConfig: Record<string, unknown>,
): string {
  const patchDir = path.join(collabRootDir, 'patches');
  fs.mkdirSync(patchDir, { recursive: true });
  const patchPath = path.join(patchDir, `provider-${sanitizeId(providerId)}.yml`);
  const sanitized = sanitizeProviderProfileForPatch(providerConfig);
  const yamlText = dumpYamlSafe([
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          [providerId]: sanitized,
        },
      },
    },
  ]);
  if (!fs.existsSync(patchPath) || fs.readFileSync(patchPath, 'utf8') !== yamlText) {
    fs.writeFileSync(patchPath, yamlText, 'utf8');
  }
  return patchPath;
}

/**
 * Build isolated child environment for `dsh --profile sdk`, injecting ONLY the single
 * credential variable needed by the selected provider (never copying `~/.dsh/.credentials.yaml`).
 */
export function buildSdkChildEnv(opts: {
  dshHomeDir: string;
  provider?: string;
  apiKeyEnv?: string;
  permissionMode?: PermissionMode;
  reuseHomeCredentials?: boolean;
  userDshHome?: string;
  extraEnv?: Record<string, string>;
  baseEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const envPermission =
    opts.permissionMode === 'auto'
      ? 'workspace-write'
      : opts.permissionMode || 'workspace-write';

  const childEnv: NodeJS.ProcessEnv = {
    ...(opts.baseEnv ?? process.env),
    DSH_HOME: opts.dshHomeDir,
    DSH_PERMISSION_MODE: envPermission,
  };

  if (opts.reuseHomeCredentials !== false) {
    const injected = readSingleProviderInjectedEnv({
      provider: opts.provider?.trim() || DEEPSEEK_PROVIDER_ID,
      apiKeyEnv: opts.apiKeyEnv,
      userDshHome: opts.userDshHome,
      processEnv: childEnv,
    });
    for (const [k, v] of Object.entries(injected)) {
      if (!childEnv[k]?.trim()) {
        childEnv[k] = v;
      }
    }
  }

  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) {
      childEnv[k] = v;
    }
  }

  return childEnv;
}

/**
 * Manages a single isolated `dsh --profile sdk` child process over NDJSON JSON-RPC 2.0.
 */
export class DshSdkClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private rl: readline.Interface | undefined;
  private pending = new Map<string, PendingRpc>();
  private closed = false;
  private exited = false;
  private exitPromise: Promise<void> = Promise.resolve();
  private resolveExit?: () => void;

  constructor(private readonly options: DshSdkClientOptions) {}

  start(): void {
    if (this.child) return;
    fs.mkdirSync(this.options.dshHomeDir, { recursive: true });

    const { command, args } = resolveDshLaunchCommand(
      this.options.commandOverride,
      this.options.patchPaths,
    );
    const childEnv = buildSdkChildEnv({
      dshHomeDir: this.options.dshHomeDir,
      provider: this.options.provider,
      apiKeyEnv: this.options.apiKeyEnv,
      permissionMode: this.options.permissionMode,
      reuseHomeCredentials: this.options.reuseHomeCredentials,
      userDshHome: this.options.userDshHome,
      extraEnv: this.options.extraEnv,
    });

    const child = spawn(command, args, {
      cwd: this.options.cwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.exitPromise = new Promise<void>((resolve) => {
      this.resolveExit = resolve;
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) this.options.onStderr?.(line);
      }
    });

    child.on('exit', (code, signal) => {
      this.exited = true;
      this.resolveExit?.();
      this.rejectAllPending(new Error(`dsh process exited (code=${String(code)}, signal=${String(signal)})`));
      this.options.onExit?.(code, signal);
    });

    child.on('error', (err) => {
      this.exited = true;
      this.resolveExit?.();
      this.rejectAllPending(err);
    });

    this.rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => {
      void this.handleLine(line);
    });
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private writeFrame(frame: Record<string, unknown>): void {
    if (!this.child || this.closed || this.exited) {
      throw new Error('DshSdkClient transport is closed');
    }
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  private async handleLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) return;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;

    const id = frame.id;
    const method = frame.method;
    const hasId = typeof id === 'string' || typeof id === 'number';

    if (hasId && typeof method === 'string') {
      await this.handleIncomingServerRequest(id, method, (frame.params as Record<string, unknown>) ?? {});
      return;
    }

    if (hasId) {
      const waiter = this.pending.get(String(id));
      if (!waiter) return;
      this.pending.delete(String(id));
      if (waiter.timer) clearTimeout(waiter.timer);
      if (frame.error && typeof frame.error === 'object') {
        const errObj = frame.error as { message?: string; code?: number };
        waiter.reject(new Error(errObj.message || `JSON-RPC error ${String(errObj.code ?? '')}`));
      } else {
        waiter.resolve(frame.result);
      }
      return;
    }

    if (typeof method === 'string') {
      this.options.onNotification?.(method, (frame.params as Record<string, unknown>) ?? {});
    }
  }

  private async handleIncomingServerRequest(
    id: string | number,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    try {
      let result: unknown;
      if (method === 'approval/request') {
        if (!this.options.onApprovalRequest) {
          result = { outcome: 'rejected' } satisfies DshApprovalOutcome;
        } else {
          result = await this.options.onApprovalRequest(params as unknown as DshApprovalRequestParams);
        }
      } else if (method === 'user-question/ask') {
        if (!this.options.onUserQuestion) {
          result = { cancelled: true } satisfies DshUserQuestionAnswer;
        } else {
          result = await this.options.onUserQuestion(params as unknown as DshUserQuestionRequestParams);
        }
      } else {
        this.writeFrame({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `method not found: ${method}` },
        });
        return;
      }

      if (!this.closed && !this.exited) {
        this.writeFrame({ jsonrpc: '2.0', id, result });
      }
    } catch (err) {
      if (!this.closed && !this.exited) {
        this.writeFrame({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        });
      }
    }
  }

  request<T = unknown>(method: string, params: Record<string, unknown>, timeoutMs = 0): Promise<T> {
    this.start();
    const id = `req_${randomUUID().replaceAll('-', '')}`;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`DSH RPC timeout after ${timeoutMs}ms: ${method}`));
        }, timeoutMs);
      }
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      try {
        this.writeFrame({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  initialize(params: DshInitializeParams, timeoutMs = 45000): Promise<{ serverInfo?: { name: string; version: string } }> {
    return this.request('initialize', params as unknown as Record<string, unknown>, timeoutMs);
  }

  prompt(sessionId: string, text: string): Promise<{ messageId: string }> {
    return this.request('session/prompt', {
      sessionId,
      contentBlocks: [{ type: 'text', text }],
    });
  }

  query(sessionId: string, text: string): Promise<unknown> {
    return this.request('session/query', {
      sessionId,
      contentBlocks: [{ type: 'text', text }],
    });
  }

  setPermissionPreset(sessionId: string, preset: PermissionMode): Promise<unknown> {
    return this.query(sessionId, `/permission ${preset}`);
  }

  resume(sessionId: string): Promise<Record<string, never>> {
    return this.request('session/resume', { sessionId });
  }

  wait(sessionId: string): Promise<Record<string, never>> {
    return this.request('session/wait', { sessionId });
  }

  async shutdown(timeoutMs = 5000): Promise<void> {
    if (!this.closed) {
      try {
        if (this.child && !this.exited) {
          await this.request('shutdown', {}, timeoutMs);
        }
      } catch {
        // Force kill below
      } finally {
        this.forceClose();
      }
    }
    if (this.child && !this.exited) {
      await Promise.race([
        this.exitPromise,
        new Promise<void>((r) => setTimeout(r, 1000)),
      ]);
    }
  }

  forceClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.rl?.close();
    this.rejectAllPending(new Error('DshSdkClient closed'));
    if (this.child && !this.exited) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
    }
  }
}
