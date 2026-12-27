import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, '..');

function rpcCall(child: ReturnType<typeof spawn>, id: number, method: string, params: Record<string, unknown>) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
    const timer = setTimeout(() => {
      rl.close();
      reject(new Error(`Timeout waiting for ${method}`));
    }, 8000);
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
        if (msg.id === id) {
          clearTimeout(timer);
          rl.close();
          if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
          else resolve(msg.result ?? {});
        }
      } catch {
        // ignore
      }
    });
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

describe('@agy-dsh-collab/plugin', () => {
  let tempHome: string | undefined;
  let child: ReturnType<typeof spawn> | undefined;

  afterEach(() => {
    child?.kill();
    if (tempHome) fs.rmSync(tempHome, { recursive: true, force: true });
  });

  it('has valid plugin.json, mcp_config.json, SKILL.md, AGENTS.md, and staged dist/', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')) as Record<string, unknown>;
    expect(manifest.name).toBe('agy-dsh-collab');
    expect(Array.isArray(manifest.suggestedPrompts)).toBe(true);
    expect((manifest.suggestedPrompts as string[]).length).toBe(3);

    const mcpConfig = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'mcp_config.json'), 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };
    expect(mcpConfig.mcpServers.dsh?.command).toBe('node');
    expect(mcpConfig.mcpServers.dsh?.args).toEqual(['${PLUGIN_ROOT}/dist/mcp-server.mjs']);
    expect(mcpConfig.mcpServers.dsh?.env?.AGY_DSH_APP_HTML).toBe('${PLUGIN_ROOT}/dist/app.html');

    const rules = fs.readFileSync(path.join(pluginRoot, 'rules', 'AGENTS.md'), 'utf8');
    expect(rules.startsWith('---')).toBe(false);
    expect(rules).toContain('dsh_set_session_models');
    expect(rules).toContain('dsh_plan_swarm');
    expect(rules).toContain('sidecar://agy-dsh-collab/dsh_board/');
    expect(rules).not.toContain('Official DeepSeek models only');

    expect(fs.existsSync(path.join(pluginRoot, 'skills', 'dsh-executor', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(pluginRoot, 'skills', 'dsh-collab', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(pluginRoot, 'skills', 'dsh-swarm', 'SKILL.md'))).toBe(true);
    const swarmSkill = fs.readFileSync(path.join(pluginRoot, 'skills', 'dsh-swarm', 'SKILL.md'), 'utf8');
    expect(swarmSkill).toContain('dsh_plan_swarm');
    expect(swarmSkill).toContain('Model: "flash"');
    expect(swarmSkill).toContain('flash');
    expect(fs.existsSync(path.join(pluginRoot, 'agents', 'dsh-supervisor.md'))).toBe(true);
    const supervisorAgent = fs.readFileSync(path.join(pluginRoot, 'agents', 'dsh-supervisor.md'), 'utf8');
    const supervisorHeader = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(supervisorAgent)?.[1] ?? '';
    expect(supervisorHeader).toMatch(/^subagent: true$/m);
    expect(supervisorHeader).toMatch(/^mainAgent: false$/m);
    expect(supervisorHeader).toMatch(/^tools: \[read_file, send_message\]$/m);
    expect(supervisorHeader).toMatch(/^inheritMcp: true$/m);
    expect(supervisorHeader).not.toContain('call_mcp_tool');
    expect(supervisorAgent).toContain('dsh_list_models({ conversationId: <rootConvId>, rootConversationId: <rootConvId> })');
    expect(supervisorAgent).toContain('[MCP_UNAVAILABLE]');
    expect(swarmSkill).toContain('[MCP_UNAVAILABLE]');
    expect(swarmSkill).toContain('TypeName: "self"');
    expect(fs.existsSync(path.join(pluginRoot, 'assets', 'logo.svg'))).toBe(true);
    expect(fs.existsSync(path.join(pluginRoot, 'dist', 'mcp-server.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(pluginRoot, 'dist', 'app.html'))).toBe(true);

    const sidecarDir = path.join(pluginRoot, 'sidecars', 'dsh_board');
    for (const file of ['sidecar.json', 'package.json', 'main.mjs', 'index.html', 'styles.css', 'app.js']) {
      expect(fs.existsSync(path.join(sidecarDir, file))).toBe(true);
    }
    const scManifest = JSON.parse(fs.readFileSync(path.join(sidecarDir, 'sidecar.json'), 'utf8')) as {
      has_web_ui?: boolean;
      ui_config?: { views?: Array<{ entrypoint?: string }> };
    };
    expect(scManifest.has_web_ui).toBe(true);
    expect(scManifest.ui_config?.views?.[0]?.entrypoint).toBe('SIDECAR_UI_ENTRYPOINT_AUX_PANE');

    const scHtml = fs.readFileSync(path.join(sidecarDir, 'index.html'), 'utf8');
    expect(scHtml).toContain('/preload.js');
    expect(scHtml).toContain('id="loading"');
    expect(scHtml).toContain('Google+Sans+Flex');
    expect(scHtml).toContain('id="tabbtn-models"');
    expect(scHtml).toContain('tabbtn-overview');
    expect(scHtml).toContain('tabbtn-graph');
    expect(scHtml).toContain('detail-token-bar');
    expect(scHtml).toContain('btn-board-latest');
    expect(scHtml).toContain('detail-changed-files');
    expect(scHtml).toContain('detail-avatar');
    expect(scHtml).toContain('trace-filters');
    expect(scHtml).toContain('btn-trace-density');

    const scJs = fs.readFileSync(path.join(sidecarDir, 'app.js'), 'utf8');
    expect(scJs).toContain('/api/session-models');
    expect(scJs).toContain('window.innerWidth === 0');
    expect(scJs).toContain('lastPolicySig');
    expect(scJs).toContain('renderStructuredDetailHtml');
    expect(scJs).toContain('renderOverviewTab');
    expect(scJs).toContain('renderGraphTab');
    expect(scJs).toContain('seq-ref');
    expect(scJs).toContain('token-seg-cache');
    expect(scJs).toContain('collapsedProjects');
    expect(scJs).toContain('cleanRunTitle');
    expect(scJs).toContain('cleanPreviewText');
    expect(scJs).toContain('formatCompactModel');
    expect(scJs).toContain('formatCompactTokens');
    expect(scJs).toContain('renderClusterGraph');
    expect(scJs).toContain('aggregateMembers');
    expect(scJs).toContain('modelsCheckedOnly');
    expect(scJs).toContain('仅看已勾选');
    expect(scJs).toContain('RETIRED');
    expect(scJs).toContain('whalePalette');
    expect(scJs).toContain('renderPixelWhaleSvg');
    expect(scJs).toContain('WHALE_HUES');
    expect(scJs).toContain('Changed ');
    expect(scJs).toContain('Execution Trace');
    expect(scJs).toContain('Listed workspace files');
    expect(scJs).toContain('buildTraceItems');
    expect(scJs).toContain('traceFilter');
    expect(scJs).toContain('collectChangedFiles');
    expect(scJs).toContain('DshSonarLogic');
    expect(scJs).toContain('__DSH_SONAR_LOGIC__');
    expect(scJs).toContain('__DSH_DETAIL_LOGIC__');
    expect(scJs).toContain('DshDetailLogic');
    expect(scJs).toContain('summarizeExploreGroup');
    expect(scJs).toContain('compactTraceItems');
    expect(scJs).toContain('changed-diff-frame');
    expect(scJs).toContain('has-preview');
    expect(scJs).toContain('btn-trace-density');
    expect(scJs).toContain('renderSonarGraph');
    expect(scJs).toContain('layoutSonarPods');
    expect(scJs).toContain('svgTextWidth');
    expect(scJs).toContain('getSonarLod');
    expect(scJs).toContain('sonar-zoom-bar');
    expect(scJs).toContain('sonar-inspector');
    expect(scJs).toContain('clampSonarPan');
    expect(scJs).toContain('computeLineageNodeWidth');
    expect(scJs).toContain('truncateMonoByWidth');
    expect(scJs).toContain('gn-clip-');
    expect(scJs).toContain('sonar-sweep');
    expect(scJs).toContain('sonar-crosshair');
    expect(scJs).toContain('sonar-wave-hint');
    expect(scJs).toContain('computeLineageSwimlaneLayout');
    expect(scJs).toContain('computeBoardOrbitLayout');
    expect(scJs).toContain('graph-canvas-stage');
    expect(scJs).toContain('prefersReducedMotion');

    const scCss = fs.readFileSync(path.join(sidecarDir, 'styles.css'), 'utf8');
    expect(scCss).toContain('@media (max-width: 420px)');
    expect(scCss).toContain('.token-bar');
    expect(scCss).toContain('changed-files-card');
    expect(scCss).toContain('.changed-diff-frame');
    expect(scCss).toContain('.tl-main.has-preview');
    expect(scCss).toContain('whale-f0');
    expect(scCss).toContain('.sonar-stage');
    expect(scCss).toContain('.sonar-zoom-bar');
    expect(scCss).toContain('.sonar-pulse');
    expect(scCss).toContain('.sonar-inspector');
    expect(scCss).toContain('sonar-sweep');
    expect(scCss).toContain('sonar-crosshair');
    expect(scCss).toContain('sonar-wave-hint');
    expect(scCss).toContain('.lineage-stage');
    expect(scCss).toContain('.board-orbit-stage');
    expect(scCss).toContain('prefers-reduced-motion');

    const scMain = fs.readFileSync(path.join(sidecarDir, 'main.mjs'), 'utf8');
    expect(scMain).toContain('sidecar_sdk');
  });

  it('serves the slim singlefile MCP App HTML from staged dist/mcp-server.mjs', async () => {
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-plugin-test-'));
    const serverPath = path.join(pluginRoot, 'dist', 'mcp-server.mjs');
    const appHtmlPath = path.join(pluginRoot, 'dist', 'app.html');

    child = spawn(process.execPath, [serverPath], {
      env: {
        ...process.env,
        AGY_DSH_COLLAB_HOME: tempHome,
        AGY_DSH_APP_HTML: appHtmlPath,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    await rpcCall(child, 1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'plugin-verify', version: '0.1.0' },
    });
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const res = (await rpcCall(child, 2, 'resources/read', { uri: 'ui://agy-dsh-collab/app.html' })) as {
      contents?: Array<{ text?: string; mimeType?: string }>;
    };
    const text = res.contents?.[0]?.text ?? '';
    expect(res.contents?.[0]?.mimeType).toBe('text/html;profile=mcp-app');
    expect(text).toContain('id="loading"');
    expect(text).toContain('DSH Collab');
    expect(text.length).toBeGreaterThan(10_000);
    expect(text.length).toBeLessThan(600 * 1024);
  });
});
