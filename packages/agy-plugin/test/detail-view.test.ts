import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  appendDeptToRoleLabel as sharedAppendDeptToRoleLabel,
  buildTraceItems as sharedBuildTraceItems,
  cleanRunTitle as sharedCleanRunTitle,
  compactTraceItems as sharedCompactTraceItems,
  matchSpecificWhaleDept as sharedMatchSpecificWhaleDept,
  resolveSupervisorDept as sharedResolveSupervisorDept,
  resolveWhaleRole as sharedResolveWhaleRole,
  splitLeadingMentions as sharedSplitLeadingMentions,
  summarizeExploreGroup as sharedSummarizeExploreGroup,
} from '../../shared/dist/ui-logic.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appJsPath = path.resolve(__dirname, '..', 'sidecars', 'dsh_board', 'app.js');

// The pure logic module is loaded inside a browser-less vm context so the
// browser IIFE is never executed.
type Loose = Record<string, any>;

interface DetailLogic {
  formatFilePathParts: (filePath: string, cwd?: string) => { baseName: string; relPath: string };
  isGlobReadEvent: (ev: Loose) => boolean;
  isPseudoPermissionEvent: (ev: Loose) => boolean;
  classifyMdLink: (rawUrl: string) => Loose | null;
  cleanPreviewText: (raw: unknown) => string;
  cleanRunTitle: (runOrRaw: unknown) => string;
  extractEditedFallbackPath: (ev: Loose) => string;
  collectChangedFiles: (run: Loose, events: Loose[]) => Loose[];
  summarizeExploreGroup: (events: Loose[], cwd?: string) => {
    uniqueFileCount: number;
    readCount: number;
    thoughtCount: number;
    uniqueFiles: Loose[];
    preview: string;
    tooltip: string;
  };
  thoughtDurationMs: (ev: Loose) => number;
  isMicroThought: (ev: Loose, opts?: Loose) => boolean;
  buildTraceItems: (events: Loose[], filter?: string, opts?: Loose) => Loose[];
  compactTraceItems: (items: Loose[]) => Loose[];
}

function loadDetailLogic(): DetailLogic {
  const code = fs.readFileSync(appJsPath, 'utf8');
  const sandbox: Record<string, unknown> = { console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'app.js' });
  const logic = sandbox.__DSH_DETAIL_LOGIC__;
  if (!logic) throw new Error('__DSH_DETAIL_LOGIC__ was not registered by app.js');
  return logic as DetailLogic;
}

interface WhaleLogic {
  matchSpecificWhaleDept: (probe: string) => string | undefined;
  resolveSupervisorDept: (name: string, kindOrRole?: string) => string;
  resolveWhaleRole: (input: Loose) => Loose;
  appendDeptToRoleLabel: (roleText: string | undefined, dept?: string) => string;
  resolveSonarWhaleKind: (pod: Loose, run: Loose) => string;
  resolveBoardAuthorRole: (
    author: string,
    authorKind: string | undefined,
    boardMembers: Loose[],
    aggMembers: Loose[],
    runs: Loose[],
  ) => Loose;
}

function loadWhaleLogic(): WhaleLogic {
  const code = fs.readFileSync(appJsPath, 'utf8');
  const sandbox: Record<string, unknown> = { console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'app.js' });
  const whaleLogic = sandbox.__DSH_WHALE_LOGIC__;
  if (!whaleLogic) throw new Error('__DSH_WHALE_LOGIC__ was not registered by app.js');
  return whaleLogic as WhaleLogic;
}

const logic = loadDetailLogic();
const whaleLogic = loadWhaleLogic();

function ev(partial: Loose): Loose {
  return {
    seq: 1,
    timestamp: '2026-01-01T00:00:00Z',
    title: '',
    hasDetail: false,
    ...partial,
  };
}

