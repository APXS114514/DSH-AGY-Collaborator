import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, '..');
const packagesRoot = path.resolve(pluginRoot, '..');

const mcpServerSrc = path.join(packagesRoot, 'agy-dsh-mcp', 'dist', 'mcp-server.mjs');
const mcpMapSrc = path.join(packagesRoot, 'agy-dsh-mcp', 'dist', 'mcp-server.mjs.map');
const sidecarMainSrc = path.join(packagesRoot, 'agy-dsh-mcp', 'dist', 'sidecar-main.mjs');
const sidecarMapSrc = path.join(packagesRoot, 'agy-dsh-mcp', 'dist', 'sidecar-main.mjs.map');
const appHtmlSrc = path.join(packagesRoot, 'agy-dsh-app-ui', 'dist', 'index.html');

if (!fs.existsSync(mcpServerSrc)) {
  throw new Error(`Missing built MCP server bundle: ${mcpServerSrc}`);
}
if (!fs.existsSync(sidecarMainSrc)) {
  throw new Error(`Missing built sidecar bundle: ${sidecarMainSrc}`);
}
if (!fs.existsSync(appHtmlSrc)) {
  throw new Error(`Missing built MCP App HTML bundle: ${appHtmlSrc}`);
}
const swarmSkillSrc = path.join(pluginRoot, 'skills', 'dsh-swarm', 'SKILL.md');
const supervisorAgentSrc = path.join(pluginRoot, 'agents', 'dsh-supervisor.md');
if (!fs.existsSync(swarmSkillSrc)) {
  throw new Error(`Missing required plugin skill: ${swarmSkillSrc}`);
}
if (!fs.existsSync(supervisorAgentSrc)) {
  throw new Error(`Missing required plugin agent: ${supervisorAgentSrc}`);
}

const distDir = path.join(pluginRoot, 'dist');
fs.mkdirSync(distDir, { recursive: true });

fs.copyFileSync(mcpServerSrc, path.join(distDir, 'mcp-server.mjs'));
if (fs.existsSync(mcpMapSrc)) {
  fs.copyFileSync(mcpMapSrc, path.join(distDir, 'mcp-server.mjs.map'));
}
fs.copyFileSync(appHtmlSrc, path.join(distDir, 'app.html'));

const sidecarDir = path.join(pluginRoot, 'sidecars', 'dsh_board');
fs.mkdirSync(sidecarDir, { recursive: true });
fs.copyFileSync(sidecarMainSrc, path.join(sidecarDir, 'main.mjs'));
if (fs.existsSync(sidecarMapSrc)) {
  fs.copyFileSync(sidecarMapSrc, path.join(sidecarDir, 'main.mjs.map'));
}

const sidecarRequired = ['sidecar.json', 'package.json', 'index.html', 'styles.css', 'app.js', 'main.mjs'];
for (const file of sidecarRequired) {
  const full = path.join(sidecarDir, file);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing sidecar artifact: ${full}`);
  }
}

const sidecarManifest = JSON.parse(fs.readFileSync(path.join(sidecarDir, 'sidecar.json'), 'utf8'));
if (
  sidecarManifest.has_web_ui !== true ||
  !sidecarManifest.ui_config?.views?.some((v) => v.entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE')
) {
  throw new Error('sidecars/dsh_board/sidecar.json must declare has_web_ui: true and SIDECAR_UI_ENTRYPOINT_AUX_PANE');
}

const ALLOWED_KEYS = new Set([
  'name',
  'description',
  'logo',
  'suggestedPrompts',
  'displayName',
  'version',
  'author',
  'homepage',
  'repository',
  'disabled',
]);

const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8'));
for (const key of Object.keys(manifest)) {
  if (!ALLOWED_KEYS.has(key)) {
    throw new Error(`plugin.json contains unsupported top-level key: ${key}`);
  }
}

const appSize = fs.statSync(path.join(distDir, 'app.html')).size;
const sidecarSize = fs.statSync(path.join(sidecarDir, 'main.mjs')).size;
if (appSize >= 10 * 1024 * 1024) {
  throw new Error(`app.html exceeds 10 MiB limit (${appSize} bytes)`);
}

console.log(
  `[agy-plugin] staged dist/mcp-server.mjs, dist/app.html (${Math.round(appSize / 1024)} KiB), sidecars/dsh_board/main.mjs (${Math.round(sidecarSize / 1024)} KiB), skills/dsh-swarm/SKILL.md, and agents/dsh-supervisor.md`,
);
