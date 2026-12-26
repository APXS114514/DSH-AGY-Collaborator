import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applyOptimisticModelPolicy,
  buildTraceItems,
  cleanPreviewText,
  cleanRunTitle,
  collectChangedFiles,
  compactTraceItems,
  computeInitialProviderOrder,
  computeLiveActivityHeadline,
  fileBadgeInfo,
  formatBoardMessageDisplay,
  formatCompactModel,
  formatCompactTokens,
  formatDuration,
  formatFilePathParts,
  formatInlineCollapsedSummary,
  formatStatusLabel,
  formatSwarmNodeSubtitle,
  isGlobReadEvent,
  isRedundantPermissionEvent,
  isTerminalTaskStatus,
  normalizeBoardChannel,
  orderModelProviders,
  parseStructuredEventDetail,
  parseUnifiedDiff,
  renderMarkdownProse,
  resolveBoardHierarchyMeta,
  resolveWorkspaceFilePath,
  selectSwarmCardRuns,
  summarizeExploreGroup,
  toFileUri,
  type RunSummary,
  type TimelineEventItem,
} from '../src/utils';
import { renderAntigravityFileIconHtml, resolveFileIconKey } from '../src/file-icons';
import {
  WHALE_HUES,
  appendDeptToRoleLabel,
  inlineWhaleSvg,
  pixelWhaleTileHtml,
  renderPixelWhaleSvg,
  resolveWhaleRole,
  whaleKindOf,
  whalePalette,
} from '../src/whales';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distHtmlPath = path.resolve(__dirname, '..', 'dist', 'index.html');

