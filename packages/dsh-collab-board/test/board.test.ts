import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendTimelineEvents,
  closeCollabChangeBus,
  emptyTokenUsage,
  encodeSegment,
  getCollabPaths,
  getRunEntry,
  locateDshPackageRoot,
  notifyCollabChange,
  postBoardMessage,
  upsertBoardMember,
  upsertRunEntry,
} from '@agy-dsh-collab/shared';
import { apply as applyBoardHost, createCollabApiHandler } from '../src/host/index.js';
import {
  appendDeptToRoleLabel,
  buildTraceItems,
  cleanPreviewText,
  cleanRunTitle,
  collectChangedFiles,
  compactTraceItems,
  DSH_CONTENT_WIDTH_PREF_KEY,
  formatBoardMessageDisplay,
  formatCompactModel,
  groupMembersByProject,
  parseMarkdownBlocks,
  readDshContentWidthPreference,
  resolveDshContentWidth,
  splitLeadingMentions,
  summarizeExploreGroup,
} from '../src/client/ui-utils.js';
import { whaleKindFor, whalePalette } from '../src/client/whales.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

async function invokeHandler(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; headers: Record<string, string>; text: string }> {
  const reqStream = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body), 'utf8')] : []) as IncomingMessage;
  reqStream.method = method;
  reqStream.url = url;
  reqStream.headers = body !== undefined ? { 'content-type': 'application/json' } : {};

  const chunks: Buffer[] = [];
  const headers: Record<string, string> = {};
  const resObj = new EventEmitter() as unknown as ServerResponse;
  resObj.statusCode = 200;
  resObj.setHeader = (name: string, value: string | number | readonly string[]) => {
    headers[name.toLowerCase()] = String(value);
    return resObj;
  };
  resObj.end = ((chunk?: unknown) => {
    if (chunk !== undefined) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return resObj;
  }) as ServerResponse['end'];

  await handler(reqStream, resObj);
  return {
    status: resObj.statusCode,
    headers,
    text: Buffer.concat(chunks).toString('utf8'),
  };
}