describe('DshDetailLogic.collectChangedFiles', () => {
  it('handles single-file edits, multi-file changedFiles, title fallback, and sums repeated edits', () => {
    const single = logic.collectChangedFiles(
      { cwd: 'N:\\repo', changedFiles: [] },
      [ev({ id: 'e1', kind: 'edited', filePath: 'N:\\repo\\src\\app.js', additions: 2, deletions: 1 })],
    );
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({
      filePath: 'N:\\repo\\src\\app.js',
      baseName: 'app.js',
      relPath: 'src/app.js',
      additions: 2,
      deletions: 1,
      editCount: 1,
      eventId: 'e1',
    });

    const multi = logic.collectChangedFiles(
      { cwd: '/repo', changedFiles: [] },
      [
        ev({
          id: 'e2',
          kind: 'edited',
          title: 'Edited via subagent',
          changedFiles: [
            { path: '/repo/src/a.ts', additions: 3, deletions: 1 },
            { path: '/repo/src/b.ts', additions: 5, deletions: 2 },
          ],
        }),
      ],
    );
    expect(multi).toHaveLength(2);
    expect(multi[0]).toMatchObject({
      baseName: 'a.ts',
      relPath: 'src/a.ts',
      additions: 3,
      deletions: 1,
      editCount: 1,
      eventId: 'e2',
    });
    expect(multi[1]).toMatchObject({
      baseName: 'b.ts',
      relPath: 'src/b.ts',
      additions: 5,
      deletions: 2,
      editCount: 1,
      eventId: 'e2',
    });

    const fallback = logic.collectChangedFiles(
      { cwd: '/repo', changedFiles: [] },
      [ev({ id: 'e3', kind: 'edited', title: 'Edited src/c.ts (+4 -2)' })],
    );
    expect(fallback).toHaveLength(1);
    expect(fallback[0]).toMatchObject({
      baseName: 'c.ts',
      relPath: 'src/c.ts',
      additions: 0,
      deletions: 0,
      editCount: 1,
      eventId: 'e3',
    });

    const viaIgnored = logic.collectChangedFiles(
      { cwd: '/repo', changedFiles: [] },
      [ev({ id: 'e4', kind: 'edited', title: 'Edited via subagent' })],
    );
    expect(viaIgnored).toHaveLength(0);

    const summed = logic.collectChangedFiles(
      { cwd: '/repo', changedFiles: [] },
      [
        ev({ id: 'x1', kind: 'edited', filePath: '/repo/src/a.ts', additions: 2, deletions: 1 }),
        ev({ id: 'x2', kind: 'edited', title: 'Edited src/a.ts (+3 -2)', additions: 3, deletions: 2 }),
      ],
    );
    expect(summed).toHaveLength(1);
    expect(summed[0]).toMatchObject({
      relPath: 'src/a.ts',
      additions: 5,
      deletions: 3,
      editCount: 2,
      eventId: 'x2',
    });

    const seeded = logic.collectChangedFiles(
      {
        cwd: '/repo',
        changedFiles: [{ path: '/repo/src/a.ts', status: 'modified', additions: 10, deletions: 4 }],
      },
      [
        ev({ id: 's1', kind: 'edited', filePath: 'src/a.ts', additions: 2, deletions: 1 }),
        ev({ id: 's2', kind: 'edited', filePath: 'src/a.ts', additions: 3, deletions: 1 }),
      ],
    );
    expect(seeded[0]).toMatchObject({
      additions: 10,
      deletions: 4,
      editCount: 2,
      eventId: 's2',
    });
  });
});

describe('DshDetailLogic.summarizeExploreGroup', () => {
  it('deduplicates repeated reads and tracks counts in preview and tooltip', () => {
    const summary = logic.summarizeExploreGroup(
      [
        ev({ id: 'a1', kind: 'analyzed', filePath: 'N:\\repo\\src\\app.js' }),
        ev({ id: 'a2', kind: 'analyzed', filePath: 'N:\\repo\\src\\app.js' }),
        ev({ id: 'a3', kind: 'analyzed', filePath: 'src/app.js' }),
        ev({ id: 'a4', kind: 'analyzed', filePath: 'N:\\repo\\src\\styles.css' }),
        ev({ id: 't1', kind: 'thought', title: 'Thought for 1s', subtitle: 'quick note' }),
      ],
      'N:\\repo',
    );
    expect(summary.uniqueFileCount).toBe(2);
    expect(summary.readCount).toBe(4);
    expect(summary.thoughtCount).toBe(1);
    expect(summary.preview).toBe('app.js, styles.css');
    expect(summary.preview).not.toContain('app.js, app.js');
    expect(summary.tooltip).toBe('src/app.js (×3), src/styles.css');
    expect(summary.uniqueFiles[0]).toMatchObject({
      baseName: 'app.js',
      relPath: 'src/app.js',
      count: 3,
    });

    const single = logic.summarizeExploreGroup(
      [
        ev({ id: 'b1', kind: 'analyzed', filePath: 'src/app.js' }),
        ev({ id: 'b2', kind: 'analyzed', filePath: 'src/app.js' }),
        ev({ id: 'b3', kind: 'analyzed', filePath: 'src/app.js' }),
      ],
      'N:\\repo',
    );
    expect(single.uniqueFileCount).toBe(1);
    expect(single.preview).toBe('app.js (×3)');
    expect(single.tooltip).toBe('src/app.js (×3)');

    const withGlob = logic.summarizeExploreGroup(
      [
        ev({ id: 'g1', kind: 'analyzed', title: 'Glob workspace files', toolName: 'glob' }),
        ev({ id: 'f1', kind: 'analyzed', filePath: 'src/a.ts' }),
        ev({ id: 'f2', kind: 'analyzed', filePath: 'src/b.ts' }),
      ],
      '/repo',
    );
    expect(withGlob.uniqueFileCount).toBe(2);
    expect(withGlob.preview).toBe('a.ts, b.ts');
  });
});

