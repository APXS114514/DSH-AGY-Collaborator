#!/usr/bin/env node
/**
 * One-click release packager:  pnpm package   (or: node scripts/package-release.mjs)
 *
 * Builds everything, stages a self-contained test bundle and zips it:
 *
 *   release/agy-dsh-collab-v<version>/
 *     plugin/agy-dsh-collab/          Antigravity plugin (MCP server, skills, rules, sidecar, logo)
 *     dsh-board/dsh-agy-collab-board/ DSH Web UI plugin (built lib/, icon, locale, cordis patch)
 *     install.mjs / install.cmd / install-all.cmd / install.sh
 *     README-INSTALL.md, MANIFEST.json (sha256 of every file)
 *   release/agy-dsh-collab-v<version>.zip
 *
 * Flags: --skip-build   reuse existing build output
 *        --out <dir>    output directory (default: <repo>/release)
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const skipBuild = argv.includes('--skip-build');
const outIdx = argv.indexOf('--out');
const outRoot = path.resolve(outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1] : path.join(root, 'release'));

const log = (m) => console.log(`[package] ${m}`);
const fail = (m) => {
  console.error(`[package] ERROR: ${m}`);
  process.exit(1);
};

// 1. Build ---------------------------------------------------------------------------------------------------------
if (!skipBuild) {
  log('pnpm run build ...');
  const res = spawnSync('pnpm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: true });
  if (res.status !== 0) fail('build failed');
}

const pluginSrc = path.join(root, 'packages', 'agy-plugin');
const boardSrc = path.join(root, 'packages', 'dsh-collab-board');
const pluginJson = JSON.parse(fs.readFileSync(path.join(pluginSrc, 'plugin.json'), 'utf8'));
const boardJson = JSON.parse(fs.readFileSync(path.join(boardSrc, 'package.json'), 'utf8'));
const version = pluginJson.version;
if (!version) fail('packages/agy-plugin/plugin.json has no version');

// 2. Stage ---------------------------------------------------------------------------------------------------------
const stageName = `agy-dsh-collab-v${version}`;
const stageDir = path.join(outRoot, stageName);
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

const skipFile = (name) => name.endsWith('.map') || name === '.DS_Store' || name.endsWith('.tmp');
function copyTree(from, to) {
  fs.cpSync(from, to, {
    recursive: true,
    filter: (src) => !skipFile(path.basename(src)),
  });
}

const PLUGIN_ENTRIES = ['plugin.json', 'mcp_config.json', 'assets', 'skills', 'agents', 'rules', 'sidecars', 'dist'];
const pluginDest = path.join(stageDir, 'plugin', 'agy-dsh-collab');
fs.mkdirSync(pluginDest, { recursive: true });
for (const entry of PLUGIN_ENTRIES) {
  const from = path.join(pluginSrc, entry);
  if (!fs.existsSync(from)) fail(`missing built plugin entry: packages/agy-plugin/${entry} (run without --skip-build)`);
  copyTree(from, path.join(pluginDest, entry));
}

const boardDest = path.join(stageDir, 'dsh-board', boardJson.name);
fs.mkdirSync(path.join(boardDest, 'lib'), { recursive: true });
for (const f of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'icon.svg']) {
  const from = path.join(boardSrc, f);
  if (!fs.existsSync(from)) fail(`missing built DSH board file: packages/dsh-collab-board/${f}`);
  fs.copyFileSync(from, path.join(boardDest, f));
}
copyTree(path.join(boardSrc, 'locale'), path.join(boardDest, 'locale'));
const boardPkg = { ...boardJson };
delete boardPkg.devDependencies;
delete boardPkg.scripts;
fs.writeFileSync(path.join(boardDest, 'package.json'), JSON.stringify(boardPkg, null, 2) + '\n', 'utf8');

const releaseDir = path.join(root, 'scripts', 'release');
// Include the same runtime discovery and SDK probe used by the plugin, without requiring a checkout or npm.
await build({
  entryPoints: [path.join(releaseDir, 'install.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  outfile: path.join(stageDir, 'install.mjs'),
});
for (const f of ['install.cmd', 'install-all.cmd', 'install.sh']) {
  fs.copyFileSync(path.join(releaseDir, f), path.join(stageDir, f));
}
try {
  fs.chmodSync(path.join(stageDir, 'install.sh'), 0o755);
} catch {
  // best effort on Windows
}
fs.writeFileSync(
  path.join(stageDir, 'README-INSTALL.md'),
  fs.readFileSync(path.join(releaseDir, 'README-INSTALL.template.md'), 'utf8').replaceAll('{{VERSION}}', version),
  'utf8',
);

// 3. Safety scan: no secrets, no local-profile leakage ----------------------------------------------------------------
function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{24,}/,
  /(?:API_KEY|apiKey|api_key)["']?\s*[:=]\s*["'][A-Za-z0-9_\-]{24,}["']/,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/,
];
const files = walk(stageDir);
for (const f of files) {
  if (/\.credentials|\.env$/i.test(path.basename(f))) fail(`credential-like file staged: ${f}`);
  if (!/\.(js|mjs|json|md|yml|yaml|svg|html|css|cmd|sh|ts)$/i.test(f)) continue;
  const text = fs.readFileSync(f, 'utf8');
  for (const re of SECRET_PATTERNS) {
    if (re.test(text)) fail(`possible secret matched ${re} in ${path.relative(stageDir, f)}`);
  }
}

// 4. Manifest ------------------------------------------------------------------------------------------------------
const manifestFiles = walk(stageDir)
  .map((f) => {
    const buf = fs.readFileSync(f);
    return {
      path: path.relative(stageDir, f).split(path.sep).join('/'),
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    };
  })
  .sort((a, b) => a.path.localeCompare(b.path));
fs.writeFileSync(
  path.join(stageDir, 'MANIFEST.json'),
  JSON.stringify(
    {
      name: 'agy-dsh-collab',
      version,
      builtAt: new Date().toISOString(),
      node: process.version,
      components: { agyPlugin: pluginJson.name, dshBoard: `${boardJson.name}@${boardJson.version}` },
      files: manifestFiles,
    },
    null,
    2,
  ) + '\n',
  'utf8',
);

// 5. Zip -----------------------------------------------------------------------------------------------------------
const zipPath = path.join(outRoot, `${stageName}.zip`);
fs.rmSync(zipPath, { force: true });
let archive = zipPath;
let res = spawnSync('tar', ['-a', '-c', '-f', zipPath, '-C', outRoot, stageName], { stdio: 'inherit' });
if (res.status !== 0 || !fs.existsSync(zipPath)) {
  res = spawnSync('zip', ['-r', '-q', zipPath, stageName], { cwd: outRoot, stdio: 'inherit' });
}
if (res.status !== 0 || !fs.existsSync(zipPath)) {
  archive = path.join(outRoot, `${stageName}.tar.gz`);
  res = spawnSync('tar', ['-czf', archive, '-C', outRoot, stageName], { stdio: 'inherit' });
  if (res.status !== 0) fail('could not create an archive (need `tar` or `zip` on PATH); the staged folder is still usable');
}

const sizeKiB = Math.round(fs.statSync(archive).size / 1024);
log(`staged ${manifestFiles.length} files -> ${stageDir}`);
log(`archive: ${archive} (${sizeKiB} KiB)`);
log('send the archive; the tester unzips it and double-clicks install.cmd / install-all.cmd (or runs ./install.sh).');