describe('dsh-agy-collab-board', () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-board-test-'));
  });

  afterEach(() => {
    closeCollabChangeBus(tempHome);
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  it('serves /agy-collab/api/runs, zstd token enrichment, trust rejection, and linked delete', async () => {
    const paths = getCollabPaths(tempHome);
    const sessDir = path.join(paths.dshSessionsDir, encodeSegment('N:/repo'), encodeSegment('sess-b1'));
    fs.mkdirSync(sessDir, { recursive: true });
    const zstdFile = path.join(sessDir, 'session.v4.jsonl.zstd');
    const logContent =
      [
        JSON.stringify({ header: { version: 4 } }),
        JSON.stringify({
          type: 'assistant/message',
          data: { turn: 0, step: 0, usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 } },
        }),
      ].join('\n') + '\n';
    fs.writeFileSync(zstdFile, zlib.zstdCompressSync(Buffer.from(logContent, 'utf8')));

    await upsertRunEntry(
      {
        taskId: 'task-b1',
        title: 'Board run',
        prompt: 'build dashboard',
        cwd: 'N:\\repo',
        dshSessionId: 'sess-b1',
        childSessionIds: [],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        status: 'COMPLETED',
        createdAt: '2026-12-01T12:00:00.000Z',
        updatedAt: '2026-12-01T12:01:00.000Z',
        durationMs: 12000,
        stats: { exploredFiles: 1, commandsRun: 1, editedFiles: 0, thoughts: 1, subagents: 0 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      tempHome,
    );
    await appendTimelineEvents(
      'task-b1',
      [
        {
          seq: 0,
          id: 'ev-b1',
          timestamp: '2026-12-01T12:00:02.000Z',
          kind: 'thought',
          title: 'Thought for 1s',
          hasDetail: true,
          detail: 'hello',
        },
      ],
      tempHome,
    );

    let rejectNext = true;
    const handler = createCollabApiHandler({
      collabHome: tempHome,
      checkRejection: () => (rejectNext ? 403 : undefined),
    });

    const denied = await invokeHandler(handler, 'GET', '/agy-collab/api/runs');
    expect(denied.status).toBe(403);

    rejectNext = false;
    const listRes = await invokeHandler(handler, 'GET', '/agy-collab/api/runs');
    expect(listRes.status).toBe(200);
    const listJson = JSON.parse(listRes.text) as { runs: Array<{ taskId: string; usage: { totalTokens: number } }> };
    expect(listJson.runs).toHaveLength(1);
    expect(listJson.runs[0]!.usage.totalTokens).toBe(100);

    const detailRes = await invokeHandler(handler, 'GET', '/agy-collab/api/runs/task-b1');
    expect(detailRes.status).toBe(200);
    const detailJson = JSON.parse(detailRes.text) as {
      events: unknown[];
      sessionTokens: { usage: { totalTokens: number } };
    };
    expect(detailJson.events).toHaveLength(1);
    expect(detailJson.sessionTokens.usage.totalTokens).toBe(100);

    const delRes = await invokeHandler(handler, 'POST', '/agy-collab/api/runs/delete', {
      taskIds: ['task-b1'],
    });
    expect(delRes.status).toBe(200);
    const delJson = JSON.parse(delRes.text) as { deletedTaskIds: string[]; deletedSessionDirs: string[] };
    expect(delJson.deletedTaskIds).toEqual(['task-b1']);
    expect(delJson.deletedSessionDirs).toHaveLength(1);
    expect(fs.existsSync(sessDir)).toBe(false);
  });

  it('loads built lib/client.js into DSH __ModuleLoader__ without settingsScope and passes 0.2.2-rc.5 compatibility gate', async () => {
    const clientCode = fs.readFileSync(path.join(pkgRoot, 'lib', 'client.js'), 'utf8');
    expect(clientCode).not.toContain('agcb-model-pill');
    expect(clientCode).not.toContain('agcb-model-popover');
    expect(clientCode).not.toContain('/agy-collab/api/defaults');
    expect(clientCode).not.toContain('settingsScope');

    let registeredModule: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> } | undefined;
    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(entry: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> }) {
            registeredModule = entry;
          },
        },
      },
    };
    vm.runInNewContext(clientCode, sandbox);

    expect(registeredModule?.id).toBe('dsh-agy-collab-board');
    const exportsObj = registeredModule!.factory((id) => {
      if (id === 'react' || id === 'react/jsx-runtime') return {};
      throw new Error(`Unexpected external require: ${id}`);
    }) as { inject: string[]; apply: (ctx: unknown) => void };

    expect(exportsObj.inject).toEqual(['slots', 'locale']);

    const injectedSlots: string[] = [];
    const registeredPanels: Array<{ name: string; id?: string; key?: string }> = [];
    exportsObj.apply({
      effect: (fn: () => () => void) => {
        fn();
      },
      locale: {
        register: () => () => {},
        bind: () => (k: string) => k,
      },
      slots: {
        inject: (slot: string, fn: () => unknown) => {
          injectedSlots.push(slot);
          fn();
          return () => {};
        },
        register: (opts: { name: string; id?: string; key?: string }) => {
          registeredPanels.push(opts);
          return () => {};
        },
      },
    });

    expect(injectedSlots).toEqual(['main', 'sidebar.panellist']);
    expect(registeredPanels.some((p) => p.name === 'main' && p.key === 'agy-collab')).toBe(true);
    expect(registeredPanels.some((p) => p.name === 'sidebar.panellist' && p.id === 'agy-collab')).toBe(true);

    const dshPkgRoot = locateDshPackageRoot();
    const bootPath = dshPkgRoot
      ? path.join(dshPkgRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')
      : undefined;
    if (bootPath && fs.existsSync(bootPath)) {
      const bootUrl = pathToFileURL(bootPath).href;
      const { evaluatePluginCompatibility, getDshRuntimeVersion, readPluginMeta } = (await import(/* @vite-ignore */ bootUrl)) as {
        evaluatePluginCompatibility: (manifest: unknown, exemptions: Record<string, string[]>, ver: string) => unknown;
        getDshRuntimeVersion?: () => string;
        readPluginMeta?: (
          specifier: string,
          parentURL: string,
        ) => { title?: Record<string, string>; description?: Record<string, string>; icon?: string; error?: string };
      };
      const manifest = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
      expect(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.5')).toBeUndefined();
      expect(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.2')).toBeUndefined();
      if (typeof getDshRuntimeVersion === 'function') {
        expect(evaluatePluginCompatibility(manifest, {}, getDshRuntimeVersion())).toBeUndefined();
      }

      expect(fs.existsSync(path.join(pkgRoot, 'icon.svg'))).toBe(true);
      const enLoc = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'locale', 'en.json'), 'utf8')) as {
        meta?: { title?: string };
      };
      const zhLoc = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'locale', 'zh.json'), 'utf8')) as {
        meta?: { title?: string };
      };
      expect(enLoc.meta?.title).toBe('AGY Collab Board');
      expect(zhLoc.meta?.title).toBe('AGY 协同展示板');

      if (typeof readPluginMeta === 'function') {
        const fakeParent = pathToFileURL(path.join(pkgRoot, '..', '..', 'package.json')).href;
        const meta = readPluginMeta('dsh-agy-collab-board', fakeParent);
        if (meta && !meta.error) {
          expect(meta.icon).toMatch(/^data:image\/svg\+xml;base64,/);
          expect(meta.title?.zh).toBe('AGY 协同展示板');
        }
      }
    }
  });

  it('serves /agy-collab/api/boards and /agy-collab/api/boards/:boardId and heals stale runs', async () => {
    await upsertRunEntry(
      {
        taskId: 'task-stale-web',
        title: 'Stale Web Run',
        prompt: 'stale',
        cwd: 'N:\\repo',
        dshSessionId: 'sess-stale-web',
        childSessionIds: [],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        status: 'RUNNING',
        ownerPid: 999_999,
        createdAt: '2026-12-02T01:00:00.000Z',
        updatedAt: '2026-12-02T01:00:00.000Z',
        durationMs: 0,
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      tempHome,
    );

    upsertBoardMember(
      'web-board-1',
      { name: 'w1', kind: 'dsh', role: 'Dev', channel: 'core', status: 'active' },
      tempHome,
    );
    postBoardMessage(
      {
        boardId: 'web-board-1',
        author: 'w1',
        authorKind: 'dsh',
        channel: 'core',
        kind: 'help',
        body: '@boss [need-help] Need API token spec',
        helpPayload: { blocker: 'Missing spec', tried: 'Read repo docs', need: 'Clarify auth header' },
      },
      tempHome,
    );

    const handler = createCollabApiHandler({ collabHome: tempHome });
    const runsRes = await invokeHandler(handler, 'GET', '/agy-collab/api/runs');
    expect(runsRes.status).toBe(200);
    expect(getRunEntry('task-stale-web', tempHome)?.status).toBe('INTERRUPTED');

    const boardsRes = await invokeHandler(handler, 'GET', '/agy-collab/api/boards');
    expect(boardsRes.status).toBe(200);
    const boardsJson = JSON.parse(boardsRes.text) as { boards: Array<{ boardId: string; activeHelpCount: number }> };
    expect(boardsJson.boards).toHaveLength(1);
    expect(boardsJson.boards[0]?.boardId).toBe('web-board-1');
    expect(boardsJson.boards[0]?.activeHelpCount).toBe(1);

    const detailRes = await invokeHandler(handler, 'GET', '/agy-collab/api/boards/web-board-1?channel=core');
    expect(detailRes.status).toBe(200);
    const detailJson = JSON.parse(detailRes.text) as { members: unknown[]; messages: Array<{ seq: number }> };
    expect(detailJson.members).toHaveLength(1);
    expect(detailJson.messages[0]?.seq).toBe(1);
  });

  it('serves /agy-collab/api/runs/:taskId/diff for workspace files and rejects path traversal', async () => {
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-board-ws-'));
    try {
      fs.writeFileSync(path.join(wsDir, 'sample.ts'), 'export const v = 2;\n', 'utf8');
      await upsertRunEntry(
        {
          taskId: 'task-diff-1',
          title: 'Diff test',
          prompt: 'diff',
          cwd: wsDir,
          dshSessionId: 'sess-diff-1',
          childSessionIds: [],
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          status: 'COMPLETED',
          createdAt: '2026-12-02T01:00:00.000Z',
          updatedAt: '2026-12-02T01:00:00.000Z',
          durationMs: 100,
          stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 1, thoughts: 0, subagents: 0 },
          changedFiles: [{ path: 'sample.ts', status: 'added', additions: 1, deletions: 0 }],
          usage: emptyTokenUsage(),
        },
        tempHome,
      );

      const handler = createCollabApiHandler({ collabHome: tempHome });
      const okRes = await invokeHandler(handler, 'GET', '/agy-collab/api/runs/task-diff-1/diff?filePath=sample.ts');
      expect(okRes.status).toBe(200);
      const okJson = JSON.parse(okRes.text) as { additions: number; diff: string };
      expect(okJson.additions).toBe(1);
      expect(okJson.diff).toContain('+export const v = 2;');

      const badRes = await invokeHandler(handler, 'GET', '/agy-collab/api/runs/task-diff-1/diff?filePath=../outside.txt');
      expect(badRes.status).toBe(400);
    } finally {
      fs.rmSync(wsDir, { recursive: true, force: true });
    }
  });

  it('streams SSE change events on /agy-collab/api/events and cleans up on close', async () => {
    const handler = createCollabApiHandler({ collabHome: tempHome });

    const reqStream = new EventEmitter() as unknown as IncomingMessage;
    reqStream.method = 'GET';
    reqStream.url = '/agy-collab/api/events';
    reqStream.headers = {};

    const chunks: string[] = [];
    const headers: Record<string, string> = {};
    const resObj = new EventEmitter() as unknown as ServerResponse;
    resObj.statusCode = 200;
    resObj.setHeader = (name: string, value: string | number | readonly string[]) => {
      headers[name.toLowerCase()] = String(value);
      return resObj;
    };
    resObj.write = ((chunk: unknown) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
      return true;
    }) as ServerResponse['write'];
    resObj.end = (() => resObj) as ServerResponse['end'];

    await handler(reqStream, resObj);
    expect(headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(chunks.join('')).toContain('event: ready');

    notifyCollabChange(tempHome, 'runs');
    await new Promise((r) => setTimeout(r, 80));
    expect(chunks.join('')).toContain('event: dirty');

    reqStream.emit('close');
    const lenAfterClose = chunks.length;
    notifyCollabChange(tempHome, 'boards');
    await new Promise((r) => setTimeout(r, 80));
    expect(chunks.length).toBe(lenAfterClose);

    const rejectedHandler = createCollabApiHandler({ collabHome: tempHome, checkRejection: () => 403 });
    const rejectedRes = await invokeHandler(rejectedHandler, 'GET', '/agy-collab/api/events');
    expect(rejectedRes.status).toBe(403);
  });

  it('serves /agy-collab/api/models and persists multi-channel /agy-collab/api/defaults updates', async () => {
    const origUserDsh = process.env.AGY_DSH_USER_DSH_HOME;
    const isolatedUserDsh = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-board-dsh-'));
    try {
      process.env.AGY_DSH_USER_DSH_HOME = isolatedUserDsh;
      const webDir = path.join(isolatedUserDsh, 'profiles', 'web');
      fs.mkdirSync(webDir, { recursive: true });
      fs.writeFileSync(
        path.join(webDir, 'cordis.patch.yml'),
        [
          '- id: llm-pi-ai',
          '  config:',
          '    providers:',
          '      openrouter:',
          '        apiKeyEnv: OPENROUTER_API_KEY',
          '        displayName: OpenRouter',
          '        api: openai-completions',
          '        baseURL: https://openrouter.ai/api/v1',
          '        models:',
          '          - id: anthropic/claude-opus-4-6',
          '            name: Claude Opus 4.6',
          '            reasoningEfforts:',
          '              low: low',
          '              high: high',
          '              xhigh: xhigh',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(isolatedUserDsh, '.credentials.yaml'),
        'refs:\n  DEEPSEEK_API_KEY: "ds-b-1"\n  OPENROUTER_API_KEY: "or-b-1"\n',
        'utf8',
      );

      const handler = createCollabApiHandler({ collabHome: tempHome });

      const getRes = await invokeHandler(handler, 'GET', '/agy-collab/api/models');
      expect(getRes.status).toBe(200);
      const catalog = JSON.parse(getRes.text) as {
        defaults: { provider: string; model: string; modelKey: string; reasoningEffort?: string };
        models: Array<{ modelKey: string }>;
      };
      expect(catalog.models.map((m) => m.modelKey)).toEqual([
        'deepseek-official/deepseek-flash',
        'deepseek-official/deepseek-v4-pro',
        'openrouter/anthropic/claude-opus-4-6',
      ]);
      expect(catalog.defaults.reasoningEffort).toBe('high');

      const postRes = await invokeHandler(handler, 'POST', '/agy-collab/api/defaults', {
        provider: 'openrouter',
        model: 'anthropic/claude-opus-4-6',
        reasoningEffort: 'xhigh',
      });
      expect(postRes.status).toBe(200);
      const updated = JSON.parse(postRes.text) as {
        defaults: { provider: string; model: string; modelKey: string; reasoningEffort: string };
      };
      expect(updated.defaults).toEqual({
        provider: 'openrouter',
        model: 'anthropic/claude-opus-4-6',
        modelKey: 'openrouter/anthropic/claude-opus-4-6',
        reasoningEffort: 'xhigh',
      });

      const badRes = await invokeHandler(handler, 'POST', '/agy-collab/api/defaults', {
        model: 'unknown-model',
      });
      expect(badRes.status).toBe(400);

      const badEffortRes = await invokeHandler(handler, 'POST', '/agy-collab/api/defaults', {
        provider: 'openrouter',
        model: 'anthropic/claude-opus-4-6',
        reasoningEffort: 'max',
      });
      expect(badEffortRes.status).toBe(400);
    } finally {
      if (origUserDsh === undefined) delete process.env.AGY_DSH_USER_DSH_HOME;
      else process.env.AGY_DSH_USER_DSH_HOME = origUserDsh;
      fs.rmSync(isolatedUserDsh, { recursive: true, force: true });
    }
  });

  it('registers /agy-collab/api with auth: required and handles both 0.3.0-rc.2 PeerScope and 0.2.x requestRejection', async () => {
    const origCollabHome = process.env.AGY_DSH_COLLAB_HOME;
    process.env.AGY_DSH_COLLAB_HOME = tempHome;
    try {
      type RegisteredRoute = {
        kind: 'prefix';
        path: string;
        auth?: string;
        handler: (
          req: IncomingMessage,
          res: ServerResponse,
          peer?: { principal?: { kind?: string } },
        ) => void | Promise<void>;
      };

      const callRegistered = async (
        route: RegisteredRoute,
        peer?: { principal?: { kind?: string } },
      ): Promise<{ status: number; text: string }> => {
        const reqStream = Readable.from([]) as IncomingMessage;
        reqStream.method = 'GET';
        reqStream.url = '/agy-collab/api/runs';
        reqStream.headers = {};
        const chunks: Buffer[] = [];
        const resObj = new EventEmitter() as unknown as ServerResponse;
        resObj.statusCode = 200;
        resObj.setHeader = () => resObj;
        resObj.end = ((chunk?: unknown) => {
          if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          return resObj;
        }) as ServerResponse['end'];
        await route.handler(reqStream, resObj, peer);
        return { status: resObj.statusCode, text: Buffer.concat(chunks).toString('utf8') };
      };

      // DSH 0.3.0-rc.2 shape: connection has no requestRejection, peer principal enforces owner access
      let registeredRc2: RegisteredRoute | undefined;
      applyBoardHost({
        inject: (_services, cb) => {
          cb({
            webServer: {
              register: (route: RegisteredRoute) => {
                registeredRc2 = route;
                return () => {};
              },
            },
            connection: {},
            effect: (fn: () => () => void) => {
              fn();
            },
          });
          return () => {};
        },
      });
      expect(registeredRc2?.kind).toBe('prefix');
      expect(registeredRc2?.path).toBe('/agy-collab/api');
      expect(registeredRc2?.auth).toBe('required');

      const guestRes = await callRegistered(registeredRc2!, { principal: { kind: 'guest' } });
      expect(guestRes.status).toBe(403);
      expect(guestRes.text).toContain('owner access required');

      const ownerRes = await callRegistered(registeredRc2!, { principal: { kind: 'owner' } });
      expect(ownerRes.status).toBe(200);

      // DSH 0.2.x shape: connection.requestRejection still respected when present
      let registeredLegacy: RegisteredRoute | undefined;
      applyBoardHost({
        inject: (_services, cb) => {
          cb({
            webServer: {
              register: (route: RegisteredRoute) => {
                registeredLegacy = route;
                return () => {};
              },
            },
            connection: { requestRejection: () => 403 },
          });
          return () => {};
        },
      });
      const legacyRejected = await callRegistered(registeredLegacy!);
      expect(legacyRejected.status).toBe(403);
    } finally {
      if (origCollabHome === undefined) delete process.env.AGY_DSH_COLLAB_HOME;
      else process.env.AGY_DSH_COLLAB_HOME = origCollabHome;
    }
  });

  it('cleans titles/previews, formats compact models, deduplicates explored files, folds micro-thoughts, and parses GFM tables', () => {
    expect(
      cleanRunTitle('You are DSH worker `sonar-polish-fix` implementing the Graph fixes'),
    ).toBe('Implement Graph fixes');
    expect(
      cleanRunTitle({
        title: 'Implement the following 3 Graph fixes and Sonar Pod visual poli…',
        prompt: 'Implement the following 3 Graph fixes and Sonar Pod visual polish.\nDetails here',
      }),
    ).toBe('3 Graph fixes and Sonar Pod visual polish');
    expect(
      cleanRunTitle('Fix [app.js](D:/Work/测试项目/app.js) layout'),
    ).toBe('Fix app.js layout');

    expect(
      cleanPreviewText('403: {"message":"用户额度不足","request_id":"req_9"}'),
    ).toBe('HTTP 403 · 用户额度不足');
    expect(
      cleanPreviewText('Checking [schema.ts](N:/repo/schema.ts) and *italic* [trunc.ts](N:/re'),
    ).toBe('Checking schema.ts and italic trunc.ts');

    expect(formatCompactModel('deepseek-acme', 'deepseek-v4-1-flash', 'max')).toBe(
      'acme · v4.1-flash · max',
    );
    expect(formatCompactModel('deepseek-official', 'deepseek-flash', 'high')).toBe(
      'flash · high',
    );
    expect(formatCompactModel('', 'deepseek-v4-1-flash', 'max')).toBe('v4.1-flash · max');

    const trace = buildTraceItems([
      { id: 'perm', seq: 0, kind: 'status', title: 'Permission preset: workspace-write' },
      { id: 'a1', seq: 1, kind: 'analyzed', title: 'Analyzed app.js', filePath: 'sidecars/dsh_board/app.js' },
      { id: 't1', seq: 2, kind: 'thought', title: 'Thought for 1s', subtitle: 'Checking layout' },
      { id: 'a2', seq: 3, kind: 'analyzed', title: 'Analyzed app.js #L100', filePath: 'sidecars/dsh_board/app.js' },
      { id: 'a3', seq: 4, kind: 'analyzed', title: 'Analyzed styles.css', filePath: 'sidecars/dsh_board/styles.css' },
      { id: 't2', seq: 5, kind: 'thought', title: 'Thought for 1s', subtitle: 'Note A' },
      { id: 't3', seq: 6, kind: 'thought', title: 'Thought for 2s', subtitle: 'Note B' },
      { id: 'tlong', seq: 7, kind: 'thought', title: 'Thought for 45s', subtitle: 'Architecture plan' },
      { id: 'e1', seq: 8, kind: 'edited', title: 'Edited app.js', filePath: 'sidecars/dsh_board/app.js', additions: 10, deletions: 2 },
    ]);
    expect(trace.map((n) => n.type)).toEqual(['explore-group', 'thought-group', 'thought', 'step']);
    const explore = trace[0]!;
    if (explore.type === 'explore-group') {
      const summary = summarizeExploreGroup(explore.events);
      expect(summary.uniqueFileCount).toBe(2);
      expect(summary.preview).toBe('app.js, styles.css');
      expect(summary.tooltip).toContain('app.js (×2)');
    }
    const tGroup = trace[1]!;
    if (tGroup.type === 'thought-group') {
      expect(tGroup.count).toBe(2);
      expect(tGroup.totalDurationMs).toBe(3000);
    }
    const tLong = trace[2]!;
    if (tLong.type === 'thought') {
      expect(tLong.significant).toBe(true);
    }

    const longItems = Array.from({ length: 16 }, (_, idx) => ({
      type: 'step' as const,
      id: `s${idx}`,
      ev: { id: `s${idx}`, seq: idx, kind: 'ran', title: `Ran cmd ${idx}`, command: `cmd ${idx}` },
    }));
    const compacted = compactTraceItems(longItems);
    expect(compacted.some((n) => n.type === 'collapsed-middle')).toBe(true);

    const blocks = parseMarkdownBlocks('| Col A | Col B |\n|:---|---:|\n| `a` | **1** |');
    expect(blocks[0]?.kind).toBe('table');
    if (blocks[0]?.kind === 'table') {
      expect(blocks[0].headers).toEqual(['Col A', 'Col B']);
      expect(blocks[0].aligns).toEqual(['left', 'right']);
      expect(blocks[0].rows).toEqual([['`a`', '**1**']]);
    }

    const changed = collectChangedFiles(
      { cwd: 'N:\\repo', changedFiles: [] },
      [
        {
          id: 'ev-p1',
          seq: 1,
          kind: 'edited',
          title: 'Edited via apply_patch',
          changedFiles: [
            { path: 'N:\\repo\\src\\a.ts', status: 'modified', additions: 5, deletions: 1 },
            { path: 'src/b.css', status: 'modified', additions: 3, deletions: 2 },
          ],
        },
        {
          id: 'ev-p2',
          seq: 2,
          kind: 'edited',
          title: 'Edited src/a.ts (+2 -1)',
          filePath: 'src/a.ts',
          additions: 2,
          deletions: 1,
        },
      ],
    );
    expect(changed).toHaveLength(2);
    expect(changed[0]).toMatchObject({ baseName: 'a.ts', additions: 7, deletions: 2 });
    expect(changed[1]).toMatchObject({ baseName: 'b.css', additions: 3, deletions: 2 });
  });

  it('extracts per-file apply_patch diffs and synthesizes changedFiles for non-git legacy runs', async () => {
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-board-patch-ws-'));
    try {
      fs.writeFileSync(path.join(wsDir, 'app.js'), 'const x = 1;\nconst y = 2;\n', 'utf8');
      const patchText = [
        '*** Begin Patch',
        '*** Update File: app.js',
        '@@',
        '-const x = 1;',
        '+const x = 42;',
        '*** Update File: styles.css',
        '@@',
        '-color: red;',
        '+color: blue;',
        '*** End Patch',
      ].join('\n');

      await upsertRunEntry(
        {
          taskId: 'task-patch-legacy',
          title: 'Legacy apply_patch run',
          prompt: 'patch files',
          cwd: wsDir,
          dshSessionId: 'sess-patch-legacy',
          childSessionIds: [],
          provider: 'deepseek-acme',
          model: 'deepseek-v4-1-flash',
          status: 'COMPLETED',
          createdAt: '2026-12-03T01:00:00.000Z',
          updatedAt: '2026-12-03T01:01:00.000Z',
          durationMs: 5000,
          stats: { exploredFiles: 1, commandsRun: 0, editedFiles: 1, thoughts: 0, subagents: 0 },
          changedFiles: [],
          usage: emptyTokenUsage(),
        },
        tempHome,
      );
      await appendTimelineEvents(
        'task-patch-legacy',
        [
          {
            seq: 0,
            id: 'ev-ap-1',
            timestamp: '2026-12-03T01:00:10.000Z',
            kind: 'edited',
            toolName: 'apply_patch',
            title: 'Edited via apply_patch (+2 -2)',
            hasDetail: true,
            detail: `$ args:\n${JSON.stringify({ patch: patchText })}\n\n$ output:\nSuccess.`,
          },
        ],
        tempHome,
      );

      const handler = createCollabApiHandler({ collabHome: tempHome });
      const detailRes = await invokeHandler(handler, 'GET', '/agy-collab/api/runs/task-patch-legacy');
      expect(detailRes.status).toBe(200);
      const detailJson = JSON.parse(detailRes.text) as {
        run: { changedFiles: Array<{ path: string; additions: number; deletions: number }> };
      };
      expect(detailJson.run.changedFiles).toEqual([
        { path: 'app.js', status: 'modified', additions: 1, deletions: 1 },
        { path: 'styles.css', status: 'modified', additions: 1, deletions: 1 },
      ]);

      const diffRes = await invokeHandler(
        handler,
        'GET',
        '/agy-collab/api/runs/task-patch-legacy/diff?filePath=app.js',
      );
      expect(diffRes.status).toBe(200);
      const diffJson = JSON.parse(diffRes.text) as { additions: number; deletions: number; diff: string };
      expect(diffJson.additions).toBe(1);
      expect(diffJson.deletions).toBe(1);
      expect(diffJson.diff).toContain('-const x = 1;');
      expect(diffJson.diff).toContain('+const x = 42;');
      expect(diffJson.diff).not.toContain('styles.css');
    } finally {
      fs.rmSync(wsDir, { recursive: true, force: true });
    }
  });

  it('ships v2 UI markers, pixel whales, zero settingsScope, and zero emoji in lib/client.js', () => {
    const clientCode = fs.readFileSync(path.join(pkgRoot, 'lib', 'client.js'), 'utf8');
    expect(clientCode).toContain('agcb-kpi-bar');
    expect(clientCode).toContain('agcb-whale-tile');
    expect(clientCode).toContain('agcb-ids-toggle');
    expect(clientCode).toContain('agcb-changed-card');
    expect(clientCode).toContain('agcb-timeline');
    expect(clientCode).toContain('agcb-prompt-bar');
    expect(clientCode).toContain('dsh.conversation.contentWidth');
    expect(clientCode).toContain('agcb-width-handle');
    expect(clientCode).toContain('--dsh-width-handle-pointer-y');
    expect(clientCode).toContain('agcb-proj-sec');
    expect(clientCode).toContain('agcb-board-row');
    expect(clientCode).toContain('agcb-jump-latest');
    expect(clientCode).toContain('helpBlocker: "\\u963B\\u585E\\u9879\\uFF1A"');
    expect(clientCode).toContain('helpTried: "\\u5DF2\\u5C1D\\u8BD5\\uFF1A"');
    expect(clientCode).toContain('helpNeed: "\\u9700\\u8981\\u534F\\u52A9\\uFF1A"');
    expect(clientCode).not.toContain('<strong>Blocker:</strong>');
    expect(clientCode).not.toMatch(/\[\.\.\.boardMessages\]\.reverse\(\)/);
    expect(clientCode).toContain('crispEdges');
    expect(clientCode).not.toContain('agcb-model-pill');
    expect(clientCode).not.toContain('agcb-model-popover');
    expect(clientCode).not.toContain('/agy-collab/api/defaults');
    expect(clientCode).not.toContain('settingsScope');
    expect(clientCode).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(clientCode).not.toContain('无视雏回归');
    expect(clientCode).not.toContain('sonar-pollsh-fix');
    expect(clientCode).toContain('resolveWhaleRole');
    expect(clientCode).not.toContain('lineageRole === "swarm-worker" ? "supervisor"');
  });

  it('collapses worktree runs under worktree.repoRoot in /agy-collab/api/runs workspaces and cwd filter', async () => {
    const repoRoot = path.join(os.tmpdir(), 'agcb-alpha-repo');
    const wtDir = path.join(tempHome, 'worktrees', 'task_wt_demo');
    await upsertRunEntry(
      {
        taskId: 'task_wt_demo',
        title: 'Worktree worker run',
        prompt: 'edit in worktree',
        cwd: wtDir,
        workspaceMode: 'worktree',
        worktree: {
          repoRoot,
          worktreePath: wtDir,
          branch: 'agy-dsh/w1',
          baseCommit: 'abc1234',
          status: 'cleaned',
        },
        dshSessionId: 'sess-wt-demo',
        childSessionIds: [],
        provider: 'deepseek-acme',
        model: 'deepseek-v4-1-flash',
        status: 'COMPLETED',
        createdAt: '2026-12-03T02:00:00.000Z',
        updatedAt: '2026-12-03T02:01:00.000Z',
        durationMs: 2000,
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      tempHome,
    );

    const handler = createCollabApiHandler({ collabHome: tempHome });
    const listRes = await invokeHandler(handler, 'GET', '/agy-collab/api/runs');
    expect(listRes.status).toBe(200);
    const listJson = JSON.parse(listRes.text) as {
      workspaces: string[];
      runs: Array<{ taskId: string }>;
    };
    expect(listJson.workspaces).toEqual([repoRoot]);
    expect(listJson.workspaces.some((w) => w.includes('task_wt_demo'))).toBe(false);

    const filteredRes = await invokeHandler(
      handler,
      'GET',
      `/agy-collab/api/runs?cwd=${encodeURIComponent(repoRoot)}`,
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = JSON.parse(filteredRes.text) as { runs: Array<{ taskId: string }> };
    expect(filteredJson.runs.map((r) => r.taskId)).toEqual(['task_wt_demo']);
  });

  it('resolves native DSH content width preference and clamps to bounds', () => {
    const store = new Map<string, string>();
    const fakeStorage = { getItem: (k: string) => store.get(k) ?? null };

    expect(readDshContentWidthPreference(fakeStorage)).toBeNull();
    expect(resolveDshContentWidth(1440, null)).toBe(900);
    expect(resolveDshContentWidth(1440, null, 1140)).toBe(1140);
    expect(resolveDshContentWidth(820, null)).toBe(724);
    expect(resolveDshContentWidth(600, null)).toBe(640);

    store.set(DSH_CONTENT_WIDTH_PREF_KEY, '1180');
    expect(readDshContentWidthPreference(fakeStorage)).toBe(1180);
    expect(resolveDshContentWidth(1440, 1180)).toBe(1180);
    expect(resolveDshContentWidth(1000, 1180)).toBe(904);
    expect(resolveDshContentWidth(1440, 420)).toBe(640);
  });

  it('groups and deduplicates members by project workspace with active/recent sorting', () => {
    const groups = groupMembersByProject([
      {
        id: 'm1',
        name: 'worker-u1',
        cwd: 'E:\\Projects\\alpha-app',
        status: 'completed',
        createdAt: '2026-12-20T01:00:00.000Z',
      },
      {
        id: 'm2',
        name: 'sonar-polish-fix',
        cwd: 'D:\\Work\\测试项目\\demo-app',
        status: 'completed',
        createdAt: '2026-12-20T02:00:00.000Z',
      },
      {
        id: 'm3',
        name: 'sonar-polish-fix',
        cwd: 'D:\\Work\\测试项目\\demo-app',
        status: 'completed',
        createdAt: '2026-12-20T03:00:00.000Z',
      },
      {
        id: 'm4',
        name: 'beta-reader',
        cwd: 'E:\\Projects\\beta-sim',
        status: 'running',
        createdAt: '2026-12-19T12:00:00.000Z',
      },
    ]);

    expect(groups.map((g) => g.projectName)).toEqual([
      'beta-sim',
      'demo-app',
      'alpha-app',
    ]);
    expect(groups[0]!.activeCount).toBe(1);
    expect(groups[1]!.members).toHaveLength(1);
    expect(groups[1]!.members[0]!.id).toBe('m3');
    expect(groups[1]!.members[0]!.runCount).toBe(2);
    expect(groups[2]!.members).toHaveLength(1);
  });

  it('parses leading @mentions and formats board message displays with clamping and channel rules', () => {
    expect(splitLeadingMentions('  @alice @bob, ready to review')).toEqual({
      names: ['alice', 'bob'],
      rest: 'ready to review',
    });

    const formatted = formatBoardMessageDisplay(
      {
        body: '@alice @bob: Please inspect diff',
        mentions: ['alice', 'bob', 'alice', 'all'],
        channel: 'main',
      },
      1,
    );
    expect(formatted).toEqual({
      recipients: ['alice', 'bob'],
      displayBody: 'Please inspect diff',
      isLong: false,
      showChannel: false,
    });

    const longFormatted = formatBoardMessageDisplay(
      {
        body: 'l1\nl2\nl3\nl4\nl5\nl6',
        channel: 'review',
      },
      2,
    );
    expect(longFormatted.isLong).toBe(true);
    expect(longFormatted.showChannel).toBe(true);
  });

  it('routes whaleKindFor and whalePalette through the 10+1 hybrid hierarchy with anomaly signals', () => {
    expect(whaleKindFor('boss-qa', 'Security Supervisor', 'swarm-worker', 'supervisor')).toBe('boss');
    const bossMid = whalePalette('boss', 'boss').mid;
    const deptSamples: Array<[string, string, string]> = [
      ['dsh-supervisor', '', 'dispatch'],
      ['backend-supervisor', '', 'eng'],
      ['ui-supervisor', '', 'design'],
      ['qa-supervisor', '', 'qa'],
      ['research-supervisor', '', 'research'],
      ['ops-supervisor', '', 'ops'],
      ['sec-supervisor', '', 'security'],
      ['data-supervisor', '', 'data'],
      ['perf-supervisor', '', 'perf'],
      ['docs-supervisor', '', 'docs'],
      ['alice', 'Helper', 'general'],
    ];
    const mids = new Set<string>();
    for (const [name, role, expectedDept] of deptSamples) {
      const k = whaleKindFor(name, role, undefined, 'supervisor');
      expect(k).toBe(`supervisor-${expectedDept}`);
      const p = whalePalette(name, k, 'RUNNING');
      expect(p.isSupervisor).toBe(true);
      expect(p.supervisorDept).toBe(expectedDept);
      mids.add(p.mid);
    }
    expect(mids.size).toBe(11);
    expect(mids.has(bossMid)).toBe(false);

    // Direct worker matched by role wears dept hat; unmatched stays hatless candy whale
    expect(whaleKindFor('worker-a', '文档翻译', 'direct', 'executor')).toBe('dept-docs');
    expect(whalePalette('worker-a', 'dept-docs', 'COMPLETED').supervisorDept).toBe('docs');
    expect(whaleKindFor('cp2-plugin-pack', 'CP2 Plugin Skills & Pack Worker', 'direct', 'executor')).toBe('executor');
    expect(whalePalette('cp2-plugin-pack', 'executor', 'COMPLETED').supervisorDept).toBeUndefined();

    // Non-supervisor swarm-worker / subagent stay hatless
    expect(whaleKindFor('ui-worker', 'UI Polish', 'swarm-worker', 'executor')).toBe('subagent');
    expect(whaleKindFor('eng-sub', 'Backend API', undefined, 'subagent')).toBe('subagent');
    expect(whalePalette('ui-worker', 'subagent', 'RUNNING').supervisorDept).toBeUndefined();

    // Failure & waiting signals preserved on hatted whales
    const failed = whalePalette('docs-worker', 'dept-docs', 'FAILED');
    expect(failed.visualState).toBe('failed');
    expect(failed.supervisorDept).toBe('docs');
    expect(failed.dotState).toBe('failed');

    const waiting = whalePalette('ops-sup', 'supervisor-ops', 'WAITING_APPROVAL');
    expect(waiting.visualState).toBe('waiting');
    expect(waiting.supervisorDept).toBe('ops');
    expect(waiting.dotState).toBe('waiting');

    expect(appendDeptToRoleLabel('Sidecar UI Polish', 'design')).toBe('Sidecar UI Polish · Design');
    expect(appendDeptToRoleLabel('Security Auditor', 'security')).toBe('Security Auditor');
  });
});