describe('DshDetailLogic.buildTraceItems', () => {
  it('bridges short non-error micro-thoughts across analyzed reads', () => {
    const bridged = logic.buildTraceItems(
      [
        ev({ id: 'a1', kind: 'analyzed', title: 'Analyzed a.ts', filePath: 'src/a.ts' }),
        ev({
          id: 't1',
          kind: 'thought',
          title: 'Thought for 1s',
          subtitle: 'Checking b.ts',
          durationMs: 1200,
        }),
        ev({ id: 't2', kind: 'thought', title: 'Thought for <1s', detail: 'Comparing imports' }),
        ev({ id: 'a2', kind: 'analyzed', title: 'Analyzed b.ts', filePath: 'src/b.ts' }),
      ],
      'all',
    );
    expect(bridged).toHaveLength(1);
    expect(bridged[0]).toMatchObject({ type: 'explore-group', id: 'explore:a1' });
    expect(bridged[0]!.events.map((item: Loose) => item.id)).toEqual(['a1', 't1', 't2', 'a2']);

    expect(
      logic.isMicroThought(ev({ id: 't1', kind: 'thought', title: 'Thought for 1s' }), {
        expandedThoughtIds: new Set(['t1']),
      }),
    ).toBe(false);
    expect(
      logic.isMicroThought(ev({ id: 't1', kind: 'thought', title: 'Thought for 1s' }), {
        runningLatestThoughtId: 't1',
      }),
    ).toBe(false);
  });

  it('keeps long and error-keyword thoughts standalone', () => {
    const longThought = logic.buildTraceItems(
      [
        ev({ id: 'a1', kind: 'analyzed', title: 'Analyzed a.ts', filePath: 'src/a.ts' }),
        ev({ id: 'tlong', kind: 'thought', title: 'Thought for 45s', subtitle: 'Deep design' }),
        ev({ id: 'a2', kind: 'analyzed', title: 'Analyzed b.ts', filePath: 'src/b.ts' }),
      ],
      'all',
    );
    expect(longThought.map((item) => item.type)).toEqual(['step', 'thought', 'step']);
    expect(longThought[1]).toMatchObject({ id: 'tlong', significant: true, micro: false });

    const errorThought = logic.buildTraceItems(
      [
        ev({ id: 'a1', kind: 'analyzed', title: 'Analyzed a.ts', filePath: 'src/a.ts' }),
        ev({
          id: 'terr',
          kind: 'thought',
          title: 'Thought for 1s',
          subtitle: 'Error: cannot resolve module',
        }),
        ev({ id: 'a2', kind: 'analyzed', title: 'Analyzed b.ts', filePath: 'src/b.ts' }),
      ],
      'all',
    );
    expect(errorThought.map((item) => item.type)).toEqual(['step', 'thought', 'step']);
    expect(errorThought[1]).toMatchObject({ id: 'terr', micro: false });
  });

  it('collapses consecutive standalone micro-thoughts into a thought-group', () => {
    const items = logic.buildTraceItems(
      [
        ev({ id: 't1', kind: 'thought', title: 'Thought for 1s', subtitle: 'note one', durationMs: 1000 }),
        ev({ id: 't2', kind: 'thought', title: 'Thought for 2s', subtitle: 'note two', durationMs: 2000 }),
      ],
      'all',
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      type: 'thought-group',
      id: 'thoughts:t1',
      totalDurationMs: 3000,
    });
    expect(items[0]!.events.map((item: Loose) => item.id)).toEqual(['t1', 't2']);
  });
});

