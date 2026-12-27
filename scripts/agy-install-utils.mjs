import fs from 'node:fs';
import path from 'node:path';
import { diagnoseDshRuntime } from '../packages/shared/dist/dsh-probe.js';

const entries = ['plugin.json', 'mcp_config.json', 'assets', 'skills', 'agents', 'rules', 'sidecars', 'dist'];

function readSavedEnv(file) {
  if (!fs.existsSync(file)) return {};
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const env = config.mcpServers?.dsh?.env ?? {};
    if (typeof env === 'object' && !Array.isArray(env)) return env;
  } catch {
    // JSON parse errors may contain secrets from the existing configuration.
  }
  throw new Error(`Cannot read DSH environment from ${file}. Check the JSON before reinstalling.`);
}

async function checkRuntime(savedEnv) {
  // Never execute commands from an existing plugin config in the installer's context.
  if (savedEnv.AGY_DSH_SDK_COMMAND || savedEnv.AGY_DSH_ROOT || savedEnv.ELECTRON_RUN_AS_NODE || savedEnv.PATH || savedEnv.Path) {
    console.log('[agy-dsh-collab] Preserving custom DSH runtime settings. SDK check skipped.');
    return;
  }
  const runtime = await diagnoseDshRuntime();
  const label = `DSH ${runtime.source}${runtime.version ? ' ' + runtime.version : ''}`;
  if (runtime.ready) {
    console.log(`[agy-dsh-collab] ${label}: SDK handshake successful.`);
  } else {
    console.warn(`[agy-dsh-collab] WARN: ${label}: ${runtime.error ?? 'SDK handshake failed.'} Continuing installation.`);
  }
}

export async function installAgyFiles(src, dest, { dryRun, skipVerify, removeDir }) {
  for (const entry of entries) {
    if (!fs.existsSync(path.join(src, entry))) throw new Error(`Missing required plugin entry "${entry}" in ${src}.`);
  }
  if (dryRun) return;

  const savedEnv = readSavedEnv(path.join(dest, 'mcp_config.json'));
  if (!skipVerify) await checkRuntime(savedEnv);
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of entries) {
    const from = path.join(src, entry);
    const to = path.join(dest, entry);
    if (entry === 'mcp_config.json' && Object.keys(savedEnv).length) {
      const config = JSON.parse(fs.readFileSync(from, 'utf8'));
      const server = config.mcpServers.dsh;
      server.env = { ...savedEnv, ...server.env };
      fs.writeFileSync(to, JSON.stringify(config, null, 2) + '\n', 'utf8');
      continue;
    }
    if (removeDir && fs.statSync(from).isDirectory()) removeDir(to);
    fs.cpSync(from, to, { recursive: true, force: true });
  }
}
