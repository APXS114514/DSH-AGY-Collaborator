import fs from 'node:fs';
import path from 'node:path';

const DSH_PKG_SEGMENTS = ['node_modules', '@deepseek-ai', 'dsh'] as const;

function isDshPackageRoot(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, 'lib', 'bin.js'));
  } catch {
    return false;
  }
}

/**
 * Locate the globally installed `@deepseek-ai/dsh` package directory on this machine.
 * Resolution order: `AGY_DSH_ROOT` env > dir derived from `AGY_DSH_SDK_COMMAND` > well-known npm global
 * layouts (node dir, `%APPDATA%/npm`, POSIX prefixes) > every `PATH` entry (Windows `dsh.cmd` shims sit next
 * to `node_modules`, POSIX shims sit in `<prefix>/bin`).
 */
export function locateDshPackageRoot(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates: string[] = [];

  const explicit = env.AGY_DSH_ROOT?.trim();
  if (explicit) candidates.push(path.resolve(explicit));

  const sdkCmd = env.AGY_DSH_SDK_COMMAND?.trim();
  if (sdkCmd) {
    let binPath = sdkCmd;
    if (sdkCmd.startsWith('[')) {
      try {
        const parsed = JSON.parse(sdkCmd) as unknown;
        binPath = Array.isArray(parsed)
          ? (parsed.find((p): p is string => typeof p === 'string' && p.toLowerCase().includes('dsh')) ?? '')
          : '';
      } catch {
        binPath = '';
      }
    }
    if (binPath) {
      const normalized = path.resolve(binPath);
      const marker = `${path.sep}@deepseek-ai${path.sep}dsh`;
      const idx = normalized.toLowerCase().lastIndexOf(marker.toLowerCase());
      if (idx >= 0) candidates.push(normalized.slice(0, idx + marker.length));
    }
  }

  // PATH first: it is the `dsh` the user actually runs (Windows `dsh.cmd` shims sit next to `node_modules`,
  // POSIX shims sit in `<prefix>/bin`).
  for (const entry of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    const dir = entry.trim();
    if (!dir) continue;
    candidates.push(path.join(dir, ...DSH_PKG_SEGMENTS));
    candidates.push(path.join(dir, '..', 'lib', ...DSH_PKG_SEGMENTS));
  }

  const nodeDir = path.dirname(process.execPath);
  candidates.push(path.join(nodeDir, ...DSH_PKG_SEGMENTS));
  candidates.push(path.join(nodeDir, '..', 'lib', ...DSH_PKG_SEGMENTS));
  if (env.APPDATA) candidates.push(path.join(env.APPDATA, 'npm', ...DSH_PKG_SEGMENTS));
  if (env.NPM_CONFIG_PREFIX) {
    candidates.push(path.join(env.NPM_CONFIG_PREFIX, ...DSH_PKG_SEGMENTS));
    candidates.push(path.join(env.NPM_CONFIG_PREFIX, 'lib', ...DSH_PKG_SEGMENTS));
  }
  candidates.push(
    path.join('/usr/local/lib', ...DSH_PKG_SEGMENTS),
    path.join('/usr/lib', ...DSH_PKG_SEGMENTS),
    path.join('/opt/homebrew/lib', ...DSH_PKG_SEGMENTS),
  );

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (isDshPackageRoot(resolved)) return resolved;
  }
  return undefined;
}

/** `<dshRoot>/lib/bin.js`, the Node entrypoint for `dsh`. */
export function locateDshBin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = locateDshPackageRoot(env);
  return root ? path.join(root, 'lib', 'bin.js') : undefined;
}