describe('DshDetailLogic.compactTraceItems', () => {
  it('merges repeated edits to the same file across micro-thoughts and re-reads', () => {
    const base = logic.buildTraceItems(
      [
        ev({
          id: 'e1',
          kind: 'edited',
          filePath: 'src/app.js',
          title: 'Edited app.js',
          additions: 3,
          deletions: 1,
        }),
        ev({
          id: 't1',
          kind: 'thought',
          title: 'Thought for 1s',
          subtitle: 'quick check',
          durationMs: 800,
        }),
        ev({ id: 'r1', kind: 'analyzed', title: 'Analyzed app.js', filePath: 'src/app.js' }),
        ev({
          id: 'e2',
          kind: 'edited',
          filePath: 'src/app.js',
          title: 'Edited app.js',
          additions: 4,
          deletions: 2,
        }),
      ],
      'all',
    );
    expect(base.map((item) => item.type)).toEqual(['step', 'thought', 'step', 'step']);
    const compacted = logic.compactTraceItems(base);
    expect(compacted).toHaveLength(1);
    expect(compacted[0]).toMatchObject({
      type: 'edit-group',
      id: 'edits:e1',
      filePath: 'src/app.js',
      editCount: 2,
      additions: 7,
      deletions: 3,
    });
    expect(compacted[0]!.events.map((item: Loose) => item.id)).toEqual(['e1', 't1', 'r1', 'e2']);
    expect(compacted[0]!.editSteps).toHaveLength(2);
  });

  it('collapses the middle of long traces into a collapsed-middle item', () => {
    const items = Array.from({ length: 16 }, (_, idx) => ({
      type: 'step',
      id: `s${idx}`,
      ev: { id: `s${idx}`, kind: 'ran', title: `Ran cmd ${idx}`, command: `cmd ${idx}` },
    }));
    const compacted = logic.compactTraceItems(items);
    expect(compacted).toHaveLength(10);
    expect(compacted.slice(0, 3).map((item) => item.id)).toEqual(['s0', 's1', 's2']);
    expect(compacted[3]).toMatchObject({ type: 'collapsed-middle', id: 'middle', count: 7 });
    expect(compacted[3]!.events).toHaveLength(7);
    expect(compacted.slice(4).map((item) => item.id)).toEqual([
      's10',
      's11',
      's12',
      's13',
      's14',
      's15',
    ]);
  });
});

describe('DshDetailLogic.cleanRunTitle', () => {
  it('strips dispatch boilerplate and recovers truncated titles from the prompt', () => {
    expect(logic.cleanRunTitle('Implement the following: polish the Run Detail UI')).toBe(
      'Polish the Run Detail UI',
    );
    expect(
      logic.cleanRunTitle({
        title: 'Implement the following: visual poli…',
        prompt: 'Implement the following: visual polish Run Detail UI.\nSecond line ignored',
      }),
    ).toBe('Visual polish Run Detail UI');
    expect(logic.cleanRunTitle('Please fix the parser edge case')).toBe('The parser edge case');
    expect(logic.cleanRunTitle('请修复：Run Detail UI 间距')).toBe('Run Detail UI 间距');
    expect(logic.cleanRunTitle('Task: update the token bar')).toBe('Update the token bar');
  });

  it('keeps existing DSH worker and markdown cleanup behavior', () => {
    expect(
      logic.cleanRunTitle('You are DSH worker `cp1-app-ui` implementing the parser fixes'),
    ).toBe('Implement parser fixes');
    expect(
      logic.cleanRunTitle(
        'You are DSH worker `ui-polish-sidecar` upgrading the `dsh_board` Sidecar UI for v2.4.1 Visual Polish',
      ),
    ).toBe('Upgrade dsh_board Sidecar UI for v2.4.1 Visual Polish');
    expect(logic.cleanRunTitle({ title: '`**Fix** heading', role: 'worker-role' })).toBe(
      'Fix heading',
    );
    expect(logic.cleanRunTitle({ title: 'Hi', role: 'worker-role', memberName: 'worker' })).toBe(
      'worker-role',
    );
    expect(
      logic.cleanRunTitle('Fix [app.js](D:/Work/测试项目/app.js) layout'),
    ).toBe('Fix app.js layout');
  });
});

