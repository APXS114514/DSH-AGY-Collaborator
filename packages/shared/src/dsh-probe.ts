import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { DshDesktopIncompleteError, resolveDshRuntime, type DshRuntime } from './dsh-runtime.js';
import { DEFAULT_CONFIG } from './schema.js';

// Return a stable code for the localized sidecar and a safe message for the installer.
const diagnosticErrors = {
  not_found: 'Cannot locate DSH. Install Desktop or set AGY_DSH_ROOT to the CLI package directory.',
  desktop_incomplete: 'Desktop installation files are missing or inaccessible. Check permissions or repair Desktop.',
  invalid_command: 'Check AGY_DSH_SDK_COMMAND. Supply an executable or a JSON argument array.',
  launch_failed: 'Cannot start DSH. Check the runtime path and executable permissions.',
  temp_home_failed: 'Cannot create or remove a temporary DSH home. Check temporary folder permissions.',
  sdk_timeout: 'DSH SDK initialization timed out. Check the runtime and SDK profile.',
  sdk_input_closed: 'DSH closed its SDK input. Check the runtime version.',
  sdk_read_failed: 'Cannot read the DSH SDK response.',
  sdk_exited: 'DSH exited before initialization. Check the runtime version and SDK profile.',
  sdk_rejected: 'DSH rejected SDK initialization. Check the runtime version and SDK profile.',
};
type DiagnosticCode = keyof typeof diagnosticErrors;

export interface DshRuntimeDiagnostic {
  source: DshRuntime['source'] | 'unknown';
  version?: string;
  ready: boolean;
  errorCode?: DiagnosticCode;
  error?: string;
}

function failure(source: DshRuntimeDiagnostic['source'], errorCode: DiagnosticCode): DshRuntimeDiagnostic {
  return { source, ready: false, errorCode, error: diagnosticErrors[errorCode] };
}

const execute = promisify(execFile);

// initialize.serverInfo.version identifies the SDK protocol, not the installed DSH release.
async function cliVersion({ source, command, args, env }: DshRuntime, home: string): Promise<string | undefined> {
  if (source === 'custom' || args.at(-2) !== '--profile' || args.at(-1) !== 'sdk') return;
  try {
    const { stdout } = await execute(command, [...args.slice(0, -2), '--version'], {
      cwd: home,
      env: { ...process.env, ...env, DSH_HOME: home },
      windowsHide: true,
      timeout: 3000,
      killSignal: 'SIGKILL',
      maxBuffer: 8192,
    });
    return stdout.match(/\bv?(\d+\.\d+\.\d+(?:-[\w.-]{1,48})?)\b/)?.[1];
  } catch {
    // Some launchers only support SDK mode. The handshake still determines readiness.
    return undefined;
  }
}

/** Probe the SDK transport only. Never start a session or read credentials from the user's DSH home. */
export async function diagnoseDshRuntime(): Promise<DshRuntimeDiagnostic> {
  let runtime: DshRuntime;
  try {
    runtime = resolveDshRuntime();
  } catch (err) {
    if (err instanceof DshDesktopIncompleteError) return failure('desktop', 'desktop_incomplete');
    if (process.env.AGY_DSH_SDK_COMMAND?.trim()) return failure('custom', 'invalid_command');
    return failure('unknown', 'not_found');
  }

  const { source } = runtime;
  try {
    const home = await mkdtemp(path.join(os.tmpdir(), 'agy-dsh-probe-'));
    try {
      const result = await probeSdk(runtime, home);
      const version = await cliVersion(runtime, home);
      if (version) result.version = version;
      return result;
    } catch {
      return failure(source, 'launch_failed');
    } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  } catch {
    return failure(source, 'temp_home_failed');
  }
}

function probeSdk({ command, args, env, source }: DshRuntime, home: string): Promise<DshRuntimeDiagnostic> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: home,
      env: { ...process.env, ...env, DSH_HOME: home, DSH_PERMISSION_MODE: 'read-only' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    let result: DshRuntimeDiagnostic | undefined;
    let timer = setTimeout(() => fail('sdk_timeout'), 15000);

    function stop() {
      lines.close();
      child.stdout.destroy();
      child.stdin.destroy();
      if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
    }
    function fail(code: DiagnosticCode) {
      result ??= failure(source, code);
      stop();
    }

    // Never return raw child output, arguments, or exception messages to the sidecar.
    child.on('error', (err: NodeJS.ErrnoException) => {
      const missing = err.code === 'ENOENT' && source === 'path';
      result ??= failure(source, missing ? 'not_found' : 'launch_failed');
    });
    child.stdin.on('error', () => fail('sdk_input_closed'));
    lines.on('error', () => fail('sdk_read_failed'));
    child.once('close', () => {
      clearTimeout(timer);
      lines.close();
      resolve(result ?? failure(source, 'sdk_exited'));
    });
    lines.on('line', (line) => {
      if (result) return;
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        return; // Some launchers print a banner before the NDJSON stream.
      }
      if (frame?.jsonrpc !== '2.0' || frame.id !== 'probe' || frame.method !== undefined) return;
      if (frame.error || !frame.result || typeof frame.result !== 'object' || Array.isArray(frame.result)) {
        return fail('sdk_rejected');
      }
      result = { source, ready: true };
      clearTimeout(timer);
      timer = setTimeout(stop, 2000);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'stop', method: 'shutdown', params: {} }) + '\n');
    });
    const params = {
      cwd: home,
      provider: DEFAULT_CONFIG.defaultProvider,
      model: DEFAULT_CONFIG.defaultModel,
      approvalRequests: true,
      capabilities: { userQuestions: true },
    };
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'probe', method: 'initialize', params }) + '\n');
  });
}
