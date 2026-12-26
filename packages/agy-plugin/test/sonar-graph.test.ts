import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, '..');
const appJsPath = path.join(pluginRoot, 'sidecars', 'dsh_board', 'app.js');

type LogicFn = (...args: any[]) => any;
type SonarLogic = Record<string, LogicFn>;

function loadSonarLogic(): SonarLogic {
  const source = fs.readFileSync(appJsPath, 'utf8');
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'app.js' });
  const logic = (sandbox.globalThis as { __DSH_SONAR_LOGIC__?: SonarLogic }).__DSH_SONAR_LOGIC__;
  if (!logic) throw new Error('DshSonarLogic was not exported to globalThis.__DSH_SONAR_LOGIC__');
  return logic;
}

function loadBoardTreeLogic(): SonarLogic {
  const source = fs.readFileSync(appJsPath, 'utf8');
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'app.js' });
  const logic = (sandbox.globalThis as { __DSH_BOARD_TREE_LOGIC__?: SonarLogic }).__DSH_BOARD_TREE_LOGIC__;
  if (!logic) throw new Error('DshBoardTreeLogic was not exported to globalThis.__DSH_BOARD_TREE_LOGIC__');
  return logic;
}

const logic = loadSonarLogic();
const boardTreeLogic = loadBoardTreeLogic();

function makeRun(overrides: Record<string, unknown> = {}) {
  return {
    taskId: 'task-1',
    memberName: 'worker',
    status: 'COMPLETED',
    updatedAt: '2026-01-01T10:00:00Z',
    ...overrides,
  };
}

function makePod(id: string, overrides: Record<string, unknown> = {}) {
  const runs = Array.isArray(overrides.runs)
    ? (overrides.runs as Array<Record<string, unknown>>)
    : [
        makeRun({
          taskId: `${id}-run`,
          memberName: `${id}-worker`,
          status: 'COMPLETED',
          updatedAt: '2026-03-01T10:00:00Z',
        }),
      ];
  const latestTs =
    typeof overrides.latestTs === 'number'
      ? overrides.latestTs
      : runs.reduce((max, r) => {
          const ts = Date.parse(String(r.updatedAt || r.createdAt || r.finishedAt || '')) || 0;
          return Math.max(max, ts);
        }, 0);
  return {
    id,
    title: id,
    goal: '',
    runs,
    done: runs.filter((r) => r.status === 'COMPLETED').length,
    total: runs.length,
    status: 'done',
    latestTs,
    totalTokens: 0,
    hasSupervisor: false,
    supervisorLabel: '',
    kind: 'auto',
    ...overrides,
  };
}