describe('DshDetailLogic markdown link and preview helpers', () => {
  it('classifies local Windows/CJK paths, file:// URIs, relative paths, and external URLs safely', () => {
    expect(
      logic.classifyMdLink('D:/Work/测试项目/demo-app/packages/shared/src/schema.ts'),
    ).toEqual({
      kind: 'file',
      filePath: 'D:/Work/测试项目/demo-app/packages/shared/src/schema.ts',
      displayTarget: 'D:/Work/测试项目/demo-app/packages/shared/src/schema.ts',
    });
    expect(logic.classifyMdLink('file:///N:/repo/a.ts#L10-L20')).toEqual({
      kind: 'file',
      filePath: 'N:/repo/a.ts',
      displayTarget: 'file:///N:/repo/a.ts#L10-L20',
    });
    expect(logic.classifyMdLink('./src/app.js:12')).toEqual({
      kind: 'file',
      filePath: './src/app.js',
      displayTarget: './src/app.js:12',
    });
    expect(logic.classifyMdLink('https://example.com')).toEqual({
      kind: 'external',
      href: 'https://example.com',
    });
    expect(logic.classifyMdLink('javascript:alert(1)')).toBeNull();
    expect(logic.classifyMdLink('data:text/html,hi')).toBeNull();
    expect(logic.classifyMdLink('see section 2')).toBeNull();
  });

  it('strips complete markdown links, truncated links, and single-asterisk italics in previews', () => {
    expect(
      logic.cleanPreviewText(
        'Updated [schema.ts](D:/Work/测试项目/schema.ts) with *optional* field',
      ),
    ).toBe('Updated schema.ts with optional field');
    expect(
      logic.cleanPreviewText('Checking [patch-parser.ts](D:/Work/测试项目/patch-pa'),
    ).toBe('Checking patch-parser.ts');
  });
});