describe('@agy-dsh-collab/app-ui', () => {
  it('formats durations and converts Windows/POSIX/CJK paths to file:// URIs', () => {
    expect(formatDuration(16_400)).toBe('16s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(120_000)).toBe('2m');

    expect(toFileUri('D:\\Work\\测试项目\\foo bar.ts')).toBe(
      'file:///D:/Work/%E6%B5%8B%E8%AF%95%E9%A1%B9%E7%9B%AE/foo%20bar.ts',
    );
    expect(toFileUri('/Users/dev/app.ts')).toBe('file:///Users/dev/app.ts');
    expect(resolveWorkspaceFilePath('N:\\repo\\proj', 'src/index.ts')).toBe('N:\\repo\\proj\\src/index.ts');
  });

  it('parses unified diff lines into meta/hunk/add/del/context', () => {
    const parsed = parseUnifiedDiff(
      [
        'diff --git a/a.ts b/a.ts',
        '--- a/a.ts',
        '+++ b/a.ts',
        '@@ -1,2 +1,2 @@',
        ' const a = 1;',
        '-const b = 2;',
        '+const b = 3;',
      ].join('\n'),
    );
    expect(parsed.map((l) => l.type)).toEqual([
      'meta',
      'meta',
      'meta',
      'hunk',
      'context',
      'del',
      'add',
    ]);
  });

  it('produces a slim self-contained HTML bundle < 600 KiB with skeleton, Google Sans, crispEdges, and zero localStorage', () => {
    expect(fs.existsSync(distHtmlPath)).toBe(true);
    const stat = fs.statSync(distHtmlPath);
    expect(stat.size).toBeGreaterThan(5 * 1024);
    expect(stat.size).toBeLessThan(600 * 1024);

    const html = fs.readFileSync(distHtmlPath, 'utf8');
    expect(html).not.toMatch(/<script[^>]+src=/i);

    const extLinks = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]+href=["']([^"']+)["']/gi)].map(
      (m) => m[1],
    );
    for (const href of extLinks) {
      expect(href).toMatch(/^https:\/\/fonts\.googleapis\.com\/css2\?family=Google\+Sans\+Flex/);
    }

    expect(html).toContain('id="loading"');
    expect(html).toContain('font-variation-settings');
    expect(html).not.toContain('localStorage');
    expect(html).not.toContain('sessionStorage');
    expect(html).toContain('crispEdges');
    expect(html).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(html).toContain('dsh_app_get_session_models');
    expect(html).toContain('dsh_app_set_session_models');
    expect(html).toContain('ag-models-scope');
    expect(html).toContain('Message from Parent Agent');
    expect(html).toContain('eventId');
    expect(html).toContain('is-inline-task');
    expect(html).toContain('ag-live-activity');
    expect(html).toContain('expandedThoughtIds');
    expect(html).toContain('ag-detail-struct');
    expect(html).toContain('ag-token-card');
    expect(html).toContain('ag-token-bar');
    expect(html).toContain('ag-token-seg-cache');
    expect(html).toContain('is-inline-collapsed');
    expect(html).toContain('ag-inline-rail');
    expect(html).toContain('ag-inline-summary');
    expect(html).toContain('ag-inline-model');
    expect(html).toContain('ag-board-avatar');
    expect(html).toContain('ag-board-more-btn');
    expect(html).toContain('ag-tl-mid-btn');
    expect(html).toContain('toggle-trace-show-all');
    expect(html).toContain('toggle-thought-group');
    expect(html).toContain('open-board');
    expect(html).toContain('back-board-list');
    expect(html).toContain('ag-board-breadcrumb');
    expect(html).toContain('ag-swarm-card');
    expect(html).toContain('ag-swarm-row');
    expect(html).toContain('open-swarm-run');
    expect(html).toContain('back-swarm');
    expect(html).not.toContain('ag-model-popover');
  });

  it('detects terminal task statuses case-insensitively', () => {
    expect(isTerminalTaskStatus('COMPLETED')).toBe(true);
    expect(isTerminalTaskStatus('FAILED')).toBe(true);
    expect(isTerminalTaskStatus('CANCELLED')).toBe(true);
    expect(isTerminalTaskStatus(' completed ')).toBe(true);
    expect(isTerminalTaskStatus('RUNNING')).toBe(false);
    expect(isTerminalTaskStatus('WAITING_APPROVAL')).toBe(false);
    expect(isTerminalTaskStatus('NEEDS_ASSISTANCE')).toBe(false);
    expect(isTerminalTaskStatus(undefined)).toBe(false);
  });

  it('parses structured event details with JSON args, output, and stderr split', () => {
    const both =
      '$ args:\n{"command":"npm test","timeout":5000}\n\n$ output:\nAll tests passed\n';
    const parsed = parseStructuredEventDetail(both, {
      kind: 'ran',
      command: 'npm test',
      toolName: 'bash',
      status: 'ok',
    });
    expect(parsed.structured).toBe(true);
    expect(parsed.capsule).toBe('npm test');
    expect(parsed.args).toBe('{\n  "command": "npm test",\n  "timeout": 5000\n}');
    expect(parsed.output).toBe('All tests passed');
    expect(parsed.stderr).toBeUndefined();
    expect(parsed.raw).toBe(both);

    const onlyOutput = parseStructuredEventDetail('$ output:\nhello world\n', {
      kind: 'status',
      toolName: 'read',
    });
    expect(onlyOutput.structured).toBe(true);
    expect(onlyOutput.args).toBeUndefined();
    expect(onlyOutput.output).toBe('hello world');
    expect(onlyOutput.capsule).toBe('read');

    const onlyArgs = parseStructuredEventDetail('$ args:\n{"path":"src/app.ts"}\n');
    expect(onlyArgs.structured).toBe(true);
    expect(onlyArgs.args).toBe('{\n  "path": "src/app.ts"\n}');
    expect(onlyArgs.output).toBeUndefined();

    const nonJsonArgs = parseStructuredEventDetail('$ args:\nnot-json\n');
    expect(nonJsonArgs.structured).toBe(true);
    expect(nonJsonArgs.args).toBe('not-json');

    const withDollarStderr = parseStructuredEventDetail(
      '$ output:\nstdout line\n$ stderr:\nerr line\n',
      { kind: 'ran', command: 'node x.js' },
    );
    expect(withDollarStderr.output).toBe('stdout line');
    expect(withDollarStderr.stderr).toBe('err line');

    const withPlainStderr = parseStructuredEventDetail(
      '$ output:\nstdout line\nstderr:\nerr line\n',
    );
    expect(withPlainStderr.output).toBe('stdout line');
    expect(withPlainStderr.stderr).toBe('err line');

    const unstructured = parseStructuredEventDetail('some raw text', {
      kind: 'status',
      toolName: 'x',
    });
    expect(unstructured.structured).toBe(false);
    expect(unstructured.args).toBeUndefined();
    expect(unstructured.output).toBeUndefined();
    expect(unstructured.raw).toBe('some raw text');

    const kindFallback = parseStructuredEventDetail('plain output', {
      kind: 'ran',
      command: 'ls -la',
    });
    expect(kindFallback.structured).toBe(true);
    expect(kindFallback.capsule).toBe('ls -la');
  });

  it('computes a single-line live activity headline from the latest meaningful event', () => {
    expect(
      computeLiveActivityHeadline(undefined, [
        { kind: 'prompt', title: 'Message from Parent Agent' },
        { kind: 'ran', title: 'Ran npm test', command: 'npm test' },
        { kind: 'thought', title: 'Thought for 2s', subtitle: 'Inspecting the test output' },
        { kind: 'assistant', title: 'Final answer' },
      ]),
    ).toBe('Inspecting the test output');

    expect(
      computeLiveActivityHeadline(undefined, [{ kind: 'ran', command: 'npm run build' }]),
    ).toBe('Ran npm run build');

    expect(
      computeLiveActivityHeadline(undefined, [
        { kind: 'edited', title: 'Edited src/main.ts' },
        { kind: 'prompt', title: 'Message from Parent Agent' },
        { kind: 'assistant', title: 'Working on it' },
      ]),
    ).toBe('Edited src/main.ts');

    const longTitle = `Analyzed   src/app.ts\n${'x'.repeat(140)}`;
    const headline = computeLiveActivityHeadline(undefined, [{ kind: 'analyzed', title: longTitle }]);
    expect(headline.length).toBeLessThanOrEqual(96);
    expect(headline.endsWith('…')).toBe(true);
    expect(headline).not.toContain('\n');
    expect(headline).not.toContain('  ');

    expect(
      computeLiveActivityHeadline(
        { summary: 'Completed all edits' },
        [{ kind: 'assistant', title: 'done' }],
      ),
    ).toBe('Completed all edits');
    expect(computeLiveActivityHeadline({ summary: '   ' }, [])).toBe('Working…');
    expect(computeLiveActivityHeadline(undefined, undefined)).toBe('Working…');
  });

  it('normalizes status labels, file badges/basenames, and escapes HTML in markdown prose', () => {
    expect(formatStatusLabel('COMPLETED')).toBe('Completed');
    expect(formatStatusLabel('completed')).toBe('Completed');
    expect(formatStatusLabel('in_progress')).toBe('In Progress');

    expect(fileBadgeInfo('N:\\repo\\src\\event-mapper.ts')).toEqual({ label: 'TS', cls: 'fb-ts' });
    expect(fileBadgeInfo('package.json')).toEqual({ label: '{}', cls: 'fb-json' });
    expect(formatFilePathParts('N:\\repo\\src\\app.ts', 'N:\\repo')).toEqual({
      baseName: 'app.ts',
      relPath: 'src/app.ts',
    });

    const rendered = renderMarkdownProse('Result <script>alert(1)</script> **ok** `foo.ts`');
    expect(rendered).not.toContain('<script>');
    expect(rendered).toContain('&lt;script&gt;');
    expect(rendered).toContain('<strong>ok</strong>');
    expect(rendered).toContain('<code>foo.ts</code>');

    expect(resolveFileIconKey('N:\\repo\\src\\event-mapper.ts')).toBe('ts');
    expect(resolveFileIconKey('N:\\repo\\src\\event-mapper.test.ts')).toBe('ts-test');
    expect(resolveFileIconKey('N:\\repo\\package.json')).toBe('node');
    expect(resolveFileIconKey('N:\\repo\\README.md')).toBe('markdown');

    const tsSvg = renderAntigravityFileIconHtml('N:\\repo\\src\\event-mapper.ts');
    const mdSvg = renderAntigravityFileIconHtml('N:\\repo\\README.md');
    expect(tsSvg).toContain('<svg');
    expect(tsSvg).toContain('#2563EB');
    expect(mdSvg).toContain('#60A5FA');
    expect(tsSvg).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });

  it('formats compact model labels with provider, model, and effort', () => {
    expect(formatCompactModel('deepseek-acme', 'deepseek-v4-1-flash', 'max')).toBe(
      'acme · v4.1-flash · max',
    );
    expect(formatCompactModel('deepseek-official', 'deepseek-v4-1-flash', 'max')).toBe(
      'v4.1-flash · max',
    );
    expect(formatCompactModel('deepseek-official', 'deepseek-v4-pro', 'high')).toBe(
      'v4-pro · high',
    );
    expect(formatCompactModel('deepseek-official', '')).toBe('');
    expect(formatCompactModel('deepseek-acme', 'deepseek-v4-1-flash')).toBe(
      'acme · v4.1-flash',
    );
  });

  it('cleans run titles by stripping boilerplate prompts and raw markdown', () => {
    expect(
      cleanRunTitle('You are DSH worker `cp1-app-ui` implementing the parser fixes'),
    ).toBe('Implement parser fixes');
    expect(
      cleanRunTitle(
        'You are DSH worker `ui-polish-sidecar` upgrading the `dsh_board` Sidecar UI for v2.4.1 Visual Polish',
      ),
    ).toBe('Upgrade dsh_board Sidecar UI for v2.4.1 Visual Polish');
    expect(cleanRunTitle('You are DSH worker `cp1-app-ui` implementing **the** fixes')).not.toContain(
      'You are DSH worker',
    );
    expect(cleanRunTitle({ title: '`**Fix** heading', role: 'worker-role' })).toBe(
      'Fix heading',
    );
    expect(cleanRunTitle({ title: 'Hi', role: 'worker-role', memberName: 'worker' })).toBe(
      'worker-role',
    );
  });

  it('cleans preview text and HTTP/JSON errors into human summaries', () => {
    expect(cleanPreviewText('## **Fixed** `styles.css` for [UI](https://example.com)')).toBe(
      'Fixed styles.css for UI',
    );
    expect(cleanPreviewText('403: {"message":"用户额度不足","request id":"abc"}')).toBe(
      'HTTP 403 · 用户额度不足',
    );
    expect(cleanPreviewText('HTTP 429 {"error":{"message":"Rate limited"}}')).toBe(
      'HTTP 429 · Rate limited',
    );
    expect(cleanPreviewText('403: {"message":"用户额度不足')).toBe('HTTP 403 · 用户额度不足');
    expect(cleanPreviewText(undefined)).toBe('');
  });

  it('formats compact token counts', () => {
    expect(formatCompactTokens(13442504)).toBe('13.4M tok');
    expect(formatCompactTokens(207658)).toBe('208K tok');
    expect(formatCompactTokens(0, { omitZero: true })).toBe('');
    expect(formatCompactTokens(1500, { unit: false })).toBe('1.5K');
  });

  it('identifies redundant permission events and glob read events', () => {
    expect(
      isRedundantPermissionEvent({ kind: 'permission', title: 'Permission preset: workspace-write' }),
    ).toBe(true);
    expect(isRedundantPermissionEvent({ title: '  permission preset: read-only' })).toBe(true);
    expect(isRedundantPermissionEvent({ kind: 'permission', title: 'Permission requested' })).toBe(
      false,
    );
    expect(isRedundantPermissionEvent({ kind: 'ran', title: 'npm test' })).toBe(false);

    expect(isGlobReadEvent({ kind: 'analyzed', toolName: 'glob' })).toBe(true);
    expect(isGlobReadEvent({ kind: 'analyzed', filePath: 'src/**/*.ts' })).toBe(true);
    expect(isGlobReadEvent({ kind: 'analyzed', filePath: 'src/app.ts?' })).toBe(true);
    expect(isGlobReadEvent({ kind: 'analyzed', title: 'Glob workspace files' })).toBe(true);
    expect(
      isGlobReadEvent({ kind: 'analyzed', title: 'Analyzed app.ts', filePath: 'src/app.ts' }),
    ).toBe(false);
    expect(isGlobReadEvent({ kind: 'edited', toolName: 'glob' })).toBe(false);
  });

  it('builds trace items with explore grouping, filtering, and permission-event pruning', () => {
    const ev = (
      partial: Partial<TimelineEventItem> & { id: string; kind: TimelineEventItem['kind'] },
    ): TimelineEventItem => ({
      seq: 1,
      timestamp: '2026-01-01T00:00:00Z',
      title: '',
      hasDetail: false,
      ...partial,
    });
    const events: TimelineEventItem[] = [
      ev({ id: 'p1', kind: 'prompt', title: 'Message from Parent Agent', seq: 1 }),
      ev({ id: 'a1', kind: 'analyzed', title: 'Analyzed a.ts', filePath: 'src/a.ts', seq: 2 }),
      ev({ id: 'a2', kind: 'analyzed', title: 'Analyzed b.ts', filePath: 'src/b.ts', seq: 3 }),
      ev({ id: 't1', kind: 'thought', title: 'Thought for 1s', seq: 4 }),
      ev({
        id: 'perm',
        kind: 'permission',
        title: 'Permission preset: workspace-write',
        seq: 5,
      }),
      ev({ id: 'a3', kind: 'analyzed', title: 'Analyzed c.ts', filePath: 'src/c.ts', seq: 6 }),
      ev({ id: 'r1', kind: 'ran', title: 'Ran npm test', command: 'npm test', seq: 7 }),
      ev({
        id: 'e1',
        kind: 'edited',
        title: 'Edited a.ts',
        filePath: 'src/a.ts',
        additions: 3,
        deletions: 1,
        seq: 8,
      }),
      ev({ id: 'a4', kind: 'analyzed', title: 'Analyzed d.ts', filePath: 'src/d.ts', seq: 9 }),
      ev({ id: 'a5', kind: 'analyzed', title: 'Analyzed e.ts', filePath: 'src/e.ts', seq: 10 }),
    ];

    const all = buildTraceItems(events, 'all');
    expect(all.map((item) => item.type)).toEqual([
      'prompt',
      'explore-group',
      'step',
      'step',
      'explore-group',
    ]);
    const groups = all.filter((item) => item.type === 'explore-group');
    expect(groups).toHaveLength(2);
    if (groups[0]!.type === 'explore-group') {
      expect(groups[0]!.events.map((e) => e.id)).toEqual(['a1', 'a2', 't1', 'a3']);
      expect(groups[0]!.id).toBeTruthy();
    }
    if (groups[1]!.type === 'explore-group') {
      expect(groups[1]!.events.map((e) => e.id)).toEqual(['a4', 'a5']);
    }
    expect(all.some((item) => item.type === 'step' && item.ev.id === 'perm')).toBe(false);
    expect(all.some((item) => item.type === 'prompt' && item.ev.kind === 'prompt')).toBe(true);
    const ran = all.find((item) => item.type === 'step' && item.ev.id === 'r1');
    expect(ran && ran.type === 'step' && ran.ev.kind).toBe('ran');

    const edits = buildTraceItems(events, 'edits');
    expect(edits).toHaveLength(1);
    expect(edits[0]!.type === 'step' && edits[0]!.ev.id).toBe('e1');
    const commands = buildTraceItems(events, 'commands');
    expect(commands).toHaveLength(1);
    expect(commands[0]!.type === 'step' && commands[0]!.ev.id).toBe('r1');
  });

  it('merges run changedFiles with edited events into deduplicated changed file entries', () => {
    const ev = (
      partial: Partial<TimelineEventItem> & { id: string; kind: TimelineEventItem['kind'] },
    ): TimelineEventItem => ({
      seq: 1,
      timestamp: '2026-01-01T00:00:00Z',
      title: '',
      hasDetail: false,
      ...partial,
    });
    const files = collectChangedFiles(
      {
        cwd: 'N:\\repo',
        changedFiles: [{ path: 'src/app.ts', status: 'modified', additions: 10, deletions: 4 }],
      },
      [
        ev({ id: 'e1', kind: 'edited', filePath: 'src/app.ts', additions: 2, deletions: 1 }),
        ev({ id: 'e2', kind: 'edited', filePath: 'src/app.ts', additions: 3, deletions: 1 }),
        ev({ id: 'e3', kind: 'edited', filePath: 'N:\\repo\\src\\util.ts', additions: 4, deletions: 0 }),
        ev({ id: 'r1', kind: 'ran', command: 'npm test', title: 'Ran npm test' }),
      ],
    );
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      baseName: 'app.ts',
      relPath: 'src/app.ts',
      additions: 10,
      deletions: 4,
      eventId: 'e2',
    });
    expect(files[1]).toMatchObject({
      baseName: 'util.ts',
      relPath: 'src/util.ts',
      additions: 4,
      deletions: 0,
      eventId: 'e3',
    });

    const summed = collectChangedFiles(
      { cwd: '/repo', changedFiles: [] },
      [
        ev({ id: 'x1', kind: 'edited', filePath: '/repo/a.ts', additions: 2, deletions: 0 }),
        ev({ id: 'x2', kind: 'edited', filePath: 'a.ts', additions: 3, deletions: 1 }),
      ],
    );
    expect(summed).toHaveLength(1);
    expect(summed[0]).toMatchObject({
      baseName: 'a.ts',
      relPath: 'a.ts',
      additions: 5,
      deletions: 1,
      eventId: 'x2',
    });
  });

  it('generates deterministic procedural pixel whale sprites with role and state accessories', () => {
    expect(WHALE_HUES).toHaveLength(12);
    expect(WHALE_HUES).toEqual([152, 8, 198, 268, 36, 332, 174, 224, 98, 350, 212, 24]);

    const boss = whalePalette('dsh-lead', 'dsh');
    expect(boss.isBoss).toBe(true);
    expect(boss.visualState).toBe('boss');
    expect(boss.tileBg).toBe('#181D2E');
    expect(boss.mid).toBe('#3B82F6');

    const supervisor = whalePalette('alice', 'supervisor');
    expect(supervisor.isSupervisor).toBe(true);
    expect(supervisor.isBoss).toBe(false);
    expect(supervisor.visualState).toBe('supervisor');
    expect(supervisor.supervisorDept).toBe('general');
    expect(supervisor.mid).toBe('#4EA3A0');
    expect(supervisor.tileBg).toBe(
      'color-mix(in srgb, #4ea3a0 20%, var(--sw-card, #ffffff))',
    );

    const failed = whalePalette('bob', 'dsh', 'FAILED');
    expect(failed.visualState).toBe('failed');
    expect(failed.tileBg).toBe('color-mix(in srgb, #b88b94 20%, var(--sw-card, #ffffff))');

    const a1 = whalePalette('alice', 'dsh');
    const a2 = whalePalette('alice', 'dsh');
    expect(a1).toEqual(a2);
    expect(a1.visualState).toBe('asleep');
    expect(a1.mid).toMatch(/^#[0-9A-F]{6}$/);
    expect(a1.hi).toMatch(/^#[0-9A-F]{6}$/);
    expect(a1.sh).toMatch(/^#[0-9A-F]{6}$/);
    expect(a1.ol).toMatch(/^#[0-9A-F]{6}$/);
    expect(a1.tileBg).toContain('color-mix(in srgb,');
    const midColors = new Set(
      ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace', 'heidi'].map(
        (name) => whalePalette(name, 'dsh').mid,
      ),
    );
    expect(midColors.size).toBeGreaterThan(1);

    const bossSvg = renderPixelWhaleSvg('dsh-lead', 'dsh');
    expect(bossSvg).toContain('shape-rendering="crispEdges"');
    expect(bossSvg).toContain('#F7CE5B');
    expect(bossSvg).toContain('#E4566A');
    expect(bossSvg).not.toContain('#38BDF8');

    const supervisorSvg = renderPixelWhaleSvg('alice', 'supervisor', 'RUNNING');
    expect(supervisorSvg).toContain('#E2E8F0');
    expect(supervisorSvg).toContain('data-supervisor-dept="general"');
    expect(supervisorSvg).toContain('data-whale-state="supervisor"');

    const deptSamples: Array<[string, string, string]> = [
      ['dsh-supervisor', 'supervisor', 'dispatch'],
      ['backend-supervisor', 'supervisor', 'eng'],
      ['ui-supervisor', 'supervisor', 'design'],
      ['qa-supervisor', 'supervisor', 'qa'],
      ['research-supervisor', 'supervisor', 'research'],
      ['ops-supervisor', 'supervisor', 'ops'],
      ['sec-supervisor', 'supervisor', 'security'],
      ['data-supervisor', 'supervisor', 'data'],
      ['perf-supervisor', 'supervisor', 'perf'],
      ['docs-supervisor', 'supervisor', 'docs'],
      ['alice', 'supervisor', 'general'],
    ];
    const deptMids = new Set<string>();
    const deptSvgs = new Set<string>();
    for (const [sampleName, sampleKind, expectedDept] of deptSamples) {
      const p = whalePalette(sampleName, sampleKind, 'RUNNING');
      expect(p.isSupervisor).toBe(true);
      expect(p.isBoss).toBe(false);
      expect(p.visualState).toBe('supervisor');
      expect(p.supervisorDept).toBe(expectedDept);
      deptMids.add(p.mid);
      const svg = renderPixelWhaleSvg(sampleName, sampleKind, 'RUNNING');
      expect(svg).toContain(`data-supervisor-dept="${expectedDept}"`);
      deptSvgs.add(svg);
    }
    expect(deptMids.size).toBe(11);
    expect(deptSvgs.size).toBe(11);
    expect(deptMids.has(boss.mid)).toBe(false);

    const runningSvg = renderPixelWhaleSvg('alice', 'dsh', 'RUNNING');
    expect(runningSvg).toContain('#38BDF8');
    expect(runningSvg).not.toContain('#FACC15');

    const waitingSvg = renderPixelWhaleSvg('alice', 'dsh', 'WAITING_APPROVAL');
    expect(waitingSvg).toContain('#D97706');
    const assistSvg = renderPixelWhaleSvg('alice', 'dsh', 'NEEDS_ASSISTANCE');
    expect(assistSvg).toContain('#9333EA');

    const asleepSvg = renderPixelWhaleSvg('alice', 'dsh', 'COMPLETED');
    expect(asleepSvg).toContain('#8C90A6');
    const failedSvg = renderPixelWhaleSvg('bob', 'dsh', 'FAILED');
    expect(failedSvg).toContain('#292128');
    expect(failedSvg).not.toContain('#FFFFFF');

    expect(renderPixelWhaleSvg('alice', 'dsh', 'RUNNING')).toBe(runningSvg);
    expect(bossSvg).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(supervisorSvg).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(failedSvg).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(bossSvg).not.toMatch(/<img\b|data:image/i);

    const tile = pixelWhaleTileHtml('alice', 'supervisor', 'RUNNING', 38);
    expect(tile).toContain('ag-whale-tile');
    expect(tile).toContain('width:38px;height:38px');
    expect(tile).toContain('shape-rendering="crispEdges"');
    expect(tile).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);

    const inline = inlineWhaleSvg('alice', 'dsh', 'RUNNING');
    expect(inline).toContain('width="18" height="15"');
    expect(inline).toContain('shape-rendering="crispEdges"');
    expect(inline).toContain('ag-whale-inline');
  });

  it('applies hybrid whale hierarchy across Boss, supervisors, direct workers, subordinates, and anomaly states', () => {
    // Boss priority overrides supervisor/department tokens
    expect(whaleKindOf('boss-qa', 'Security Supervisor', 'supervisor')).toBe('boss');
    expect(whaleKindOf('coordinator', 'QA Lead', 'subagent', 'swarm-worker')).toBe('boss');

    // All 10 concrete departments resolved from role when supervisor name is generic
    const roleCases: Array<[string, string]> = [
      ['Backend Engineer', 'eng'],
      ['Dispatcher', 'dispatch'],
      ['数据仿真分析', 'data'],
      ['验收测试', 'qa'],
      ['Release Captain / CI/CD', 'ops'],
      ['性能优化重构', 'perf'],
      ['架构调研', 'research'],
      ['UI/UX Visual Polish', 'design'],
      ['Security Auditor', 'security'],
      ['文档翻译本地化', 'docs'],
    ];
    for (const [role, dept] of roleCases) {
      expect(whaleKindOf('w-sup', role, 'supervisor')).toBe(`supervisor-${dept}`);
      const directKind = whaleKindOf('worker-1', role, 'executor');
      expect(directKind).toBe(`dept-${dept}`);
      const directPal = whalePalette('worker-1', directKind, 'COMPLETED');
      expect(directPal.isBoss).toBe(false);
      expect(directPal.isSupervisor).toBe(false);
      expect(directPal.supervisorDept).toBe(dept);
      const directSvg = renderPixelWhaleSvg('worker-1', directKind, 'COMPLETED');
      expect(directSvg).toContain(`data-supervisor-dept="${dept}"`);
    }

    // Generic supervisor falls back to 'general' star circlet; unmatched direct worker stays hatless candy whale
    expect(whaleKindOf('alice', 'General Helper', 'supervisor')).toBe('supervisor-general');
    const unmatchedKind = whaleKindOf('alice', 'Helper', 'executor');
    expect(unmatchedKind).toBe('executor');
    expect(whalePalette('alice', unmatchedKind, 'COMPLETED').supervisorDept).toBeUndefined();
    expect(whalePalette('alice', unmatchedKind, 'COMPLETED').visualState).toBe('asleep');

    // Subordinate workers stay hatless even when role/name contains dept keywords
    expect(whaleKindOf('ui-worker', 'UI Engineer', 'subagent', 'swarm-worker')).toBe('subagent');
    expect(whaleKindOf('eng-worker', 'Backend Engineer', 'executor', 'swarm-worker')).toBe('subagent');
    expect(whalePalette('ui-worker', 'subagent', 'RUNNING').supervisorDept).toBeUndefined();
    expect(whalePalette('ui-worker', 'subagent', 'RUNNING').visualState).toBe('running');

    // A supervisor inside swarm-worker lineage still keeps its supervisor hat
    expect(whaleKindOf('qa-supervisor', '', 'executor', 'swarm-worker')).toBe('supervisor-qa');
    expect(resolveWhaleRole({ name: 'dsh-supervisor', role: 'UI Supervisor', kind: 'executor' }).whaleKind).toBe(
      'supervisor-design',
    );

    // Anomaly states preserved on hatted whales (hat stays, failure turns dusty-rose with X-eyes, waiting/help show compact !)
    const failedDeptPal = whalePalette('qa-worker', 'dept-qa', 'FAILED');
    expect(failedDeptPal.visualState).toBe('failed');
    expect(failedDeptPal.supervisorDept).toBe('qa');
    expect(failedDeptPal.dotState).toBe('failed');
    const failedDeptSvg = renderPixelWhaleSvg('qa-worker', 'dept-qa', 'FAILED');
    expect(failedDeptSvg).toContain('data-supervisor-dept="qa"');
    expect(failedDeptSvg).toContain('#292128');

    const waitDeptPal = whalePalette('eng-sup', 'supervisor-eng', 'WAITING_APPROVAL');
    expect(waitDeptPal.visualState).toBe('waiting');
    expect(waitDeptPal.dotState).toBe('waiting');
    expect(waitDeptPal.supervisorDept).toBe('eng');
    const waitDeptSvg = renderPixelWhaleSvg('eng-sup', 'supervisor-eng', 'WAITING_APPROVAL');
    expect(waitDeptSvg).toContain('data-supervisor-dept="eng"');
    expect(waitDeptSvg).toContain('#D97706');

    const helpDeptSvg = renderPixelWhaleSvg('eng-sup', 'supervisor-eng', 'NEEDS_ASSISTANCE');
    expect(helpDeptSvg).toContain('data-supervisor-dept="eng"');
    expect(helpDeptSvg).toContain('#9333EA');

    // Subtle dept label helper deduplicates matching labels
    expect(appendDeptToRoleLabel('Backend Patch Parser', 'eng')).toBe('Backend Patch Parser · Eng');
    expect(appendDeptToRoleLabel('QA Verifier', 'qa')).toBe('QA Verifier');
  });

  it('strips dispatch boilerplate and recovers truncated titles from prompts', () => {
    expect(cleanRunTitle('Implement the following: polish the Run Detail UI')).toBe(
      'Polish the Run Detail UI',
    );
    expect(
      cleanRunTitle({
        title: 'Implement the following: visual poli…',
        prompt: 'Implement the following: visual polish Run Detail UI.\nSecond line',
      }),
    ).toBe('Visual polish Run Detail UI');
    expect(cleanRunTitle('Please fix the parser edge case')).toBe('The parser edge case');
    expect(cleanRunTitle('请修复：Run Detail UI 间距')).toBe('Run Detail UI 间距');
  });

  it('collects changed files from ev.changedFiles and title fallback', () => {
    const ev = (
      partial: Partial<TimelineEventItem> & { id: string; kind: TimelineEventItem['kind'] },
    ): TimelineEventItem => ({
      seq: 1,
      timestamp: '2026-01-01T00:00:00Z',
      title: '',
      hasDetail: false,
      ...partial,
    });
    const files = collectChangedFiles(
      { cwd: '/repo', changedFiles: [] },
      [
        ev({
          id: 'm1',
          kind: 'edited',
          title: 'Edited via subagent',
          changedFiles: [
            { path: '/repo/src/a.ts', status: 'modified', additions: 2, deletions: 1 },
            { path: '/repo/src/b.ts', status: 'modified', additions: 4, deletions: 0 },
          ],
        }),
        ev({ id: 'm2', kind: 'edited', filePath: 'src/a.ts', additions: 3, deletions: 2 }),
        ev({ id: 'm3', kind: 'edited', title: 'Edited src/c.ts (+1 -1)' }),
      ],
    );
    expect(files).toHaveLength(3);
    expect(files[0]).toMatchObject({
      baseName: 'a.ts',
      relPath: 'src/a.ts',
      additions: 5,
      deletions: 3,
      eventId: 'm2',
    });
    expect(files[1]).toMatchObject({
      baseName: 'b.ts',
      relPath: 'src/b.ts',
      additions: 4,
      deletions: 0,
      eventId: 'm1',
    });
    expect(files[2]).toMatchObject({
      baseName: 'c.ts',
      relPath: 'src/c.ts',
      additions: 0,
      deletions: 0,
      eventId: 'm3',
    });
  });

  it('bridges short non-error micro-thoughts across analyzed reads', () => {
    const ev = (
      partial: Partial<TimelineEventItem> & { id: string; kind: TimelineEventItem['kind'] },
    ): TimelineEventItem => ({
      seq: 1,
      timestamp: '2026-01-01T00:00:00Z',
      title: '',
      hasDetail: false,
      ...partial,
    });
    const items = buildTraceItems(
      [
        ev({ id: 'a1', kind: 'analyzed', title: 'Analyzed a.ts', filePath: 'src/a.ts', seq: 1 }),
        ev({ id: 't1', kind: 'thought', title: 'Thought for 1s', subtitle: 'Quick check', seq: 2 }),
        ev({ id: 'a2', kind: 'analyzed', title: 'Analyzed b.ts', filePath: 'src/b.ts', seq: 3 }),
        ev({ id: 'tlong', kind: 'thought', title: 'Thought for 45s', subtitle: 'Design', seq: 4 }),
        ev({ id: 'a3', kind: 'analyzed', title: 'Analyzed c.ts', filePath: 'src/c.ts', seq: 5 }),
        ev({ id: 'a4', kind: 'analyzed', title: 'Analyzed d.ts', filePath: 'src/d.ts', seq: 6 }),
      ],
      'all',
    );
    expect(items.map((item) => item.type)).toEqual(['explore-group', 'thought', 'explore-group']);
    const first = items[0]!;
    expect(first.type).toBe('explore-group');
    if (first.type === 'explore-group') {
      expect(first.events.map((e) => e.id)).toEqual(['a1', 't1', 'a2']);
    }
    const second = items[2]!;
    expect(second.type).toBe('explore-group');
    if (second.type === 'explore-group') {
      expect(second.events.map((e) => e.id)).toEqual(['a3', 'a4']);
    }

    const withError = buildTraceItems(
      [
        ev({ id: 'x1', kind: 'analyzed', title: 'Analyzed x.ts', filePath: 'src/x.ts', seq: 1 }),
        ev({ id: 'te', kind: 'thought', title: 'Thought for 1s', subtitle: 'Error: failed', seq: 2 }),
        ev({ id: 'x2', kind: 'analyzed', title: 'Analyzed y.ts', filePath: 'src/y.ts', seq: 3 }),
      ],
      'all',
    );
    expect(withError.map((item) => item.type)).toEqual(['step', 'thought', 'step']);
  });

  it('deduplicates explored file counts, groups micro-thoughts, compacts long traces, and parses board @mentions', () => {
    const ev = (
      partial: Partial<TimelineEventItem> & { id: string; kind: TimelineEventItem['kind'] },
    ): TimelineEventItem => ({
      seq: 1,
      timestamp: '2026-01-01T00:00:00Z',
      title: '',
      hasDetail: false,
      ...partial,
    });

    const fiveReads = Array.from({ length: 5 }, (_, i) =>
      ev({ id: `r${i}`, kind: 'analyzed', title: 'Analyzed app.js', filePath: 'N:\\repo\\src\\app.js', seq: i }),
    );
    const dedup = summarizeExploreGroup(fiveReads, 'N:\\repo');
    expect(dedup.uniqueFileCount).toBe(1);
    expect(dedup.readCount).toBe(5);
    expect(dedup.preview).toBe('app.js (×5)');

    const groupedThoughts = buildTraceItems([
      ev({ id: 'm1', kind: 'thought', title: 'Thought for 1s', subtitle: 'Step A', seq: 1 }),
      ev({ id: 'm2', kind: 'thought', title: 'Thought for 2s', subtitle: 'Step B', seq: 2 }),
      ev({ id: 'm3', kind: 'thought', title: 'Thought for 10s', subtitle: 'Deep thought', seq: 3 }),
    ]);
    expect(groupedThoughts.map((n) => n.type)).toEqual(['thought-group', 'thought']);
    if (groupedThoughts[0]?.type === 'thought-group') {
      expect(groupedThoughts[0].count).toBe(2);
      expect(groupedThoughts[0].totalDurationMs).toBe(3000);
    }

    const editItems = buildTraceItems([
      ev({ id: 'ed1', kind: 'edited', filePath: 'src/a.ts', additions: 3, deletions: 1 }),
      ev({ id: 'mt', kind: 'thought', title: 'Thought for 1s', subtitle: 'Tweak' }),
      ev({ id: 'ed2', kind: 'edited', filePath: 'src/a.ts', additions: 4, deletions: 2 }),
      ...Array.from({ length: 14 }, (_, i) =>
        ev({ id: `cmd${i}`, kind: 'ran', title: `Ran c${i}`, command: `c${i}` }),
      ),
    ]);
    const compacted = compactTraceItems(editItems);
    expect(compacted[0]?.type).toBe('edit-group');
    if (compacted[0]?.type === 'edit-group') {
      expect(compacted[0].editCount).toBe(2);
      expect(compacted[0].additions).toBe(7);
      expect(compacted[0].deletions).toBe(3);
    }
    expect(compacted.some((n) => n.type === 'collapsed-middle')).toBe(true);

    expect(
      formatBoardMessageDisplay({ body: '@bob Please verify', mentions: ['bob'], channel: 'main' }, 1),
    ).toEqual({
      recipients: ['bob'],
      displayBody: 'Please verify',
      isLong: false,
      showChannel: false,
    });
  });

  it('formats inline collapsed summaries for active apply_patch, completed diffs, and failures', () => {
    const ev = (
      partial: Partial<TimelineEventItem> & { id: string; kind: TimelineEventItem['kind'] },
    ): TimelineEventItem => ({
      seq: 1,
      timestamp: '2026-01-01T00:00:00Z',
      title: '',
      hasDetail: false,
      ...partial,
    });

    const singlePatchEvent = ev({
      id: 'p1',
      kind: 'edited',
      title: 'Edited via apply_patch (+62 -1)',
      filePath: 'packages/agy-dsh-mcp/src/event-mapper.ts',
    });
    expect(
      computeLiveActivityHeadline({ status: 'RUNNING' }, [singlePatchEvent]),
    ).toBe('Edited packages/agy-dsh-mcp/src/event-mapper.ts');
    expect(
      formatInlineCollapsedSummary(
        { status: 'RUNNING', cwd: 'N:\\repo' },
        [singlePatchEvent],
        [],
      ),
    ).toEqual({
      actionText: 'Editing event-mapper.ts',
      isLive: true,
      tooltip: 'Editing event-mapper.ts',
    });

    const multiPatchEvent = ev({
      id: 'p2',
      kind: 'edited',
      title: 'Edited via apply_patch (+10 -2)',
      changedFiles: [
        { path: 'src/a.ts', status: 'modified', additions: 6, deletions: 1 },
        { path: 'src/b.ts', status: 'modified', additions: 4, deletions: 1 },
      ],
    });
    expect(
      formatInlineCollapsedSummary(
        { status: 'RUNNING', cwd: 'N:\\repo' },
        [multiPatchEvent],
        [],
      ),
    ).toEqual({
      actionText: 'Editing a.ts +1',
      isLive: true,
      tooltip: 'Editing a.ts +1',
    });

    const completedWithFiles = formatInlineCollapsedSummary(
      { status: 'COMPLETED', cwd: 'N:\\repo' },
      [],
      [
        {
          filePath: 'packages/agy-dsh-mcp/src/event-mapper.ts',
          relPath: 'packages/agy-dsh-mcp/src/event-mapper.ts',
          baseName: 'event-mapper.ts',
          additions: 60,
          deletions: 1,
        },
        {
          filePath: 'packages/agy-dsh-mcp/test/event-mapper.test.ts',
          relPath: 'packages/agy-dsh-mcp/test/event-mapper.test.ts',
          baseName: 'event-mapper.test.ts',
          additions: 2,
          deletions: 0,
        },
      ],
    );
    expect(completedWithFiles).toEqual({
      actionText: 'Changed 2 files',
      stats: { additions: 62, deletions: 1 },
      isLive: false,
      tooltip: 'packages/agy-dsh-mcp/src/event-mapper.ts, packages/agy-dsh-mcp/test/event-mapper.test.ts',
    });

    const completedSummaryOnly = formatInlineCollapsedSummary(
      { status: 'COMPLETED', summary: '## Done\nAll **patch** tests passed.' },
      [],
      [],
    );
    expect(completedSummaryOnly.isLive).toBe(false);
    expect(completedSummaryOnly.stats).toBeUndefined();
    expect(completedSummaryOnly.actionText).toBe('Done All patch tests passed.');

    const failedJson = formatInlineCollapsedSummary(
      {
        status: 'FAILED',
        error: '403: {"message":"用户额度不足","request_id":"req_123"}',
      },
      [],
      [],
    );
    expect(failedJson.isLive).toBe(false);
    expect(failedJson.actionText).toBe('HTTP 403 · 用户额度不足');
    expect(failedJson.actionText).not.toContain('request_id');
  });

  it('normalizes board channels and resolves global Board hierarchy metadata with fallbacks', () => {
    expect(normalizeBoardChannel('#main')).toBe('main');
    expect(normalizeBoardChannel('##dev')).toBe('dev');
    expect(normalizeBoardChannel('')).toBe('main');
    expect(formatBoardMessageDisplay({ channel: '#main', body: 'hi' }, 1).showChannel).toBe(false);

    const direct = resolveBoardHierarchyMeta(
      {
        boardId: 'pve-audit',
        messageCount: 3,
        lastSeq: 3,
        channels: ['main'],
        activeHelpCount: 0,
        members: [{ name: 'w1', kind: 'dsh', status: 'active' }],
        cwd: 'D:\\Work\\测试项目\\demo-app',
        agyConversationId: 'conv-1',
        agyConversationTitle: 'Audit Session',
        agyProjectId: 'proj-1',
        agyProjectName: 'Demo Project',
      },
      [],
      [],
      [],
    );
    expect(direct).toEqual({
      projectId: 'proj-1',
      projectName: 'Demo Project',
      convId: 'conv-1',
      title: 'Audit Session',
      cwd: 'D:\\Work\\测试项目\\demo-app',
      active: true,
    });

    const fromRun = resolveBoardHierarchyMeta(
      {
        boardId: 'fallback-board',
        messageCount: 1,
        lastSeq: 1,
        channels: ['main'],
        activeHelpCount: 1,
        members: [],
      },
      [
        {
          taskId: 't1',
          title: 'Run',
          cwd: 'E:\\Projects\\alpha-app',
          boardId: 'fallback-board',
          agyConversationId: 'conv-2',
          status: 'COMPLETED',
          durationMs: 1000,
        },
      ],
      [{ conversationId: 'conv-2', title: 'Alpha Session', updatedAt: '', activeCount: 0, runCount: 1, memberCount: 1, runIds: ['t1'] }],
      [],
    );
    expect(fromRun.projectId).toBe('ws:e:/projects/alpha-app');
    expect(fromRun.projectName).toBe('alpha-app');
    expect(fromRun.convId).toBe('conv-2');
    expect(fromRun.title).toBe('Alpha Session');
    expect(fromRun.active).toBe(true);

    const orphan = resolveBoardHierarchyMeta(
      {
        boardId: 'orphan',
        messageCount: 0,
        lastSeq: 0,
        channels: ['main'],
        activeHelpCount: 0,
        members: [],
      },
      [],
      [],
      [],
    );
    expect(orphan).toMatchObject({
      projectId: 'unassigned',
      projectName: 'Other / Unassigned',
      convId: 'unassigned',
      title: 'Other / Standalone Boards',
      active: false,
    });
  });

  it('pins Models provider order so toggling checkboxes never reorders cards mid-session', () => {
    const providers = [
      { provider: 'prov-a', models: [{ id: 'a1' }] },
      { provider: 'prov-b', models: [{ id: 'b1' }] },
      { provider: 'prov-c', models: [{ id: 'c1' }] },
    ];
    const pinned = computeInitialProviderOrder(providers, new Set(['prov-c/c1']));
    expect(pinned).toEqual(['prov-c', 'prov-a', 'prov-b']);

    // Even after checking prov-a/a1 or unchecking prov-c/c1, pinned order holds
    expect(orderModelProviders(providers, pinned).map((p) => p.provider)).toEqual([
      'prov-c',
      'prov-a',
      'prov-b',
    ]);
    // Unknown newly discovered providers append in catalog order
    const extended = [...providers, { provider: 'prov-d', models: [{ id: 'd1' }] }];
    expect(orderModelProviders(extended, pinned).map((p) => p.provider)).toEqual([
      'prov-c',
      'prov-a',
      'prov-b',
      'prov-d',
    ]);
  });

  it('applies optimistic model policy updates without mutating the previous snapshot', () => {
    const prev = {
      scope: 'session' as const,
      conversationId: 'c1',
      rootConversationId: 'c1',
      policySource: 'session' as const,
      locked: false,
      activeCount: 0,
      activeTaskIds: [],
      lockReason: null,
      policy: {
        version: 1,
        updatedAt: '2026-12-22T00:00:00Z',
        defaultModelKey: 'p-a/m1',
        models: [{ modelKey: 'p-a/m1', provider: 'p-a', model: 'm1', reasoningEffort: 'high' }],
      },
      defaults: { provider: 'p-a', model: 'm1', modelKey: 'p-a/m1', reasoningEffort: 'high' },
      providers: [],
      models: [],
    };
    const next = applyOptimisticModelPolicy(
      prev,
      [
        { modelKey: 'p-a/m1', provider: 'p-a', model: 'm1', reasoningEffort: 'high' },
        { modelKey: 'p-b/m2', provider: 'p-b', model: 'm2', reasoningEffort: 'max' },
      ],
      'p-b/m2',
    );
    expect(prev.policy.models).toHaveLength(1);
    expect(prev.defaults.modelKey).toBe('p-a/m1');
    expect(next.policy.models).toHaveLength(2);
    expect(next.policy.defaultModelKey).toBe('p-b/m2');
    expect(next.defaults).toEqual({
      provider: 'p-b',
      model: 'm2',
      modelKey: 'p-b/m2',
      reasoningEffort: 'max',
    });
  });

  it('scopes, deduplicates, and prioritizes swarm card runs', () => {
    const mk = (partial: Partial<RunSummary> & { taskId: string; status: RunSummary['status'] }): RunSummary => ({
      title: partial.taskId,
      cwd: 'D:\\Work\\demo-app',
      durationMs: 1000,
      ...partial,
    });
    const plan = {
      title: 'Checkout Swarm',
      boardId: 'checkout-swarm',
      updatedAt: '2026-12-26T10:00:00.000Z',
    };
    const runs: RunSummary[] = [
      // Old unrelated completed run before plan window -> excluded
      mk({
        taskId: 't-old',
        memberName: 'old-worker',
        status: 'COMPLETED',
        createdAt: '2026-12-26T08:00:00.000Z',
      }),
      // Earlier failed retry for eng-api, superseded by active running run
      mk({
        taskId: 't-eng-1',
        memberName: 'eng-api',
        status: 'FAILED',
        boardId: 'checkout-swarm',
        createdAt: '2026-12-26T10:00:10.000Z',
      }),
      mk({
        taskId: 't-qa',
        memberName: 'qa-tests',
        status: 'COMPLETED',
        createdAt: '2026-12-26T10:01:00.000Z',
      }),
      mk({
        taskId: 't-eng-2',
        memberName: 'eng-api',
        status: 'RUNNING',
        boardId: 'checkout-swarm',
        createdAt: '2026-12-26T10:02:00.000Z',
      }),
      mk({
        taskId: 't-design',
        memberName: 'design-ui',
        status: 'WAITING_APPROVAL',
        createdAt: '2026-12-26T10:00:30.000Z',
      }),
      mk({
        taskId: 't-failed',
        memberName: 'sec-audit',
        status: 'FAILED',
        createdAt: '2026-12-26T09:59:00.000Z',
      }),
      // Active run even with old timestamp -> retained
      mk({
        taskId: 't-help',
        memberName: 'docs-guide',
        status: 'NEEDS_ASSISTANCE',
        createdAt: '2026-12-26T07:00:00.000Z',
      }),
    ];

    const picked = selectSwarmCardRuns(runs, plan);
    expect(picked.map((r) => r.taskId)).toEqual([
      't-help',
      't-design',
      't-eng-2',
      't-failed',
      't-qa',
    ]);
  });

  it('formats swarm node subtitles and CTA kinds accurately', () => {
    const mk = (partial: Partial<RunSummary> & { taskId: string; status: RunSummary['status'] }): RunSummary => ({
      title: 'Fix UI bug',
      cwd: 'D:\\Work\\demo-app',
      durationMs: 1000,
      ...partial,
    });
    expect(
      formatSwarmNodeSubtitle(
        mk({
          taskId: 't1',
          status: 'WAITING_APPROVAL',
          pendingApproval: { requestId: 'r1', toolName: 'bash' },
          usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, reasoningTokens: 0, totalTokens: 2_100_000 },
        }),
      ),
    ).toEqual({
      primary: 'Waiting approval · bash',
      tokensText: '2.1M tok',
      ctaKind: 'approval',
    });

    expect(
      formatSwarmNodeSubtitle(
        mk({
          taskId: 't2',
          status: 'WAITING_QUESTION',
        }),
      ),
    ).toEqual({
      primary: 'Waiting for answer',
      tokensText: '',
      ctaKind: 'question',
    });

    expect(
      formatSwarmNodeSubtitle(
        mk({
          taskId: 't3',
          status: 'NEEDS_ASSISTANCE',
          pendingAssistance: { blocker: 'Blocked on **ACL** check', tried: 'x', need: 'y' },
        }),
      ),
    ).toEqual({
      primary: 'Blocked on ACL check',
      tokensText: '',
      ctaKind: 'help',
    });

    expect(
      formatSwarmNodeSubtitle(
        mk({
          taskId: 't4',
          status: 'COMPLETED',
          changedFiles: [
            { path: 'D:\\Work\\demo-app\\src\\CheckoutModal.tsx', status: 'modified', additions: 10, deletions: 2 },
            { path: 'D:\\Work\\demo-app\\src\\styles.css', status: 'modified', additions: 4, deletions: 1 },
          ],
          usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, reasoningTokens: 0, totalTokens: 3_400_000 },
        }),
      ),
    ).toEqual({
      primary: 'CheckoutModal.tsx +1 files',
      tokensText: '3.4M tok',
      ctaKind: 'done',
    });

    expect(
      formatSwarmNodeSubtitle(
        mk({
          taskId: 't5',
          status: 'RUNNING',
          summary: '## Running `vitest` suite now',
        }),
      ),
    ).toEqual({
      primary: 'Running vitest suite now',
      tokensText: '',
      ctaKind: 'running',
    });
  });
});