describe('DshSonarLogic (pure module)', () => {
  it('buildClustersOrThreads subdivides large Direct groups semantically and preserves supervisor pods', () => {
    const runs: Array<Record<string, unknown>> = [
      makeRun({
        taskId: 'sub-1',
        memberName: 'legacy-supervisor-worker',
        lineageRole: 'swarm-worker',
        lineageLabel: 'via swarm',
        status: 'COMPLETED',
        updatedAt: '2026-01-01T08:00:00Z',
      }),
    ];
    const directSpecs: Array<[string, number]> = [
      ['cp1', 4],
      ['cp2', 4],
      ['ui', 4],
      ['detail', 3],
    ];
    for (const [prefix, count] of directSpecs) {
      for (let i = 0; i < count; i++) {
        runs.push(
          makeRun({
            taskId: `${prefix}-${i}`,
            memberName: `${prefix}-worker-${i}`,
            lineageRole: 'direct',
            status: 'COMPLETED',
            updatedAt: `2026-01-01T09:${String(i).padStart(2, '0')}:00Z`,
          }),
        );
      }
    }
    expect(runs.length).toBe(16);

    const pods = logic.buildClustersOrThreads(runs, null, 'Swarm') as Array<Record<string, any>>;
    expect(pods.length).toBeGreaterThanOrEqual(5);

    const directTitles = pods.filter((p) => !p.hasSupervisor).map((p) => p.title);
    expect(directTitles).toContain('Plan B CP1');
    expect(directTitles).toContain('Plan B CP2');
    expect(directTitles).toContain('Visual Polish');
    expect(directTitles).toContain('Detail & Whales');
    expect(pods.some((p) => p.title === 'Direct Workers' && p.runs.length === 15)).toBe(false);
    expect(pods.every((p) => p.runs.length <= 6)).toBe(true);

    const supervisorPod = pods.find((p) => p.hasSupervisor);
    expect(supervisorPod).toBeTruthy();
    expect(String(supervisorPod!.supervisorLabel)).toContain('swarm');
    expect(supervisorPod!.runs.length).toBe(1);

    for (const pod of pods) {
      for (const key of [
        'id',
        'title',
        'goal',
        'runs',
        'done',
        'total',
        'status',
        'latestTs',
        'totalTokens',
        'hasSupervisor',
        'supervisorLabel',
        'kind',
      ]) {
        expect(pod).toHaveProperty(key);
      }
    }
  });

  it('splitLatestWaveRuns keeps only the latest wave plus active runs and deduplicates retries by member name', () => {
    const runs = [
      makeRun({
        taskId: 'old-done',
        memberName: 'old-done',
        status: 'COMPLETED',
        updatedAt: '2026-02-01T10:00:00Z',
      }),
      makeRun({
        taskId: 'old-failed',
        memberName: 'worker-x',
        status: 'FAILED',
        updatedAt: '2026-02-01T10:02:00Z',
      }),
      makeRun({
        taskId: 'active-old',
        memberName: 'active-old',
        status: 'RUNNING',
        updatedAt: '2026-02-01T10:05:00Z',
      }),
      makeRun({
        taskId: 'new-done',
        memberName: 'new-done',
        status: 'COMPLETED',
        updatedAt: '2026-02-01T10:30:00Z',
      }),
      makeRun({
        taskId: 'retry-failed',
        memberName: 'worker-x',
        status: 'FAILED',
        updatedAt: '2026-02-01T10:31:00Z',
      }),
      makeRun({
        taskId: 'retry-new',
        memberName: '@worker-x',
        status: 'COMPLETED',
        updatedAt: '2026-02-01T10:32:00Z',
      }),
    ];
    const result = logic.splitLatestWaveRuns(runs, null) as Array<Record<string, any>>;
    const ids = result.map((r) => r.taskId).sort();
    expect(ids).toEqual(['active-old', 'new-done', 'retry-new']);
    expect(ids).not.toContain('old-done');
    expect(ids).not.toContain('old-failed');
    const retry = result.find((r) => r.memberName === '@worker-x');
    expect(retry?.status).toBe('COMPLETED');
    expect(retry?.attempts).toBe(2);
    const active = result.find((r) => r.taskId === 'active-old');
    expect(active?.status).toBe('RUNNING');
  });

  it('layoutSonarPods puts active pods on the active ring (ring radius 128)', () => {
    const activePod = makePod('pod-active', {
      title: 'Active Pod',
      runs: [
        makeRun({
          taskId: 'active-run',
          memberName: 'runner',
          status: 'RUNNING',
          updatedAt: '2026-03-01T12:00:00Z',
        }),
      ],
      done: 0,
      total: 1,
      status: 'running',
      latestTs: Date.parse('2026-03-01T12:00:00Z'),
      totalTokens: 1234,
    });
    const layout = logic.layoutSonarPods([activePod], { scope: 'latest' }) as Record<string, any>;
    expect(logic.SONAR_RINGS.active).toBe(128);
    const node = layout.nodes.find((n: Record<string, any>) => n.id === 'pod-active');
    expect(node.ring).toBe('active');
    expect(node.ringR).toBe(128);
    expect(node.ringRadius).toBe(128);
    expect(Math.hypot(node.x, node.y)).toBeCloseTo(128, 5);
    expect(node.r).toBe(44);
    expect(layout.activeCount).toBe(1);
    expect(layout.podCount).toBe(1);
    expect(layout.totalRuns).toBe(1);
    expect(layout.boss).toMatchObject({ x: 0, y: 0, r: 52, done: 0, total: 1 });
  });

  it('layoutSonarPods folds 9 pods in a ring to 5 visible pods plus a +4 more overflow bubble', () => {
    const pods = Array.from({ length: 9 }, (_, i) =>
      makePod(`recent-${i}`, {
        title: `Recent ${i}`,
        latestTs: Date.parse('2026-03-01T12:00:00Z'),
      }),
    );
    const layout = logic.layoutSonarPods(pods, { scope: 'latest' }) as Record<string, any>;
    const recent = layout.nodes.filter((n: Record<string, any>) => n.ring === 'recent');
    expect(recent.length).toBe(6);
    const visible = recent.filter((n: Record<string, any>) => !n.isOverflow);
    const overflow = recent.find((n: Record<string, any>) => n.isOverflow);
    expect(visible.length).toBe(5);
    expect(overflow).toBeTruthy();
    expect(overflow.id).toBe('overflow:recent');
    expect(overflow.title).toBe('+4 more');
    expect(overflow.count).toBe(4);
    expect(overflow.isArchiveBucket).toBe(false);
    expect(overflow.r).toBe(28);
    expect(overflow.overflowPods.length).toBe(4);
    expect(overflow.runs.length).toBe(4);
  });

  it('layoutSonarPods folds 7 archive pods in All scope to 3 visible + +4 archived, and expands', () => {
    const oldTs = Date.parse('2026-03-01T10:00:00Z');
    const newTs = Date.parse('2026-03-01T12:00:00Z');
    const archivePods = Array.from({ length: 7 }, (_, i) =>
      makePod(`archive-${i}`, { title: `Archive ${i}`, latestTs: oldTs }),
    );
    const freshPod = makePod('fresh-1', { title: 'Fresh', latestTs: newTs });
    const allPods = [...archivePods, freshPod];

    const collapsed = logic.layoutSonarPods(allPods, { scope: 'all' }) as Record<string, any>;
    const archiveSlots = collapsed.nodes.filter((n: Record<string, any>) => n.ring === 'archive');
    expect(archiveSlots.length).toBe(4);
    const visible = archiveSlots.filter((n: Record<string, any>) => !n.isOverflow);
    expect(visible.length).toBe(3);
    const bucket = archiveSlots.find((n: Record<string, any>) => n.isOverflow);
    expect(bucket).toBeTruthy();
    expect(bucket.id).toBe('overflow:archive');
    expect(bucket.title).toBe('+4 archived');
    expect(bucket.isArchiveBucket).toBe(true);
    expect(bucket.count).toBe(4);
    expect(bucket.r).toBe(28);
    expect(bucket.overflowPods.length).toBe(4);
    expect(bucket.overflowPods.every((p: Record<string, any>) => p.ring === 'archive')).toBe(true);

    const expanded = logic.layoutSonarPods(allPods, { scope: 'all', expandArchive: true }) as Record<string, any>;
    const expandedArchive = expanded.nodes.filter((n: Record<string, any>) => n.ring === 'archive');
    expect(expandedArchive.length).toBe(6);
    expect(expandedArchive.filter((n: Record<string, any>) => !n.isOverflow).length).toBe(5);
    expect(expandedArchive.some((n: Record<string, any>) => n.isArchiveBucket)).toBe(false);
    const expandedOverflow = expandedArchive.find((n: Record<string, any>) => n.isOverflow);
    expect(expandedOverflow?.count).toBe(2);
    expect(expandedOverflow?.title).toBe('+2 more');
    expect(expandedOverflow?.isArchiveBucket).toBe(false);
  });

  it('layoutSonarPods places two pods diagonally, never at vertical 12/6 o’clock', () => {
    const pods = [makePod('diag-a'), makePod('diag-b')];
    const layout = logic.layoutSonarPods(pods, { scope: 'latest' }) as Record<string, any>;
    expect(layout.nodes.length).toBe(2);
    for (const node of layout.nodes) {
      const angleRad = Math.atan2(node.y, node.x);
      expect(Math.abs(Math.cos(angleRad))).toBeGreaterThan(0.35);
      expect(Math.abs(Math.sin(angleRad))).toBeLessThan(0.94);
    }
  });

  it('layoutSonarPods caps each pod to 3 visible runs with overflowWhales and prioritizes waiting/running/failed', () => {
    const runs = [
      makeRun({ taskId: 'm1', memberName: 'm1', status: 'COMPLETED', updatedAt: '2026-03-01T12:00:00Z' }),
      makeRun({ taskId: 'm2', memberName: 'm2', status: 'COMPLETED', updatedAt: '2026-03-01T12:00:01Z' }),
      makeRun({ taskId: 'm3', memberName: 'm3', status: 'FAILED', updatedAt: '2026-03-01T12:00:02Z' }),
      makeRun({ taskId: 'm4', memberName: 'm4', status: 'RUNNING', updatedAt: '2026-03-01T12:00:03Z' }),
      makeRun({ taskId: 'm5', memberName: 'm5', status: 'WAITING_APPROVAL', updatedAt: '2026-03-01T12:00:04Z' }),
    ];
    const pod = makePod('big', {
      title: 'Big Pod',
      runs,
      done: 2,
      total: 5,
      status: 'running',
      latestTs: Date.parse('2026-03-01T12:00:04Z'),
      totalTokens: 900,
    });
    const layout = logic.layoutSonarPods([pod], { scope: 'latest' }) as Record<string, any>;
    const node = layout.nodes[0];
    expect(node.runs.length).toBe(5);
    expect(node.visibleRuns.length).toBe(3);
    expect(node.overflowWhales).toBe(2);
    expect(node.visibleRuns.map((r: Record<string, any>) => r.status)).toEqual([
      'WAITING_APPROVAL',
      'RUNNING',
      'FAILED',
    ]);
    expect(node.runs[0].status).toBe('WAITING_APPROVAL');
    expect(layout.boss.done).toBe(2);
    expect(layout.boss.total).toBe(5);
  });

  it('svgTextWidth measures CJK vs ASCII and truncateSvgByWidth never exceeds maxUnits', () => {
    expect(logic.svgTextWidth('中')).toBeCloseTo(1.85, 5);
    expect(logic.svgTextWidth('a')).toBeCloseTo(1.0, 5);
    expect(logic.svgTextWidth('i')).toBeCloseTo(0.55, 5);
    expect(logic.svgTextWidth('ab')).toBeCloseTo(2.0, 5);

    const ascii = logic.truncateSvgByWidth('abcdefghij', 5) as string;
    expect(ascii).toBe('abcd…');
    expect(logic.svgTextWidth(ascii)).toBeLessThanOrEqual(5 + 1e-9);

    const cjk = logic.truncateSvgByWidth('中文中文中文', 6) as string;
    expect(cjk.endsWith('…')).toBe(true);
    expect(logic.svgTextWidth(cjk)).toBeLessThanOrEqual(6 + 1e-9);

    expect(logic.truncateSvgByWidth('short', 10)).toBe('short');
    expect(logic.truncateSvgByWidth('anything', 0)).toBe('');
  });

  it('getSonarLod selects compact/standard/detail and clampSonarZoom clamps 0.6..2.6', () => {
    expect(logic.getSonarLod(0.5)).toBe('compact');
    expect(logic.getSonarLod(0.88)).toBe('standard');
    expect(logic.getSonarLod(1.2)).toBe('standard');
    expect(logic.getSonarLod(1.44)).toBe('standard');
    expect(logic.getSonarLod(1.45)).toBe('detail');
    expect(logic.getSonarLod(2.0)).toBe('detail');

    expect(logic.clampSonarZoom(0.2)).toBe(0.6);
    expect(logic.clampSonarZoom(5.0)).toBe(2.6);
    expect(logic.clampSonarZoom(1.3)).toBe(1.3);
  });

  it('PAN_LIMIT equals max(220, round(DIAL_R * 0.95)) and clampSonarPan clamps to ±limit', () => {
    const dialR = logic.DIAL_R as unknown as number;
    const panLimit = logic.PAN_LIMIT as unknown as number;
    expect(panLimit).toBe(Math.max(220, Math.round(dialR * 0.95)));
    expect(panLimit).toBe(276);

    expect(logic.clampSonarPan(9999)).toBe(276);
    expect(logic.clampSonarPan(-9999)).toBe(-276);
    expect(logic.clampSonarPan(123.5)).toBe(123.5);
    expect(logic.clampSonarPan(-123.5)).toBe(-123.5);
    expect(logic.clampSonarPan('bad')).toBe(0);
    expect(logic.clampSonarPan(500, 100)).toBe(100);
    expect(logic.clampSonarPan(-500, 100)).toBe(-100);
  });

  it('computeLineageNodeWidth returns 216 for <=2 columns, 192 for 3, and 168 for >=4', () => {
    expect(logic.computeLineageNodeWidth(1)).toBe(216);
    expect(logic.computeLineageNodeWidth(2)).toBe(216);
    expect(logic.computeLineageNodeWidth(3)).toBe(192);
    expect(logic.computeLineageNodeWidth(4)).toBe(168);
    expect(logic.computeLineageNodeWidth(5)).toBe(168);
  });

  it('fitNodeTextUnits + mono/svg truncation keep lineage text strictly within node pixel budget', () => {
    expect(logic.svgMonoWidth('i')).toBeCloseTo(1.0, 5);
    expect(logic.svgMonoWidth('中')).toBeCloseTo(1.85, 5);
    expect(logic.truncateMonoByWidth('abcdefghij', 5)).toBe('abcd…');
    expect(logic.truncateMonoByWidth('short', 10)).toBe('short');
    expect(logic.truncateMonoByWidth('anything', 0)).toBe('');
    expect(logic.fitNodeTextUnits(0, 'label')).toBe(4);
    expect(logic.fitNodeTextUnits(0, 'sub')).toBe(4);
    expect(logic.fitNodeTextUnits(100, 'label')).toBe(Math.floor(100 / 7.1));
    expect(logic.fitNodeTextUnits(100, 'sub')).toBe(Math.floor(100 / 6.4));

    const longSub = 'acme · v4.1-flash · max';
    const longLabel = '非常长的中文标题用于测试节点宽度截断不会溢出容器';
    for (const colCount of [2, 3, 4]) {
      const nodeW = logic.computeLineageNodeWidth(colCount) as number;
      const availPx = nodeW - 28 - 14;
      const maxSubUnits = logic.fitNodeTextUnits(availPx, 'sub') as number;
      const maxLabelUnits = logic.fitNodeTextUnits(availPx, 'label') as number;
      const sub = logic.truncateMonoByWidth(longSub, maxSubUnits) as string;
      const label = logic.truncateSvgByWidth(longLabel, maxLabelUnits) as string;
      expect((logic.svgMonoWidth(sub) as number) * 6.4).toBeLessThanOrEqual(availPx + 1e-9);
      expect((logic.svgTextWidth(label) as number) * 7.1).toBeLessThanOrEqual(availPx + 1e-9);
      if ((logic.svgMonoWidth(longSub) as number) > maxSubUnits) expect(sub.endsWith('…')).toBe(true);
      if ((logic.svgTextWidth(longLabel) as number) > maxLabelUnits) expect(label.endsWith('…')).toBe(true);
    }
  });

  it('computeSonarWhaleScale enlarges a solo whale and returns 1 for multi/overflow pods', () => {
    expect(logic.computeSonarWhaleScale(1, false, 'standard')).toBe(1.6);
    expect(logic.computeSonarWhaleScale(1, false, 'detail')).toBe(1.55);
    expect(logic.computeSonarWhaleScale(1, false, 'compact')).toBe(1.4);
    expect(logic.computeSonarWhaleScale(1, false)).toBe(1.6);
    expect(logic.computeSonarWhaleScale(2, false, 'detail')).toBe(1);
    expect(logic.computeSonarWhaleScale(3, false, 'standard')).toBe(1);
    expect(logic.computeSonarWhaleScale(1, true, 'detail')).toBe(1);
    expect(logic.computeSonarWhaleScale(0, false, 'standard')).toBe(1);
  });

  it('exports BOSS_NODE_ID and wires clickable Boss hub, Boss inspector, and double-click reset in app.js', () => {
    expect(logic.BOSS_NODE_ID).toBe('__boss__');
    const source = fs.readFileSync(appJsPath, 'utf8');
    expect(source).toContain('data-boss-hub="1"');
    expect(source).toContain('function renderSonarBossInspector(');
    expect(source).toContain("e.target.closest?.('[data-boss-hub]')");
    expect(source).toContain('aria-label="Boss session overview"');
  });

  it('layoutSonarPods avoids cross-ring disc and label collision (screenshot scenario)', () => {
    const nowTs = Date.parse('2026-12-21T12:00:00Z');
    const activePod = makePod('other-active', {
      title: 'Other Runs',
      runs: [
        makeRun({
          taskId: 'r-active',
          memberName: 'ops-monitor',
          status: 'NEEDS_ASSISTANCE',
          updatedAt: '2026-12-21T12:00:00Z',
        }),
        makeRun({
          taskId: 'r-done',
          memberName: 'data-analyst',
          status: 'COMPLETED',
          updatedAt: '2026-12-21T11:58:00Z',
        }),
      ],
      done: 1,
      total: 2,
      status: 'waiting',
      latestTs: nowTs,
    });
    const recentPods = [
      makePod('recent-1', { title: 'Baseline Report & All', latestTs: nowTs }),
      makePod('recent-2', { title: 'Stage 2 Monitor Script', latestTs: nowTs }),
      makePod('recent-3', { title: 'Independent QA Verifier', latestTs: nowTs }),
    ];
    const layout = logic.layoutSonarPods([activePod, ...recentPods], {
      scope: 'latest',
    }) as Record<string, any>;
    const nodes = layout.nodes as Array<Record<string, any>>;
    expect(nodes.length).toBe(4);
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i]!;
        const b = nodes[j]!;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        expect(dist).toBeGreaterThanOrEqual(a.r + b.r + 12);
      }
    }
  });

  it('buildClustersOrThreads matches plan threads by thread.id and keyword fallback when task tokens are short', () => {
    const plan = {
      title: 'PVE Wiki Re-Audit',
      tasks: {
        w1: 'Audit hosts and VM 102',
        w2: 'Audit network and storage',
        w3: 'Synthesize final report',
        s2: 'Build monitoring script',
        s4: 'Run QA verification',
      },
      threads: [
        { id: 'wiki-hosts-analyst', title: 'Wiki Hosts Audit', tasks: ['w1'] },
        { id: 'report-integrator', title: 'Report v2 Integration', tasks: ['w3'] },
        { id: 'stage2-monitor', title: 'Stage 2 Monitor Script & Tests', tasks: ['s2'] },
        { id: 'stage4-qa', title: 'Independent QA Verification', tasks: ['s4'] },
      ],
    };
    const runs = [
      makeRun({
        taskId: 't1',
        memberName: 'wiki-hosts-analyst',
        role: 'Hosts Analyst',
        status: 'COMPLETED',
        updatedAt: '2026-12-21T12:00:00Z',
      }),
      makeRun({
        taskId: 't2',
        memberName: 'report-integrator',
        role: 'Report Integrator',
        status: 'COMPLETED',
        updatedAt: '2026-12-21T12:01:00Z',
      }),
      makeRun({
        taskId: 't3',
        memberName: 'ops-monitor',
        role: 'PVE Monitor Script Engineer',
        status: 'COMPLETED',
        updatedAt: '2026-12-21T12:02:00Z',
      }),
      makeRun({
        taskId: 't4',
        memberName: 'qa-verifier',
        role: 'Independent Audit QA Verifier',
        status: 'COMPLETED',
        updatedAt: '2026-12-21T12:03:00Z',
      }),
    ];

    const pods = logic.buildClustersOrThreads(runs, plan, 'Swarm') as Array<Record<string, any>>;
    expect(pods.find((p) => p.id === 'wiki-hosts-analyst')?.runs.map((r: any) => r.taskId)).toEqual(['t1']);
    expect(pods.find((p) => p.id === 'report-integrator')?.runs.map((r: any) => r.taskId)).toEqual(['t2']);
    expect(pods.find((p) => p.id === 'stage2-monitor')?.runs.map((r: any) => r.taskId)).toEqual(['t3']);
    expect(pods.find((p) => p.id === 'stage4-qa')?.runs.map((r: any) => r.taskId)).toEqual(['t4']);
    expect(pods.some((p) => p.title === 'Other Runs')).toBe(false);
    expect(pods.every((p) => p.done === 1 && p.total === 1)).toBe(true);
  });

  it('svgTextWidth weights wide glyphs (@, M, W, m, w) at 1.25', () => {
    for (const ch of ['@', 'M', 'W', 'm', 'w']) {
      expect(logic.svgTextWidth(ch)).toBeCloseTo(1.25, 5);
    }
  });

  it('computeBoardNodeWidth sizes cleanly for long member names and caps at 224', () => {
    const names = [
      'dsh-supervisor',
      'wiki-hosts-analyst',
      'wiki-net-storage-analyst',
      'report-integrator',
    ];
    const nodeW = logic.computeBoardNodeWidth(names) as number;
    expect(nodeW).toBeGreaterThanOrEqual(180);
    expect(nodeW).toBeLessThanOrEqual(224);
    const maxLabelUnits = logic.fitNodeTextUnits(nodeW - 28 - 14, 'label') as number;
    expect(logic.truncateSvgByWidth('@wiki-hosts-analyst', maxLabelUnits)).toBe('@wiki-hosts-analyst');
    expect(logic.truncateSvgByWidth('@report-integrator', maxLabelUnits)).toBe('@report-integrator');
    expect(logic.computeBoardNodeWidth(['a'.repeat(80)])).toBe(224);
  });

  it('computeBoardFlowLayout keeps nodes in bounds without overlap for n = 1, 2, 4, 6, 8, 9, 12', () => {
    for (const n of [1, 2, 4, 6, 8, 9, 12]) {
      const names = Array.from({ length: n }, (_, i) => `wiki-member-${i}-analyst`);
      const layout = logic.computeBoardFlowLayout(names) as {
        nodeW: number;
        nodeH: number;
        width: number;
        height: number;
        pos: Map<string, { x: number; y: number; cx: number; cy: number }>;
      };
      const boxes = names.map((name) => {
        const p = layout.pos.get(name)!;
        expect(p).toBeTruthy();
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.x + layout.nodeW).toBeLessThanOrEqual(layout.width);
        expect(p.y + layout.nodeH).toBeLessThanOrEqual(layout.height);
        return p;
      });
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const overlapsX = a.x < b.x + layout.nodeW && b.x < a.x + layout.nodeW;
          const overlapsY = a.y < b.y + layout.nodeH && b.y < a.y + layout.nodeH;
          expect(overlapsX && overlapsY).toBe(false);
        }
      }
    }
  });

  it('renderBoardFlowGraph and renderLineageGraph delegate layout and clipped rendering to shared helpers', () => {
    const source = fs.readFileSync(appJsPath, 'utf8');
    expect(source).toContain('DshSonarLogic.computeLineageSwimlaneLayout(');
    expect(source).toContain('ln-clip-');
    expect(source).toContain('DshSonarLogic.computeBoardOrbitLayout(');
    expect(source).toContain('bo-clip-');
    expect(source).not.toContain('truncateSvgText(`@${name}`, 18)');
  });

  it('computeLineageSwimlaneLayout lays out Boss centering, 1/2/3+ card rows, inner links, badges, subagents, and placeholders', () => {
    const pods = [
      makePod('checkout', {
        title: 'Checkout Core',
        kind: 'plan',
        runs: [
          makeRun({
            taskId: 't-eng',
            memberName: 'eng-api',
            status: 'RUNNING',
            createdAt: '2026-04-01T10:00:00Z',
            updatedAt: '2026-04-01T10:02:00Z',
            worktree: { branch: 'agy-dsh/eng-api-a1c2' },
          }),
          makeRun({
            taskId: 't-ui',
            memberName: 'design-ui',
            status: 'COMPLETED',
            createdAt: '2026-04-01T10:01:00Z',
            updatedAt: '2026-04-01T10:03:00Z',
          }),
        ],
        done: 1,
        total: 2,
      }),
      makePod('cart', {
        title: 'Cart Sync',
        kind: 'plan',
        runs: [
          makeRun({
            taskId: 't-cart',
            memberName: 'worker-cart',
            status: 'RUNNING',
            createdAt: '2026-04-01T10:00:00Z',
          }),
        ],
        done: 0,
        total: 1,
      }),
      makePod('qa', {
        title: 'QA & Security',
        kind: 'plan',
        runs: [
          makeRun({
            taskId: 't-qa',
            memberName: 'qa-tests',
            status: 'COMPLETED',
            createdAt: '2026-04-01T10:00:00Z',
            members: [
              { id: 's1', name: 'sub-checker', kind: 'subagent', status: 'COMPLETED', model: 'deepseek-flash' },
            ],
          }),
          makeRun({
            taskId: 't-sec',
            memberName: 'security-audit',
            status: 'COMPLETED',
            createdAt: '2026-04-01T10:02:00Z',
          }),
        ],
        done: 2,
        total: 2,
      }),
      makePod('planned-empty', {
        title: 'Future Docs',
        kind: 'plan',
        runs: [],
        done: 0,
        total: 2,
      }),
    ];

    const plan = {
      threads: [
        { id: 'checkout', title: 'Checkout Core', tasks: ['eng-api', 'design-ui'] },
        { id: 'cart', title: 'Cart Sync', tasks: ['worker-cart'] },
        { id: 'qa', title: 'QA & Security', tasks: ['qa-tests', 'security-audit'] },
        { id: 'planned-empty', title: 'Future Docs', tasks: ['d1', 'd2'] },
      ],
    };

    const layout = logic.computeLineageSwimlaneLayout(pods, { plan }) as Record<string, any>;
    expect(layout.width).toBe(680);
    expect(layout.boss.done).toBe(3);
    expect(layout.boss.total).toBe(7);
    expect(layout.boss.pillLabel).toBe('Boss · 3/7');

    const top = layout.lanes[0].y;
    expect(top).toBeGreaterThanOrEqual(40);
    const last = layout.lanes[layout.lanes.length - 1];
    expect(Math.abs(layout.boss.y - (top + last.y + last.h) / 2)).toBeLessThanOrEqual(2);

    // Checkout: 2-card row, worktree badge takes priority
    const checkout = layout.lanes.find((l: any) => l.id === 'checkout');
    expect(checkout.rightBadgeText).toBe('wt:eng-api-a1c2');
    expect(checkout.rightBadgeTone).toBe('worktree');
    expect(checkout.cards.length).toBe(2);
    expect(checkout.cards[0].x).toBe(148 + 28);
    expect(checkout.cards[1].x).toBe(148 + 28 + 192 + 72);
    expect(checkout.innerLinks.some((ln: any) => ln.type === 'row')).toBe(true);

    // Cart: 1-card indented row, active thread badge
    const cart = layout.lanes.find((l: any) => l.id === 'cart');
    expect(cart.rightBadgeText).toBe('active thread');
    expect(cart.rightBadgeTone).toBe('active');
    expect(cart.cards.length).toBe(1);
    expect(cart.cards[0].x).toBe(148 + 112);

    // QA: 2 runs + 1 chained subagent = 3 cards across 2 rows with wrap elbow link, verified badge
    const qa = layout.lanes.find((l: any) => l.id === 'qa');
    expect(qa.rightBadgeText).toBe('2/3 verified'.replace('2/3', `${qa.done}/${qa.total}`));
    expect(qa.rightBadgeTone).toBe('done');
    expect(qa.cards.length).toBe(3);
    expect(qa.cards[1].isSubagent).toBe(true);
    expect(qa.cards[1].name).toBe('sub-checker');
    expect(qa.innerLinks.some((ln: any) => ln.type === 'wrap')).toBe(true);

    // Empty planned thread placeholder
    const empty = layout.lanes.find((l: any) => l.id === 'planned-empty');
    expect(empty.cards.length).toBe(1);
    expect(empty.cards[0].isPlaceholder).toBe(true);
    expect(empty.cards[0].statusText).toBe('2 planned');

    // On-curve Bezier pulse dot bounds
    for (const lane of layout.lanes) {
      const c = lane.bossCurve;
      expect(c).toBeTruthy();
      expect(c.dotX).toBeGreaterThanOrEqual(Math.min(c.sx, c.tx) - 1);
      expect(c.dotX).toBeLessThanOrEqual(Math.max(c.sx, c.tx) + 1);
      expect(c.dotY).toBeGreaterThanOrEqual(Math.min(c.sy, c.ty) - 2);
      expect(c.dotY).toBeLessThanOrEqual(Math.max(c.sy, c.ty) + 2);
    }
  });

  it('classifyBoardMessageTone and extractBoardMessageTag categorize tones and strip mentions/markdown', () => {
    expect(logic.classifyBoardMessageTone({ kind: 'help', body: 'Stuck on ACL' })).toBe('help');
    expect(logic.classifyBoardMessageTone({ body: 'Hit [need-help] please advise' })).toBe('help');
    expect(logic.classifyBoardMessageTone({ body: 'COMPLETED — 24/24 green' })).toBe('done');
    expect(logic.classifyBoardMessageTone({ body: '全部测试已通过' })).toBe('done');
    expect(logic.classifyBoardMessageTone({ body: '@design-ui schema ready for modal' })).toBe('info');

    expect(logic.extractBoardMessageTag({ seq: 3, kind: 'help', body: 'Blocked on permission' }, 16)).toBe(
      '#3 [need-help]',
    );
    const cleaned = logic.extractBoardMessageTag(
      { seq: 1, body: '@design-ui @qa-tests **COMPLETED**: `schema ready`!' },
      16,
    ) as string;
    expect(cleaned).toBe('#1 schema ready');
    const truncated = logic.extractBoardMessageTag(
      { seq: 42, body: 'This is an exceedingly long status message for truncation checks' },
      12,
    ) as string;
    expect(truncated.startsWith('#42 ')).toBe(true);
    expect(logic.svgTextWidth(truncated.slice(4))).toBeLessThanOrEqual(12 + 1e-9);
  });

  it('computeBoardOrbitLayout places supervisor at center hub, spaces pentagon evenly, separates adjacent arcs vs hub/chord edges, caps pills & overflow, and stays in bounds', () => {
    const members = [
      { name: 'dsh-supervisor', kind: 'supervisor', status: 'active' },
      { name: 'eng-api', status: 'active' },
      { name: 'design-ui', status: 'completed' },
      { name: 'qa-tests', status: 'completed' },
      { name: 'docs-guide', status: 'completed' },
      { name: 'security-audit', status: 'needs_assistance' },
    ];
    const messages = [
      { seq: 1, author: 'eng-api', body: '@design-ui schema ready' },
      { seq: 2, author: 'design-ui', body: '@qa-tests modal diff' },
      { seq: 3, author: 'security-audit', kind: 'help', body: '@eng-api [need-help] ACL prompt' },
      { seq: 4, author: 'qa-tests', body: '@docs-guide 24/24 green' },
      { seq: 5, author: 'eng-api', body: '@qa-tests non-adjacent check' },
      { seq: 6, author: 'docs-guide', body: 'Broadcast update for all' },
    ];

    const orbit = logic.computeBoardOrbitLayout({
      boardId: 'checkout-swarm',
      members,
      messages,
    }) as Record<string, any>;

    expect(orbit.centerHub.memberName).toBe('dsh-supervisor');
    expect(orbit.outerMembers.some((m: any) => m.name === 'dsh-supervisor')).toBe(false);
    expect(orbit.outerMembers.length).toBe(5);
    expect(orbit.outerMembers.map((m: any) => Math.round(m.angleDeg))).toEqual([
      -126, -54, 18, 90, 162,
    ]);

    const eArc = orbit.edges.find((e: any) => e.from === 'eng-api' && e.to === 'design-ui');
    expect(eArc.kind).toBe('arc');
    const eChord = orbit.edges.find((e: any) => e.from === 'eng-api' && e.to === 'qa-tests');
    expect(eChord.kind).toBe('chord');
    const eHub = orbit.edges.find((e: any) => e.from === 'docs-guide' && e.to === '__hub__');
    expect(eHub.kind).toBe('hub');
    const eHelp = orbit.edges.find((e: any) => e.from === 'security-audit' && e.to === 'eng-api');
    expect(eHelp.tone).toBe('help');
    expect(eHelp.tag).toBe('#3 [need-help]');

    // Verify all nodes and pills fit strictly inside viewport bounds
    for (const m of orbit.outerMembers) {
      expect(m.cx - m.r).toBeGreaterThanOrEqual(0);
      expect(m.cx + m.r).toBeLessThanOrEqual(orbit.width);
      expect(m.cy - m.r).toBeGreaterThanOrEqual(0);
      expect(m.pillY + 19).toBeLessThanOrEqual(orbit.height);
    }
    for (const e of orbit.edges.filter((x: any) => x.showPill)) {
      expect(e.pillX - e.pillW / 2).toBeGreaterThanOrEqual(11.9);
      expect(e.pillX + e.pillW / 2).toBeLessThanOrEqual(orbit.width - 11.9);
      expect(e.pillY - e.pillH / 2).toBeGreaterThanOrEqual(11.9);
      expect(e.pillY + e.pillH / 2).toBeLessThanOrEqual(orbit.height - 11.9);
    }

    // Test symmetric placement for n = 1, 2, 3, 8, 12
    for (const count of [1, 2, 3, 8, 12]) {
      const mList = Array.from({ length: count }, (_, i) => ({ name: `w${i}`, status: 'completed' }));
      const l = logic.computeBoardOrbitLayout({ boardId: 'b', members: mList, messages: [] }) as Record<string, any>;
      expect(l.outerMembers.length).toBe(count);
      for (const m of l.outerMembers) {
        expect(m.cx - m.r).toBeGreaterThanOrEqual(0);
        expect(m.cx + m.r).toBeLessThanOrEqual(l.width);
        expect(m.cy - m.r).toBeGreaterThanOrEqual(0);
        expect(m.pillY + 19).toBeLessThanOrEqual(l.height);
      }
    }

    // Test n = 14 caps at 11 + overflow slot, and visible pills cap at 8
    const bigMembers = Array.from({ length: 14 }, (_, i) => ({ name: `member-${i}`, status: 'completed' }));
    const bigMessages = Array.from({ length: 12 }, (_, i) => ({
      seq: i + 1,
      author: `member-${i}`,
      body: `@member-${(i + 1) % 14} msg ${i + 1}`,
    }));
    const bigOrbit = logic.computeBoardOrbitLayout({
      boardId: 'big-board',
      members: bigMembers,
      messages: bigMessages,
    }) as Record<string, any>;
    expect(bigOrbit.outerMembers.length).toBe(12);
    const overflow = bigOrbit.outerMembers.find((m: any) => m.isOverflow);
    expect(overflow).toBeTruthy();
    expect(overflow.overflowCount).toBe(3);
    expect(overflow.name).toBe('+3 more');
    expect(bigOrbit.edges.filter((e: any) => e.showPill).length).toBeLessThanOrEqual(8);
  });

  it('computeBoardOrbitLayout deduplicates visible pills by seq (preferring arc over hub) and prevents pairwise pill overlap', () => {
    const members = [
      { name: 'dsh-supervisor', kind: 'supervisor', status: 'active' },
      { name: 'mcp-auditor', status: 'completed' },
      { name: 'sonar-reviewer', status: 'completed' },
      { name: 'app-ui-reviewer', status: 'completed' },
      { name: 'qa-checker', status: 'completed' },
    ];
    const messages = [
      {
        seq: 1,
        author: 'dsh-supervisor',
        body: '@mcp-auditor @sonar-reviewer @app-ui-reviewer @qa-checker Read-only review dispatch',
      },
      {
        seq: 2,
        author: 'mcp-auditor',
        body: '@dsh-supervisor @qa-checker Read-only audit complete',
      },
      {
        seq: 3,
        author: 'sonar-reviewer',
        body: '@dsh-supervisor @app-ui-reviewer Read-only review complete',
      },
      {
        seq: 4,
        author: 'qa-checker',
        body: '@dsh-supervisor @app-ui-reviewer @sonar-reviewer QA release-readiness summary',
      },
    ];
    const orbit = logic.computeBoardOrbitLayout({
      boardId: 'swarm-showcase-audit',
      members,
      messages,
    }) as Record<string, any>;

    const pills = orbit.edges.filter((e: any) => e.showPill);
    expect(pills.length).toBeGreaterThan(0);

    // Each unique seq appears at most once across visible pills
    const seenSeqs = new Set<number>();
    for (const p of pills) {
      expect(seenSeqs.has(p.seq)).toBe(false);
      seenSeqs.add(p.seq);
    }

    // For multi-target messages spanning outer arc and hub spoke, outer arc wins
    for (const seq of [2, 3, 4]) {
      const winner = pills.find((p: any) => p.seq === seq);
      expect(winner).toBeTruthy();
      expect(winner.kind).toBe('arc');
    }

    // Pairwise non-overlap across all visible pills
    for (let i = 0; i < pills.length; i += 1) {
      for (let j = i + 1; j < pills.length; j += 1) {
        const a = pills[i];
        const b = pills[j];
        const overlapX = a.pillW / 2 + b.pillW / 2 - Math.abs(a.pillX - b.pillX);
        const overlapY = a.pillH / 2 + b.pillH / 2 - Math.abs(a.pillY - b.pillY);
        expect(overlapX > 0 && overlapY > 0).toBe(false);
      }
    }

    // Static verification of unified pan/zoom, animations, and legend CSS variable hoisting
    const source = fs.readFileSync(appJsPath, 'utf8');
    expect(source).toContain('graph-canvas-stage');
    expect(source).toContain('renderSonarZoomBarHtml(state.lineageZoom)');
    expect(source).toContain('renderSonarZoomBarHtml(state.boardGraphZoom)');
    expect(source).toContain('<animateMotion');
    expect(source).toContain('prefersReducedMotion');

    const css = fs.readFileSync(path.join(pluginRoot, 'sidecars', 'dsh_board', 'styles.css'), 'utf8');
    const graphPanelBlock = css.slice(css.indexOf('.graph-panel {'), css.indexOf('.graph-wrap {'));
    expect(graphPanelBlock).toContain('--ln-active:');
    expect(graphPanelBlock).toContain('--bo-info:');
  });

  it('DshBoardTreeLogic isolates Graph->Board drill-in filters and board selection from the Board tab', () => {
    // 1. Clean Board tab (global directory) -> click @qa-checker in Graph -> restore on Board tab
    const initial = {
      selectedBoardId: '',
      boardAuthor: '',
      boardChannel: '',
      boardSearch: '',
      boardFromGraph: false,
      boardTabSaved: null,
    };
    const drilled = boardTreeLogic.enterBoardFromGraphState(initial, {
      boardId: 'swarm-showcase-audit',
      author: 'qa-checker',
    }) as Record<string, any>;
    expect(drilled.selectedBoardId).toBe('swarm-showcase-audit');
    expect(drilled.boardAuthor).toBe('qa-checker');
    expect(drilled.boardChannel).toBe('');
    expect(drilled.boardSearch).toBe('');
    expect(drilled.boardFromGraph).toBe(true);
    expect(drilled.needsReload).toBe(true);
    expect(drilled.boardTabSaved).toEqual({
      selectedBoardId: '',
      boardAuthor: '',
      boardChannel: '',
      boardSearch: '',
    });

    const restored = boardTreeLogic.restoreBoardTabState(drilled) as Record<string, any>;
    expect(restored.changed).toBe(true);
    expect(restored.needsReload).toBe(true);
    expect(restored.selectedBoardId).toBe('');
    expect(restored.boardAuthor).toBe('');
    expect(restored.boardChannel).toBe('');
    expect(restored.boardSearch).toBe('');
    expect(restored.boardFromGraph).toBe(false);
    expect(restored.boardTabSaved).toBeNull();

    // No-op when not drilled from Graph
    expect(boardTreeLogic.restoreBoardTabState(restored)).toEqual({
      changed: false,
      needsReload: false,
    });

    // 2. Board tab had custom @mcp-auditor + #ops + search -> drill @qa-checker -> drill #seq pill (author: '') -> restore preserves original Board tab state
    const custom = {
      selectedBoardId: 'board-a',
      boardAuthor: 'mcp-auditor',
      boardChannel: 'ops',
      boardSearch: 'acl',
      boardFromGraph: false,
      boardTabSaved: null,
    };
    const step1 = boardTreeLogic.enterBoardFromGraphState(custom, {
      boardId: 'board-b',
      author: 'qa-checker',
    }) as Record<string, any>;
    expect(step1.boardTabSaved).toEqual({
      selectedBoardId: 'board-a',
      boardAuthor: 'mcp-auditor',
      boardChannel: 'ops',
      boardSearch: 'acl',
    });
    const step2 = boardTreeLogic.enterBoardFromGraphState(step1, {
      boardId: 'board-b',
      author: '',
    }) as Record<string, any>;
    expect(step2.boardAuthor).toBe('');
    expect(step2.boardTabSaved).toEqual(step1.boardTabSaved);

    const back = boardTreeLogic.restoreBoardTabState(step2) as Record<string, any>;
    expect(back.changed).toBe(true);
    expect(back.selectedBoardId).toBe('board-a');
    expect(back.boardAuthor).toBe('mcp-auditor');
    expect(back.boardChannel).toBe('ops');
    expect(back.boardSearch).toBe('acl');

    // 3. resolveBoardPollTarget decouples Graph->Board from Board tab selection and channel
    const graphTarget = boardTreeLogic.resolveBoardPollTarget({
      activeTab: 'graph',
      graphView: 'board',
      graphBoardId: 'board-graph',
      selectedBoardId: 'board-tab',
      boardChannel: 'ops',
      boards: [{ boardId: 'board-fallback' }],
    }) as Record<string, any>;
    expect(graphTarget).toEqual({
      wantBoardData: true,
      targetBoardId: 'board-graph',
      channel: '',
      cacheKey: 'board-graph\0',
    });

    const boardTarget = boardTreeLogic.resolveBoardPollTarget({
      activeTab: 'board',
      graphView: 'board',
      graphBoardId: 'board-graph',
      selectedBoardId: 'board-tab',
      boardChannel: 'ops',
      boards: [{ boardId: 'board-fallback' }],
    }) as Record<string, any>;
    expect(boardTarget).toEqual({
      wantBoardData: true,
      targetBoardId: 'board-tab',
      channel: 'ops',
      cacheKey: 'board-tab\0ops',
    });
  });

  it('floats the inspector overlay inside Sonar and Lineage stages with event isolation and taller styling', () => {
    const js = fs.readFileSync(appJsPath, 'utf8');
    // Inspector sits inside .sonar-stage and .lineage-stage before ${legend}
    const sonarFn = js.slice(js.indexOf('function renderSonarGraph('), js.indexOf('function renderClusterGraph('));
    expect(sonarFn.indexOf('sonar-inspector-slot')).toBeGreaterThan(-1);
    expect(sonarFn.indexOf('sonar-inspector-slot')).toBeLessThan(sonarFn.lastIndexOf('${legend}'));
    expect(sonarFn).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(sonarFn).toContain("inspector ? ' has-inspector' : ''");

    const lineageFn = js.slice(js.indexOf('function renderLineageGraph('), js.indexOf('function renderBoardFlowGraph('));
    expect(lineageFn.indexOf('sonar-inspector-slot')).toBeGreaterThan(-1);
    expect(lineageFn.indexOf('sonar-inspector-slot')).toBeLessThan(lineageFn.lastIndexOf('</div>${legend}'));
    expect(lineageFn).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(lineageFn).toContain("bossInspectorHtml ? ' has-inspector' : ''");

    // Event handlers isolate wheel/pointer/dblclick on floating inspector
    const guardMatches = js.match(/e\.target\.closest\?\.\('\.sonar-inspector-slot'\)\) return;/g) || [];
    expect(guardMatches.length).toBeGreaterThanOrEqual(5);
    expect(js).toContain('Math.max(vbWidth / (rect.width || 1), vbHeight / (rect.height || 1))');

    // Styles position inspector absolutely inside .graph-canvas-stage with definite height, drag handle, blur & single scroll container
    const css = fs.readFileSync(path.join(pluginRoot, 'sidecars', 'dsh_board', 'styles.css'), 'utf8');
    expect(css).toContain('.graph-canvas-stage .sonar-inspector-slot');
    expect(css).toContain('inset: 12px;');
    expect(css).toContain('max-height: min(var(--insp-max-h, 248px), 54%);');
    expect(css).toContain('overscroll-behavior: contain;');
    expect(css).toContain('.graph-canvas-stage .sonar-insp-scroll .sonar-insp-body');
    expect(css).toContain('backdrop-filter: blur(12px);');
    expect(css).toContain('height: clamp(480px, 68vh, 680px);');
    expect(css).not.toContain('padding-bottom: 140px;');
    expect(js).toContain('data-insp-resize');
    expect(js).toContain('clampInspectorHeight');
  });

  it('computeLineageSwimlaneLayout switches to 2-column bilateral (5-10 pods) and 3-column horizontal (11+ pods) with zero overlap', () => {
    const assertNoLaneOverlap = (lanes: Array<Record<string, any>>) => {
      for (let i = 0; i < lanes.length; i += 1) {
        for (let j = i + 1; j < lanes.length; j += 1) {
          const a = lanes[i];
          const b = lanes[j];
          const overlapX = a.x < b.x + b.w && b.x < a.x + a.w;
          const overlapY = a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlapX && overlapY).toBe(false);
        }
      }
    };

    // 6 pods -> 2 bilateral columns
    const sixPods = Array.from({ length: 6 }, (_, i) =>
      makePod(`p2-${i}`, {
        title: `Pod ${i}`,
        runs: [
          makeRun({
            taskId: `r2-${i}-a`,
            memberName: `worker-${i}-a`,
            status: i === 0 ? 'RUNNING' : 'COMPLETED',
          }),
          makeRun({
            taskId: `r2-${i}-b`,
            memberName: `worker-${i}-b`,
            status: 'COMPLETED',
          }),
        ],
      }),
    );
    const twoCol = logic.computeLineageSwimlaneLayout(sixPods, {}) as Record<string, any>;
    expect(twoCol.columns).toBe(2);
    expect(twoCol.width).toBe(1156);
    expect(twoCol.boss.x).toBe(578);
    expect(twoCol.lanes.filter((l: any) => l.side === 'left').length).toBeGreaterThan(0);
    expect(twoCol.lanes.filter((l: any) => l.side === 'right').length).toBeGreaterThan(0);
    assertNoLaneOverlap(twoCol.lanes);
    for (const lane of twoCol.lanes) {
      if (lane.side === 'left') expect(lane.bossCurve.sx).toBeLessThan(twoCol.boss.x);
      else expect(lane.bossCurve.sx).toBeGreaterThan(twoCol.boss.x);
    }

    // 13 pods -> 3 horizontal columns, top-center Boss, widescreen compact geometry
    const thirteenPods = Array.from({ length: 13 }, (_, i) =>
      makePod(`p3-${i}`, {
        title: `Lane ${i}`,
        runs: Array.from({ length: i < 2 ? 4 : i < 7 ? 2 : 1 }, (_, k) =>
          makeRun({
            taskId: `r3-${i}-${k}`,
            memberName: `w-${i}-${k}`,
            status: 'COMPLETED',
          }),
        ),
      }),
    );
    const threeCol = logic.computeLineageSwimlaneLayout(thirteenPods, {}) as Record<string, any>;
    expect(threeCol.columns).toBe(3);
    expect(threeCol.width).toBe(1468);
    expect(threeCol.boss.x).toBe(734);
    expect(threeCol.width).toBeGreaterThan(threeCol.height);
    expect(threeCol.height).toBeLessThan(900);
    const uniqueColXs = new Set(threeCol.lanes.map((l: any) => l.x));
    expect(uniqueColXs.size).toBe(3);
    assertNoLaneOverlap(threeCol.lanes);
  });

  it('clampInspectorHeight clamps default ~4-row height, minimum height, and half-stage cap across stage sizes', () => {
    // Small stage (360px): halfMax = 248, cap = min(248, 360 - 64 = 296) = 248
    expect(logic.clampInspectorHeight(0, 360)).toBe(248);
    expect(logic.clampInspectorHeight(40, 360)).toBe(116);
    expect(logic.clampInspectorHeight(500, 360)).toBe(248);

    // Normal stage (560px): halfMax = round(560 * 0.54) = 302, cap = 302
    expect(logic.clampInspectorHeight(0, 560)).toBe(248);
    expect(logic.clampInspectorHeight(200, 560)).toBe(200);
    expect(logic.clampInspectorHeight(9999, 560)).toBe(302);

    // Tall stage (680px): halfMax = round(680 * 0.54) = 367, cap = 367
    expect(logic.clampInspectorHeight(350, 680)).toBe(350);
    expect(logic.clampInspectorHeight(9999, 680)).toBe(367);
    expect(logic.clampInspectorHeight(10, 680)).toBe(116);
  });
});
