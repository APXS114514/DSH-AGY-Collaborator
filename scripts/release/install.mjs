#!/usr/bin/env node
/**
 * agy-dsh-collab one-click installer (zero npm dependencies, Node >= 18).
 *
 *   node install.mjs                 install the Antigravity plugin (MCP server + skills + rules + DSH Collab sidecar)
 *   node install.mjs --all           ...and also mount the DSH Web UI board plugin into the `web` profile
 *   node install.mjs --dsh-board     only the DSH Web UI board plugin
 *   node install.mjs --uninstall     remove what this installer added (add --dsh-board / --all to scope it)
 *   node install.mjs --dry-run       print the plan without touching anything
 *
 * Options: --agy-dir <dir> --dsh-home <dir> --profile <name> --skip-pnpm --skip-verify --yes
 * Never touches ~/.dsh/sessions, ~/.dsh/.credentials.yaml or any project repository.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};

const dryRun = flag('dry-run');
const uninstall = flag('uninstall');
const wantAll = flag('all');
const wantBoardOnly = flag('dsh-board');
const doAgy = !wantBoardOnly;
const doBoard = wantAll || wantBoardOnly;

const home = os.homedir();
const agyDir = path.resolve(opt('agy-dir', path.join(home, '.gemini', 'config', 'plugins', 'agy-dsh-collab')));
const dshHome = path.resolve(opt('dsh-home', path.join(home, '.dsh')));
const profileName = opt('profile', 'web');
const profileDir = path.join(dshHome, 'profiles', profileName);
const boardDest = path.join(dshHome, 'plugins-local', 'dsh-agy-collab-board');
const BOARD_PKG = 'dsh-agy-collab-board';

const AGY_ENTRIES = ['plugin.json', 'mcp_config.json', 'assets', 'skills', 'agents', 'rules', 'sidecars', 'dist'];
const log = (msg) => console.log(`[agy-dsh-collab] ${msg}`);
const warn = (msg) => console.warn(`[agy-dsh-collab] WARN: ${msg}`);
const fail = (msg) => {
  console.error(`[agy-dsh-collab] ERROR: ${msg}`);
  process.exit(1);
};
const act = (what, fn) => {
  if (dryRun) return log(`(dry-run) ${what}`);
  fn();
  log(what);
};

function rmWithRetry(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  } catch (err) {
    warn(`could not fully remove ${target} (${err.code ?? err.message}); overwriting in place instead`);
  }
}

function preflight() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) fail(`Node.js >= 18 is required (found ${process.versions.node}); Node 22+ recommended.`);
  log(`Node ${process.versions.node}, platform ${process.platform}`);
  if (doAgy && !fs.existsSync(path.join(home, '.gemini'))) {
    warn(`${path.join(home, '.gemini')} not found - is Google Antigravity installed and launched at least once?`);
  }
  const dsh = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['dsh'], { encoding: 'utf8' });
  if (dsh.status !== 0) {
    warn('`dsh` (DeepSeek Harness CLI) was not found on PATH. Install it first: npm i -g @deepseek-ai/dsh (or set AGY_DSH_ROOT).');
  }
}

function installAgyPlugin() {
  const src = path.join(here, 'plugin', 'agy-dsh-collab');
  for (const entry of AGY_ENTRIES) {
    if (!fs.existsSync(path.join(src, entry))) fail(`package is incomplete, missing plugin/agy-dsh-collab/${entry}`);
  }
  act(`install Antigravity plugin -> ${agyDir}`, () => {
    fs.mkdirSync(agyDir, { recursive: true });
    for (const entry of AGY_ENTRIES) {
      const from = path.join(src, entry);
      const to = path.join(agyDir, entry);
      if (fs.statSync(from).isDirectory()) rmWithRetry(to);
      fs.cpSync(from, to, { recursive: true, force: true });
    }
  });
  log('Antigravity: reopen the Customizations page (or restart Antigravity) - "DSH Collab Executor" should appear, enabled.');
}

function uninstallAgyPlugin() {
  if (!fs.existsSync(agyDir)) return log(`Antigravity plugin not installed at ${agyDir}`);
  act(`remove Antigravity plugin ${agyDir}`, () => rmWithRetry(agyDir));
}

function backupProfileFiles() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(profileDir, `.backup-agy-dsh-collab-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['package.json', 'pnpm-lock.yaml']) {
    const f = path.join(profileDir, name);
    if (fs.existsSync(f)) fs.copyFileSync(f, path.join(dir, name));
  }
  return dir;
}

function restoreProfileFiles(backupDir) {
  for (const name of ['package.json', 'pnpm-lock.yaml']) {
    const f = path.join(backupDir, name);
    if (fs.existsSync(f)) fs.copyFileSync(f, path.join(profileDir, name));
  }
}

function runPnpmInstall() {
  if (flag('skip-pnpm')) return log('skipped `pnpm install` (--skip-pnpm)');
  const res = spawnSync('pnpm', ['install'], { cwd: profileDir, stdio: 'inherit', shell: true });
  if (res.status !== 0) throw new Error('`pnpm install` failed in the DSH web profile (is pnpm installed? npm i -g pnpm)');
}

function verifyDshConfig() {
  if (flag('skip-verify')) return log('skipped `dsh --profile ... --dump-config` verification (--skip-verify)');
  const res = spawnSync('dsh', ['--profile', profileName, '--dump-config'], {
    encoding: 'utf8',
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`dsh --profile ${profileName} --dump-config exited with ${res.status}`);
  if ((res.stderr ?? '').trim()) throw new Error(`dsh reported warnings:\n${res.stderr.trim().slice(0, 1500)}`);
  if (!(res.stdout ?? '').includes('agy-collab-board')) throw new Error('dump-config does not list the agy-collab-board plugin');
  log('dsh --dump-config: exit 0, no warnings, agy-collab-board mounted.');
}

function readProfilePackage() {
  const file = path.join(profileDir, 'package.json');
  if (!fs.existsSync(file)) {
    fail(`DSH profile not found: ${file}. Launch \`dsh --profile ${profileName}\` once so it creates the profile, then re-run.`);
  }
  return { file, json: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

function installBoardPlugin() {
  const src = path.join(here, 'dsh-board', BOARD_PKG);
  if (!fs.existsSync(path.join(src, 'lib', 'index.js'))) fail('package is incomplete, missing dsh-board/' + BOARD_PKG);
  const { file, json } = readProfilePackage();
  const linkSpec = `link:${boardDest.replace(/\\/g, '/')}`;

  if (dryRun) {
    log(`(dry-run) copy ${BOARD_PKG} -> ${boardDest}`);
    log(`(dry-run) back up ${file} (+ pnpm-lock.yaml), add dependency "${BOARD_PKG}": "${linkSpec}" and dsh.profile.bundles entry, run pnpm install, verify with dsh --dump-config`);
    return;
  }

  const backupDir = backupProfileFiles();
  log(`backed up profile files -> ${backupDir}`);
  try {
    rmWithRetry(boardDest);
    fs.mkdirSync(path.dirname(boardDest), { recursive: true });
    fs.cpSync(src, boardDest, { recursive: true, force: true });

    json.dependencies = { ...(json.dependencies ?? {}), [BOARD_PKG]: linkSpec };
    json.dsh = json.dsh ?? {};
    json.dsh.profile = json.dsh.profile ?? {};
    const bundles = Array.isArray(json.dsh.profile.bundles) ? json.dsh.profile.bundles : [];
    if (!bundles.includes(BOARD_PKG)) bundles.push(BOARD_PKG);
    json.dsh.profile.bundles = bundles;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n', 'utf8');

    runPnpmInstall();
    verifyDshConfig();
    log(`DSH Web UI board mounted (profile "${profileName}"). Restart \`dsh web\` and hard-refresh (Ctrl+F5).`);
  } catch (err) {
    warn(String(err instanceof Error ? err.message : err));
    restoreProfileFiles(backupDir);
    rmWithRetry(boardDest);
    fail(`DSH board install rolled back; package.json / pnpm-lock.yaml restored from ${backupDir}`);
  }
}

function uninstallBoardPlugin() {
  const { file, json } = readProfilePackage();
  if (dryRun) return log(`(dry-run) remove "${BOARD_PKG}" from ${file}, pnpm install, delete ${boardDest}`);
  const backupDir = backupProfileFiles();
  log(`backed up profile files -> ${backupDir}`);
  if (json.dependencies) delete json.dependencies[BOARD_PKG];
  if (Array.isArray(json.dsh?.profile?.bundles)) {
    json.dsh.profile.bundles = json.dsh.profile.bundles.filter((b) => b !== BOARD_PKG);
  }
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n', 'utf8');
  try {
    runPnpmInstall();
  } catch (err) {
    warn(String(err instanceof Error ? err.message : err));
  }
  rmWithRetry(boardDest);
  log('DSH Web UI board removed. Restart `dsh web`.');
}

preflight();
if (uninstall) {
  if (doAgy) uninstallAgyPlugin();
  if (doBoard) uninstallBoardPlugin();
} else {
  if (doAgy) installAgyPlugin();
  if (doBoard) installBoardPlugin();
}
log(dryRun ? 'dry-run finished, nothing was changed.' : 'done.');
if (!uninstall && doAgy) {
  log('Tip: collaboration data lives in AGY_DSH_COLLAB_HOME (default: ~/.dsh-agy-collab).');
}
