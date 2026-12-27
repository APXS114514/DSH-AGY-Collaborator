import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { locateDshBin } from './dsh-locate.js';

export interface DshRuntime {
  source: 'custom' | 'npm' | 'desktop' | 'path';
  command: string;
  args: string[];
  /** Additions for the launched process only, never the MCP server. */
  env: Record<string, string>;
}

export class DshDesktopIncompleteError extends Error {
  constructor() {
    super('DeepSeek Harness Desktop files are missing or inaccessible. Check the Desktop installation.');
  }
}

function isFile(name: string): boolean {
  try {
    return fs.statSync(name, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false; // Inaccessible PATH entries must not hide other installations.
  }
}

// Only reject a known mismatch. Leave unfamiliar engine ranges to the CLI itself.
function supportsNode(bin: string): boolean {
  try {
    const manifest = path.resolve(path.dirname(bin), '..', 'package.json');
    const engine = JSON.parse(fs.readFileSync(manifest, 'utf8')).engines?.node;
    if (typeof engine !== 'string') return true;
    const [major, minor, patch] = process.versions.node.split('.').map(Number);
    return engine.split('||').some((range) => {
      const m = /^(\^|>=)\s*(\d+)\.(\d+)\.(\d+)$/.exec(range.trim());
      if (!m || !major || minor === undefined || patch === undefined) return true;
      if (major !== Number(m[2])) return m[1] === '>=' && major > Number(m[2]);
      return minor === Number(m[3]) ? patch >= Number(m[4]) : minor > Number(m[3]);
    });
  } catch {
    return true;
  }
}

// Use an absolute system executable and fixed script. Preserve Unicode install paths.
function registeredWindowsRoots(env: NodeJS.ProcessEnv): string[] {
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  if (!root || !path.isAbsolute(root)) return [];
  const shell = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "$keys = 'HKCU:', 'HKLM:' | ForEach-Object { $_ + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' }",
    "Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | Where-Object DisplayName -eq 'DeepSeek Harness' | Select-Object -ExpandProperty InstallLocation",
  ].join('; ');
  const { stdout } = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout: 3000, windowsHide: true,
  });
  return (stdout ?? '').split(/\r?\n/).filter((dir) => path.isAbsolute(dir));
}

function* windowsRoots(env: NodeJS.ProcessEnv, dirs: string[]) {
  for (const dir of dirs) {
    if (/[\\/]resources[\\/]runtime[\\/]cli[\\/]bin[\\/]?$/i.test(dir)) {
      yield path.resolve(dir, '..', '..', '..', '..');
    }
  }
  if (env.LOCALAPPDATA) yield path.join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness');
  for (const base of [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']]) {
    if (base) yield path.join(base, 'DeepSeek Harness');
  }
  yield* registeredWindowsRoots(env);
}

function platformRuntime(env: NodeJS.ProcessEnv, args: string[], hasNpmFallback: boolean): DshRuntime | undefined {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter)
    .map((dir) => dir.trim().replace(/^"|"$/g, '')).filter((dir) => path.isAbsolute(dir));
  if (process.platform === 'win32') {
    let incomplete = false;
    for (const root of windowsRoots(env, dirs)) {
      const command = path.join(root, 'DeepSeek Harness.exe');
      const archive = path.join(root, 'resources', 'app.asar');
      const launcher = path.join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
      const cli = path.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
      const hasExe = isFile(command);
      const hasLauncher = isFile(launcher);
      // Node sees a file. Electron exposes the ASAR as a directory, so verify its CLI entry there.
      if (!hasExe || !hasLauncher || (!isFile(archive) && !isFile(cli))) {
        if (hasExe || hasLauncher || fs.existsSync(archive)) incomplete = true;
        continue;
      }
      return { source: 'desktop', command, args: ['--expose-internals', cli, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } };
    }
    for (const dir of dirs) {
      const command = path.join(dir, 'dsh.exe');
      if (isFile(command)) return { source: 'path', command, args, env: {} };
    }
    if (incomplete && !hasNpmFallback) throw new DshDesktopIncompleteError();
  } else if (process.platform === 'darwin') {
    // Respect existing executable PATH launchers, including custom CLI wrappers.
    if (dirs.some((dir) => isFile(path.join(dir, 'dsh')))) return;
    const apps = ['/Applications'];
    if (env.HOME) apps.push(path.join(env.HOME, 'Applications'));
    for (const base of apps) {
      const command = path.join(base, 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh');
      if (isFile(command)) return { source: 'desktop', command, args, env: {} };
    }
  }
}

export function resolveDshRuntime({
  profile = 'sdk', patchPaths = [], env = process.env,
}: { profile?: string; patchPaths?: string[]; env?: NodeJS.ProcessEnv } = {}): DshRuntime {
  const patches = patchPaths.filter(Boolean).flatMap((p) => ['--patch', p]);
  const custom = profile === 'sdk' && env.AGY_DSH_SDK_COMMAND?.trim();
  if (custom) {
    let parts: unknown;
    try {
      parts = custom.startsWith('[') ? JSON.parse(custom) : [custom];
    } catch {
      throw new Error('AGY_DSH_SDK_COMMAND must contain valid JSON when using an argument array.');
    }
    if (!Array.isArray(parts) || !parts.every((p) => typeof p === 'string') || !parts[0]?.trim()) {
      throw new Error('AGY_DSH_SDK_COMMAND must specify an executable or a JSON array of command arguments.');
    }
    return { source: 'custom', command: parts[0], args: [...parts.slice(1), ...patches], env: {} };
  }

  const args = ['--profile', profile, ...patches];
  const bin = locateDshBin(profile === 'sdk' ? env : { ...env, AGY_DSH_SDK_COMMAND: undefined });
  const npm: DshRuntime | undefined = bin
    ? { source: 'npm', command: process.execPath, args: [bin, ...args], env: {} }
    : undefined;
  const explicit = env.AGY_DSH_ROOT?.trim();
  if (bin && npm && ((explicit && path.resolve(explicit, 'lib', 'bin.js') === bin) || supportsNode(bin))) return npm;
  const fallback = platformRuntime(env, args, !!npm);
  if (fallback) return fallback;
  if (npm) return npm;
  if (process.platform === 'win32') {
    throw new Error('DSH not found. Install DeepSeek Harness Desktop or set AGY_DSH_ROOT to the npm CLI package directory.');
  }
  return { source: 'path', command: 'dsh', args, env: {} };
}