describe('Cross-platform parity: @agy-dsh-collab/shared/ui-logic vs dsh_board/app.js', () => {
  it('matches cleanRunTitle, summarizeExploreGroup, buildTraceItems, compactTraceItems, and splitLeadingMentions', () => {
    const titleSamples = [
      'You are DSH worker `sonar-polish-fix` implementing the Graph fixes',
      {
        title: 'Implement the following 3 Graph fixes and Sonar Pod visual poli…',
        prompt: 'Implement the following 3 Graph fixes and Sonar Pod visual polish.\nDetails',
      },
      'Please fix the parser edge case',
      '请修复：Run Detail UI 间距',
      'Fix [app.js](D:/Work/测试项目/app.js) layout',
    ];
    for (const sample of titleSamples) {
      expect(sharedCleanRunTitle(sample)).toBe(logic.cleanRunTitle(sample));
    }

    const exploreEvents = [
      ev({ id: 'a1', kind: 'analyzed', filePath: 'N:\\repo\\src\\app.js' }),
      ev({ id: 'a2', kind: 'analyzed', filePath: 'src/app.js' }),
      ev({ id: 'a3', kind: 'analyzed', filePath: 'N:\\repo\\src\\styles.css' }),
      ev({ id: 'a4', kind: 'analyzed', filePath: 'N:\\repo\\src\\a.ts' }),
      ev({ id: 'a5', kind: 'analyzed', filePath: 'N:\\repo\\src\\b.ts' }),
      ev({ id: 't1', kind: 'thought', title: 'Thought for 1s', subtitle: 'note' }),
    ];
    expect(sharedSummarizeExploreGroup(exploreEvents, 'N:\\repo')).toEqual(
      logic.summarizeExploreGroup(exploreEvents, 'N:\\repo'),
    );

    const traceEvents = [
      ev({ id: 'perm', kind: 'status', title: 'Permission preset: workspace-write' }),
      ev({ id: 'a1', kind: 'analyzed', filePath: 'src/app.js' }),
      ev({ id: 't1', kind: 'thought', title: 'Thought for 1s', subtitle: 'peek' }),
      ev({ id: 'a2', kind: 'analyzed', filePath: 'src/styles.css' }),
      ev({ id: 't2', kind: 'thought', title: 'Thought for 1s', subtitle: 'n1' }),
      ev({ id: 't3', kind: 'thought', title: 'Thought for 2s', subtitle: 'n2' }),
      ev({ id: 'e1', kind: 'edited', filePath: 'src/app.js', additions: 3, deletions: 1 }),
      ev({ id: 't4', kind: 'thought', title: 'Thought for <1s', subtitle: 'n3' }),
      ev({ id: 'e2', kind: 'edited', filePath: 'src/app.js', additions: 5, deletions: 2 }),
      ...Array.from({ length: 15 }, (_, idx) =>
        ev({ id: `r${idx}`, kind: 'ran', title: `Ran cmd ${idx}`, command: `cmd ${idx}` }),
      ),
    ];
    const sharedBuilt = sharedBuildTraceItems(traceEvents, 'all');
    const boardBuilt = logic.buildTraceItems(traceEvents, 'all');
    expect(sharedBuilt.map((n) => n.type)).toEqual(boardBuilt.map((n) => n.type));

    const sharedCompacted = sharedCompactTraceItems(sharedBuilt);
    const boardCompacted = logic.compactTraceItems(boardBuilt);
    expect(
      sharedCompacted.map((n) => (n.type === 'collapsed-middle' ? `${n.type}:${n.count}` : n.type)),
    ).toEqual(
      boardCompacted.map((n) => (n.type === 'collapsed-middle' ? `${n.type}:${n.count}` : n.type)),
    );

    const appJsCode = fs.readFileSync(appJsPath, 'utf8');
    const fnMatch = /function splitLeadingMentions\(raw\)\s*\{[\s\S]*?\n  \}/.exec(appJsCode);
    expect(fnMatch).not.toBeNull();
    const boardSplitLeadingMentions = vm.runInNewContext(`(${fnMatch![0]})`) as (
      raw: string,
    ) => { names: string[]; rest: string };
    for (const msg of [
      '@alice @bob, check this',
      '  @worker-1: done',
      'No leading mention @alice',
    ]) {
      expect(sharedSplitLeadingMentions(msg)).toEqual(boardSplitLeadingMentions(msg));
    }
  });

  it('keeps DshWhaleLogic in parity with shared ui-logic and routes Overview/Members/Board/Sonar/Detail cleanly', () => {
    const cases: Loose[] = [
      { name: 'dsh-lead', role: '', kind: 'executor' },
      { name: 'boss-qa', role: 'Security Supervisor', kind: 'supervisor' },
      { name: 'dsh-supervisor', role: 'UI Supervisor', kind: 'executor' },
      { name: 'dsh-supervisor', role: '', kind: 'supervisor' },
      { name: 'alice', role: '', kind: 'supervisor' },
      { name: 'w-sup', role: '安全权限审计', kind: 'supervisor' },
      { name: 'detail-backend-patch', role: 'Backend Patch Parser & Tests', kind: 'executor' },
      { name: 'worker-1', role: '文档翻译本地化', kind: 'executor' },
      { name: 'cp2-plugin-pack', role: 'CP2 Plugin Skills & Pack Worker', kind: 'executor' },
      { name: 'smoke-checker', role: 'Quick Inspector', kind: 'executor' },
      { name: 'ui-worker', role: 'UI Engineer', kind: 'executor', lineageRole: 'swarm-worker' },
      { name: 'eng-worker', role: 'Backend Engineer', kind: 'subagent' },
      { name: 'qa-supervisor', role: '', kind: 'executor', lineageRole: 'swarm-worker' },
      { name: 'alice', role: '', kind: 'dsh' },
    ];
    for (const c of cases) {
      expect(whaleLogic.resolveWhaleRole(c)).toEqual(sharedResolveWhaleRole(c));
    }

    for (const [name, extra] of [
      ['dsh-supervisor', 'supervisor'],
      ['dsh-supervisor', 'UI Supervisor'],
      ['alice', 'supervisor'],
      ['docs-sup', ''],
      ['sec-sup', ''],
      ['detail-backend-patch', 'Backend Patch Parser & Tests'],
      ['supervisor-general', ''],
    ]) {
      expect(whaleLogic.resolveSupervisorDept(name, extra)).toBe(
        sharedResolveSupervisorDept(name, extra),
      );
    }

    for (const probe of ['UI/UX', 'CI/CD', 'smoke-checker', 'perf-bench', '数据仿真', '']) {
      expect(whaleLogic.matchSpecificWhaleDept(probe)).toBe(sharedMatchSpecificWhaleDept(probe));
    }

    expect(whaleLogic.appendDeptToRoleLabel('Backend Patch Parser', 'eng')).toBe(
      sharedAppendDeptToRoleLabel('Backend Patch Parser', 'eng'),
    );
    expect(whaleLogic.appendDeptToRoleLabel('QA Verifier', 'qa')).toBe(
      sharedAppendDeptToRoleLabel('QA Verifier', 'qa'),
    );

    // Sonar pod resolution
    expect(
      whaleLogic.resolveSonarWhaleKind(
        { title: 'General', hasSupervisor: true },
        { memberName: 'ui-worker', role: 'UI Engineer', lineageRole: 'swarm-worker' },
      ),
    ).toBe('subagent');
    expect(
      whaleLogic.resolveSonarWhaleKind(
        { title: 'Design Pod', hasSupervisor: false },
        { memberName: 'alice', role: 'Helper', lineageRole: 'direct' },
      ),
    ).toBe('dept-design');
    expect(
      whaleLogic.resolveSonarWhaleKind(
        { title: 'Misc Pod', hasSupervisor: false },
        { memberName: 'alice', role: 'Helper', lineageRole: 'direct' },
      ),
    ).toBe('executor');
    expect(
      whaleLogic.resolveSonarWhaleKind(
        { title: 'Misc Pod', hasSupervisor: true },
        { memberName: 'ops-supervisor', role: '', lineageRole: 'swarm-worker' },
      ),
    ).toBe('supervisor-ops');

    // Board author role lookup recovers role from boardMembers / aggMembers / runs
    expect(
      whaleLogic.resolveBoardAuthorRole(
        'worker-x',
        'dsh',
        [{ name: 'worker-x', role: 'Security Auditor', kind: 'dsh' }],
        [],
        [],
      ).whaleKind,
    ).toBe('dept-security');
    expect(
      whaleLogic.resolveBoardAuthorRole(
        'sup-1',
        'dsh',
        [],
        [{ name: 'sup-1', role: 'Docs Supervisor', kind: 'executor' }],
        [],
      ).whaleKind,
    ).toBe('supervisor-docs');
    expect(
      whaleLogic.resolveBoardAuthorRole(
        'sub-1',
        'dsh',
        [],
        [],
        [{ memberName: 'sub-1', role: 'UI Engineer', lineageRole: 'swarm-worker' }],
      ).whaleKind,
    ).toBe('subagent');

    // Static check that all sidecar call sites route through DshWhaleLogic
    const appJsCode = fs.readFileSync(appJsPath, 'utf8');
    expect(appJsCode).toContain('DshWhaleLogic.resolveWhaleRole');
    expect(appJsCode).toContain('DshWhaleLogic.resolveSonarWhaleKind');
    expect(appJsCode).toContain('DshWhaleLogic.resolveBoardAuthorRole');
    expect(appJsCode).toContain('DshWhaleLogic.appendDeptToRoleLabel');
    expect(appJsCode).not.toContain("renderPixelWhaleSvg(r.memberName || 'dsh', 'executor'");
    expect(appJsCode).not.toContain("run.lineageRole === 'swarm-worker' ? 'supervisor' : 'executor'");
    expect(appJsCode).not.toContain("memberAvatarTileHtml(m.author, m.authorKind || 'worker'");
  });
});

describe('DshBoardTreeLogic (global Project -> Session -> Board hierarchy)', () => {
  function loadBoardTreeLogic(): Record<string, (...args: any[]) => any> {
    const source = fs.readFileSync(appJsPath, 'utf8');
    const sandbox: Record<string, unknown> = {};
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox, { filename: 'app.js' });
    const mod = (sandbox.globalThis as { __DSH_BOARD_TREE_LOGIC__?: Record<string, (...args: any[]) => any> })
      .__DSH_BOARD_TREE_LOGIC__;
    if (!mod) throw new Error('DshBoardTreeLogic was not exported to globalThis.__DSH_BOARD_TREE_LOGIC__');
    return mod;
  }

  it('normalizes legacy #main channels, filters boards, and builds ordered hierarchy tree', () => {
    const treeLogic = loadBoardTreeLogic();
    expect(treeLogic.normalizeBoardChannel('#main')).toBe('main');
    expect(treeLogic.normalizeBoardChannel('##ops')).toBe('ops');
    expect(treeLogic.normalizeBoardChannel('')).toBe('main');

    const projects = [
      { projectId: 'p1', projectName: 'Alpha' },
      { projectId: 'p2', projectName: 'Beta' },
    ];
    const sessions = [
      { conversationId: 's1', title: 'First Session', projectId: 'p1' },
      { conversationId: 's2', title: 'Second Session', projectId: 'p2' },
    ];
    const boards = [
      {
        boardId: 'alpha-b1',
        messageCount: 4,
        activeHelpCount: 1,
        updatedAt: '2026-12-22T01:00:00Z',
        cwd: 'D:\\Work\\alpha-repo',
        agyConversationId: 's1',
        agyConversationTitle: 'First Session',
        agyProjectId: 'p1',
        agyProjectName: 'Alpha',
        members: [{ name: 'worker-a', status: 'needs_assistance' }],
      },
      {
        boardId: 'alpha-b2',
        messageCount: 2,
        activeHelpCount: 0,
        updatedAt: '2026-12-22T02:00:00Z',
        cwd: 'D:\\Work\\alpha-repo',
        agyConversationId: 's1',
        agyConversationTitle: 'First Session',
        agyProjectId: 'p1',
        agyProjectName: 'Alpha',
        members: [{ name: 'worker-b', status: 'completed' }],
      },
      {
        boardId: 'beta-b1',
        messageCount: 7,
        activeHelpCount: 0,
        updatedAt: '2026-12-22T03:00:00Z',
        cwd: 'E:\\Projects\\beta-repo',
        agyConversationId: 's2',
        agyConversationTitle: 'Second Session',
        agyProjectId: 'p2',
        agyProjectName: 'Beta',
        members: [{ name: 'reviewer', status: 'active' }],
      },
      {
        boardId: 'orphan-board',
        messageCount: 1,
        activeHelpCount: 0,
        updatedAt: '2026-12-20T00:00:00Z',
        members: [],
      },
    ];

    const tree = treeLogic.buildGlobalBoardTree(boards, [], sessions, projects) as {
      projects: Array<{
        id: string;
        name: string;
        boardCount: number;
        messageCount: number;
        helpCount: number;
        sessions: Array<{ id: string; boards: Array<{ boardId: string }> }>;
      }>;
    };
    expect(tree.projects.map((p) => p.id)).toEqual(['p1', 'p2', 'unassigned']);
    expect(tree.projects[0]).toMatchObject({ boardCount: 2, messageCount: 6, helpCount: 1 });
    expect(tree.projects[0]!.sessions[0]!.boards.map((b) => b.boardId)).toEqual(['alpha-b2', 'alpha-b1']);

    const filtered = treeLogic.filterBoards(boards, 'reviewer', '', [], sessions, projects) as Array<{
      boardId: string;
    }>;
    expect(filtered.map((b) => b.boardId)).toEqual(['beta-b1']);

    const byWs = treeLogic.filterBoards(boards, '', 'D:\\Work\\alpha-repo', [], sessions, projects) as Array<{
      boardId: string;
    }>;
    expect(byWs.map((b) => b.boardId).sort()).toEqual(['alpha-b1', 'alpha-b2']);

    // Static check: global mode gates behind directory while session scope stays direct
    const appJsCode = fs.readFileSync(appJsPath, 'utf8');
    expect(appJsCode).toContain("if (state.scope === 'global' && !state.selectedBoardId)");
    expect(appJsCode).toContain("state.scope === 'session' ? state.boards[0].boardId : ''");
    expect(appJsCode).toContain('data-open-board=');
    expect(appJsCode).toContain('data-back-board-list');
  });

  it('pins Models provider order via DshBoardTreeLogic instead of re-sorting on every render', () => {
    const treeLogic = loadBoardTreeLogic();
    const providers = [
      { provider: 'p-a', models: [{ modelKey: 'p-a/m1', id: 'm1' }] },
      { provider: 'p-b', models: [{ modelKey: 'p-b/m2', id: 'm2' }] },
      { provider: 'p-c', models: [{ modelKey: 'p-c/m3', id: 'm3' }] },
    ];
    const pinned = treeLogic.computeInitialProviderOrder(providers, new Set(['p-b/m2'])) as string[];
    expect(pinned).toEqual(['p-b', 'p-a', 'p-c']);
    const ordered = treeLogic.orderModelProviders(
      [...providers, { provider: 'p-d', models: [] }],
      pinned,
    ) as Array<{ provider: string }>;
    expect(ordered.map((p) => p.provider)).toEqual(['p-b', 'p-a', 'p-c', 'p-d']);

    const appJsCode = fs.readFileSync(appJsPath, 'utf8');
    expect(appJsCode).not.toContain('mappedProviders.filter((p) => p.hasChecked)');
    expect(appJsCode).toContain('DshBoardTreeLogic.orderModelProviders');
  });

  it('applies optimistic model policy updates and uses debounced in-place saves in app.js', () => {
    const treeLogic = loadBoardTreeLogic();
    const prev = {
      policy: {
        version: 1,
        updatedAt: 't0',
        defaultModelKey: 'p-a/m1',
        models: [{ modelKey: 'p-a/m1', provider: 'p-a', model: 'm1', reasoningEffort: 'high' }],
      },
      defaults: { provider: 'p-a', model: 'm1', modelKey: 'p-a/m1', reasoningEffort: 'high' },
    };
    const next = treeLogic.applyOptimisticModelPolicy(
      prev,
      [{ modelKey: 'p-b/m2', provider: 'p-b', model: 'm2', reasoningEffort: 'low' }],
      'p-b/m2',
    ) as typeof prev;
    expect(prev.policy.defaultModelKey).toBe('p-a/m1');
    expect(next.policy.defaultModelKey).toBe('p-b/m2');
    expect(next.defaults).toEqual({
      provider: 'p-b',
      model: 'm2',
      modelKey: 'p-b/m2',
      reasoningEffort: 'low',
    });

    const appJsCode = fs.readFileSync(appJsPath, 'utf8');
    expect(appJsCode).toContain('function queueSessionModelSave(');
    expect(appJsCode).toContain('function syncModelsDomInPlace(');
  });
});
