/*
 * DSH Collab Sidecar frontend.
 * Session-scoped in AUX_PANE (via window.sidecar.conversationId), using event-driven
 * long-polling (waitMs=25000 + ETag) with zero dependencies and paused while hidden.
 *
 * Pure, DOM-free sonar/radar logic lives in DshSonarLogic so it can be unit-tested
 * in Node (node:vm) without document/window. The browser UI IIFE references this module
 * as the single source of truth.
 */
const DshSonarLogic = (() => {
  const ACTIVE_STATUSES = new Set([
    'RUNNING',
    'WAITING_APPROVAL',
    'WAITING_QUESTION',
    'NEEDS_ASSISTANCE',
    'WAITING',
    'IN_PROGRESS',
  ]);
  const FAILED_STATUSES = new Set(['FAILED', 'CANCELLED', 'INTERRUPTED']);
  const WAITING_PRIORITY_STATUSES = new Set([
    'WAITING_APPROVAL',
    'WAITING_QUESTION',
    'NEEDS_ASSISTANCE',
    'WAITING',
  ]);
  const SONAR_RINGS = { active: 128, recent: 188, archive: 248 };
  const DIAL_R = 290;
  const BOSS_R = 52;
  const BOSS_NODE_ID = '__boss__';
  const POD_RADII = { active: 44, recent: 42, archive: 38 };
  const OVERFLOW_R = 28;
  const WAVE_GAP_MS = 15 * 60 * 1000;
  const RING_BASE_ANGLES = { active: -135, recent: -32, archive: 40 };
  const PAN_LIMIT = Math.max(220, Math.round(DIAL_R * 0.95));
  const PREFIX_RE =
    /^(cp\d+|ui|detail|graph|board|model|worker|qa|test|smoke|backend|sidebar|mcp|app|release|doc|fix)[-_]?/i;
  const PREFIX_FALLBACK_RE = /^([a-z]{2,8}\d*)[-_]/i;
  const CJK_WIDTH_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u3000-\u303F]/;
  const NARROW_WIDTH_RE = /[.,:;|!iIl1'`·\s]/;
  const WIDE_WIDTH_RE = /[@MWmw]/;

  function statusUpper(status) {
    return String(status ?? '').trim().toUpperCase();
  }

  function runTimestampMs(r) {
    if (!r) return 0;
    return Date.parse(r.updatedAt || r.createdAt || r.finishedAt || '') || 0;
  }

  function isActiveRunStatus(status) {
    return ACTIVE_STATUSES.has(statusUpper(status));
  }

  function runPreference(r) {
    if (!r) return -1;
    if (isActiveRunStatus(r.status)) return 3;
    if (statusUpper(r.status) === 'COMPLETED') return 2;
    return 1;
  }

  function pickBetterRun(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    const pa = runPreference(a);
    const pb = runPreference(b);
    if (pb > pa) return b;
    if (pa > pb) return a;
    const ta = runTimestampMs(a);
    const tb = runTimestampMs(b);
    return tb >= ta ? b : a;
  }

  function deduplicateRuns(runs) {
    const source = Array.isArray(runs) ? runs : [];
    const groups = new Map();
    let autoIdx = 0;
    for (const r of source) {
      if (!r) continue;
      const rawName = String(r.memberName || '').trim().replace(/^@+/, '');
      const key = rawName ? `m:${rawName.toLowerCase()}` : `t:${r.taskId || `anon-${autoIdx++}`}`;
      let g = groups.get(key);
      if (!g) {
        g = { key, attempts: 0, best: null };
        groups.set(key, g);
      }
      g.attempts += 1;
      g.best = pickBetterRun(g.best, r);
    }
    const out = [];
    for (const g of groups.values()) {
      if (g.best) out.push({ ...g.best, attempts: g.attempts });
    }
    return out;
  }

  function formatAgySubagentLabel(raw) {
    return String(raw ?? '')
      .trim()
      .replace(/^via\s+subagent\b/i, 'via AGY Subagent')
      .replace(/^subagent\b/i, 'AGY Subagent');
  }

  function runTokens(r) {
    if (!r) return 0;
    const raw = r.usage && typeof r.usage === 'object' ? r.usage.totalTokens : r.totalTokens;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function clusterStatusOf(clusterRuns, done, total) {
    const runs = Array.isArray(clusterRuns) ? clusterRuns : [];
    const active = runs.some((r) => statusUpper(r?.status) === 'RUNNING');
    const waiting = runs.some((r) =>
      ['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'INTERRUPTED', 'WAITING', 'IN_PROGRESS', 'PENDING'].includes(
        statusUpper(r?.status),
      ),
    );
    const failed = runs.some((r) => ['FAILED', 'CANCELLED'].includes(statusUpper(r?.status)));
    if (active) return 'running';
    if (waiting) return 'waiting';
    if (failed && done < total) return 'failed';
    if (total > 0 && done >= total) return 'done';
    if (done > 0) return 'running';
    return 'waiting';
  }

  const PLAN_STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'stage', 'phase', 'plan', 'task', 'tasks',
    'run', 'runs', 'report', 'work', 'all', 'new', 'fix', 'update', 'other',
  ]);

  function extractPlanKeywords(raw) {
    const tokens = String(raw ?? '')
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/i)
      .filter((t) => t.length >= 3 && !PLAN_STOPWORDS.has(t));
    return [...new Set(tokens)];
  }

  function stemToken(tok) {
    const t = String(tok ?? '').toLowerCase();
    if (t.startsWith('verif')) return 'verif';
    if (t.startsWith('analy')) return 'analy';
    if (t.startsWith('integrat')) return 'integrat';
    if (t.startsWith('monitor')) return 'monitor';
    return t;
  }

  function findRunsForPlanThread(thread, planTasks, pool, opts = {}) {
    const source = Array.isArray(pool) ? pool : [];
    const tasksMap =
      planTasks && typeof planTasks === 'object' && !Array.isArray(planTasks) ? planTasks : {};
    const taskTokens = Array.isArray(thread?.tasks) ? thread.tasks : [];
    const hits = new Map();
    const addHit = (r) => {
      if (!r) return;
      const key = r.taskId || `${r.memberName || ''}:${runTimestampMs(r)}`;
      if (!hits.has(key)) hits.set(key, r);
    };

    // Pass 1: direct/strong match against thread.tasks and thread.id
    for (const token of taskTokens) {
      const desc = typeof tasksMap[token] === 'string' ? tasksMap[token] : '';
      for (const r of findRunsForThreadToken(token, desc, source)) addHit(r);
    }
    const threadId = String(thread?.id ?? '').trim();
    if (threadId) {
      for (const r of findRunsForThreadToken(threadId, '', source)) addHit(r);
    }
    if (hits.size > 0 || !opts.allowKeywordFallback) {
      return [...hits.values()];
    }

    // Pass 2: fallback keyword matching only when Pass 1 produced zero hits
    const threadTextRaw = [thread?.id, thread?.title, thread?.goal].filter(Boolean).join(' ').toLowerCase();
    const threadRawTokens = threadTextRaw
      .split(/[^a-z0-9\u4e00-\u9fff]+/i)
      .filter(Boolean);
    const threadStems = new Set(threadRawTokens.map(stemToken));
    const threadKeywords = extractPlanKeywords(threadTextRaw);
    const threadKeywordStems = new Set(threadKeywords.map(stemToken));

    for (const r of source) {
      if (!r) continue;
      const nameParts = String(r.memberName || '')
        .toLowerCase()
        .replace(/^@+/, '')
        .split(/[-_\s]+/)
        .filter((t) => t.length >= 2);
      const matchedNameStems = new Set();
      for (const part of nameParts) {
        const st = stemToken(part);
        if (threadStems.has(st) || (part.length >= 3 && threadTextRaw.includes(part))) {
          matchedNameStems.add(st);
        }
      }
      if (matchedNameStems.size >= 2) {
        addHit(r);
        continue;
      }
      const runProbe = `${r.memberName || ''} ${r.role || ''} ${r.title || ''}`.toLowerCase();
      const runStems = new Set(
        runProbe
          .split(/[^a-z0-9\u4e00-\u9fff]+/i)
          .filter(Boolean)
          .map(stemToken),
      );
      let kwMatches = 0;
      for (const kw of threadKeywordStems) {
        if (runStems.has(kw) || (kw.length >= 4 && runProbe.includes(kw))) {
          kwMatches += 1;
          if (kwMatches >= 2) break;
        }
      }
      if (kwMatches >= 2) addHit(r);
    }
    return [...hits.values()];
  }

  function findRunsForThreadToken(token, desc, pool) {
    const key = String(token ?? '').trim().toLowerCase();
    const descLower = String(desc ?? '').trim().toLowerCase();
    if (!key && !descLower) return [];
    const source = Array.isArray(pool) ? pool : [];
    return source.filter((r) => {
      if (!r) return false;
      const fields = [r.memberName, r.taskId, r.role, r.title]
        .map((s) => String(s ?? '').trim().toLowerCase())
        .filter(Boolean);
      if (key && fields.includes(key)) return true;
      if (descLower && fields.includes(descLower)) return true;
      if (key.length >= 3) {
        const core = [r.memberName, r.taskId, r.role]
          .map((s) => String(s ?? '').trim().toLowerCase())
          .filter((f) => f.length >= 3);
        if (core.some((f) => f.includes(key) || key.includes(f))) return true;
      }
      return false;
    });
  }

  function splitChronologicalWaves(list, gapMs) {
    const gap = Number.isFinite(Number(gapMs)) && Number(gapMs) >= 0 ? Number(gapMs) : WAVE_GAP_MS;
    const sorted = (Array.isArray(list) ? list : [])
      .filter(Boolean)
      .map((r, idx) => ({ r, ts: runTimestampMs(r), idx }))
      .sort((a, b) => a.ts - b.ts || a.idx - b.idx);
    const waves = [];
    const undated = [];
    let cur = [];
    let prevTs = 0;
    for (const item of sorted) {
      if (!item.ts) {
        undated.push(item.r);
        continue;
      }
      if (cur.length > 0 && prevTs && item.ts - prevTs > gap) {
        waves.push(cur);
        cur = [];
      }
      cur.push(item.r);
      prevTs = item.ts;
    }
    if (cur.length > 0) waves.push(cur);
    return { waves, undated };
  }

  function splitLatestWaveRuns(runs, plan, gapMs = WAVE_GAP_MS) {
    const source = Array.isArray(runs) ? runs : [];
    if (source.length === 0) return [];
    const { waves, undated } = splitChronologicalWaves(source, gapMs);
    const latestWave = waves.length > 0 ? waves[waves.length - 1] : [];
    const include = [];
    const included = new Set();
    const addRun = (r) => {
      if (!r || included.has(r)) return;
      included.add(r);
      include.push(r);
    };
    for (const r of latestWave) addRun(r);
    for (const r of source) {
      if (r && isActiveRunStatus(r.status)) addRun(r);
    }
    if (undated.length > 0) {
      if (waves.length === 0) {
        for (const r of undated) addRun(r);
      } else {
        for (const r of undated) {
          if (r && isActiveRunStatus(r.status)) addRun(r);
        }
      }
    }
    if (plan && Array.isArray(plan.threads) && plan.threads.length > 0) {
      const planTasks =
        plan.tasks && typeof plan.tasks === 'object' && !Array.isArray(plan.tasks) ? plan.tasks : {};
      const seenPlan = new Set();
      const threadHits = [];
      for (const thread of plan.threads) {
        const matches = findRunsForPlanThread(thread, planTasks, source, { allowKeywordFallback: false });
        threadHits.push({ thread, matches });
        for (const r of matches) {
          if (!r) continue;
          const key = r.taskId || `${r.memberName || ''}:${runTimestampMs(r)}`;
          if (!seenPlan.has(key)) {
            seenPlan.add(key);
            addRun(r);
          }
        }
      }
      const unmatched = source.filter((r) => {
        if (!r) return false;
        const key = r.taskId || `${r.memberName || ''}:${runTimestampMs(r)}`;
        return !seenPlan.has(key);
      });
      for (const { thread, matches } of threadHits) {
        if (matches.length > 0) continue;
        for (const r of findRunsForPlanThread(thread, planTasks, unmatched, { allowKeywordFallback: true })) {
          const key = r.taskId || `${r.memberName || ''}:${runTimestampMs(r)}`;
          if (!seenPlan.has(key)) {
            seenPlan.add(key);
            addRun(r);
          }
        }
      }
    }
    return deduplicateRuns(include);
  }

  function svgTextWidth(str) {
    const s = String(str ?? '');
    let total = 0;
    for (const ch of s) {
      if (CJK_WIDTH_RE.test(ch)) total += 1.85;
      else if (NARROW_WIDTH_RE.test(ch)) total += 0.55;
      else if (WIDE_WIDTH_RE.test(ch)) total += 1.25;
      else total += 1.0;
    }
    return total;
  }

  function truncateSvgByWidth(str, maxUnits) {
    const s = String(str ?? '');
    const max = Number(maxUnits);
    if (!Number.isFinite(max) || max <= 0) return '';
    if (svgTextWidth(s) <= max + 1e-9) return s;
    const ell = '…';
    const ellW = svgTextWidth(ell);
    if (max < ellW) return '';
    let out = '';
    let used = 0;
    for (const ch of s) {
      const cw = svgTextWidth(ch);
      if (used + cw + ellW > max + 1e-9) break;
      out += ch;
      used += cw;
    }
    out = out.replace(/\s+$/, '');
    return `${out}${ell}`;
  }

  function clampSonarPan(v, limit = PAN_LIMIT) {
    const lim = Number(limit);
    const bound = Number.isFinite(lim) && lim >= 0 ? lim : PAN_LIMIT;
    const n = Number(v) || 0;
    return Math.max(-bound, Math.min(bound, n));
  }

  function computeLineageNodeWidth(colCount) {
    return colCount <= 2 ? 216 : colCount === 3 ? 192 : 168;
  }

  function computeBoardNodeWidth(names) {
    let maxNeeded = 168;
    const list = Array.isArray(names) ? names : [];
    for (const raw of list) {
      const needed = 28 + Math.ceil(svgTextWidth(`@${String(raw ?? '').trim()}`) * 7.4) + 16;
      if (needed > maxNeeded) maxNeeded = needed;
    }
    return Math.min(224, Math.ceil(Math.max(168, maxNeeded) / 4) * 4);
  }

  function computeBoardFlowLayout(names) {
    const list = Array.isArray(names) ? names : [];
    const nodeW = computeBoardNodeWidth(list);
    const nodeH = 44;
    const pad = 24;
    const n = list.length;
    let width;
    let height;
    const pos = new Map();
    if (n <= 8) {
      width = n <= 4 ? Math.max(720, nodeW * 3 + 160) : Math.max(820, Math.ceil(nodeW * 3.8 + 140));
      height = n <= 4 ? 420 : Math.max(460, 380 + (n - 4) * 28);
      const cx = width / 2;
      const cy = height / 2;
      const rx = Math.max(120, width / 2 - nodeW / 2 - 32);
      const ry = Math.max(100, height / 2 - nodeH / 2 - 36);
      list.forEach((name, i) => {
        const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, n);
        const px = n === 1 ? cx : cx + rx * Math.cos(angle);
        const py = n === 1 ? cy : cy + ry * Math.sin(angle);
        pos.set(name, { x: px - nodeW / 2, y: py - nodeH / 2, cx: px, cy: py });
      });
    } else {
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      const gapX = 40;
      const gapY = 24;
      width = pad * 2 + cols * nodeW + (cols - 1) * gapX;
      height = pad * 2 + rows * nodeH + (rows - 1) * gapY;
      list.forEach((name, i) => {
        const c = i % cols;
        const r = Math.floor(i / cols);
        const x = pad + c * (nodeW + gapX);
        const y = pad + r * (nodeH + gapY);
        pos.set(name, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
      });
    }
    return { nodeW, nodeH, width, height, pos };
  }

  function svgMonoWidth(text) {
    const s = String(text ?? '');
    let total = 0;
    for (const ch of s) {
      total += CJK_WIDTH_RE.test(ch) ? 1.85 : 1.0;
    }
    return total;
  }

  function truncateMonoByWidth(text, maxUnits) {
    const s = String(text ?? '');
    const max = Number(maxUnits);
    if (!Number.isFinite(max) || max <= 0) return '';
    if (svgMonoWidth(s) <= max + 1e-9) return s;
    const ell = '…';
    const ellW = 1.0;
    if (max < ellW) return '';
    let out = '';
    let used = 0;
    for (const ch of s) {
      const cw = svgMonoWidth(ch);
      if (used + cw + ellW > max + 1e-9) break;
      out += ch;
      used += cw;
    }
    out = out.replace(/\s+$/, '');
    return `${out}${ell}`;
  }

  function fitNodeTextUnits(availPx, fontKind = 'label') {
    const avail = Math.max(20, Number(availPx) || 0);
    if (fontKind === 'sub') return Math.max(4, Math.floor(avail / 6.4));
    return Math.max(4, Math.floor(avail / 7.1));
  }

  function computeSonarWhaleScale(whaleCount, hasOverflow, lod = 'standard') {
    if (whaleCount === 1 && !hasOverflow) {
      if (lod === 'compact') return 1.4;
      if (lod === 'detail') return 1.55;
      return 1.6;
    }
    return 1;
  }

  function semanticPrefixOf(memberName) {
    const raw = String(memberName || '').trim().replace(/^@+/, '');
    if (!raw) return '';
    const m1 = PREFIX_RE.exec(raw);
    if (m1) return String(m1[1] || '').toLowerCase();
    const m2 = PREFIX_FALLBACK_RE.exec(raw);
    if (m2) return String(m2[1] || '').toLowerCase();
    return '';
  }

  function prettyPrefixLabel(prefix) {
    const p = String(prefix || '').trim().toLowerCase();
    if (!p) return 'Other';
    if (/^cp\d+$/.test(p)) return `Plan B ${p.toUpperCase()}`;
    if (p === 'ui') return 'Visual Polish';
    if (p === 'detail') return 'Detail & Whales';
    if (p === 'graph') return 'Graph';
    if (p === 'board') return 'Board';
    if (p === 'model' || p === 'models') return 'Models';
    if (p === 'qa' || p === 'smoke' || p === 'test') return 'QA & Checks';
    if (p === 'backend') return 'Backend';
    if (p === 'mcp') return 'MCP';
    if (p === 'app') return 'App UI';
    if (p === 'sidebar') return 'Sidebar';
    if (p === 'release') return 'Release';
    if (p === 'doc' || p === 'docs') return 'Docs';
    if (p === 'worker' || p === 'workers') return 'Workers';
    if (p === 'fix' || p === 'fixes') return 'Fixes';
    return p.replace(/[-_]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
  }

  function normalizePodStats(list, doneOverride, totalOverride) {
    const runs = Array.isArray(list) ? list : [];
    const doneCount = runs.filter((r) => statusUpper(r?.status) === 'COMPLETED').length;
    let total =
      typeof totalOverride === 'number' && Number.isFinite(totalOverride)
        ? Math.max(0, totalOverride)
        : runs.length;
    let done =
      typeof doneOverride === 'number' && Number.isFinite(doneOverride)
        ? Math.max(0, doneOverride)
        : doneCount;
    if (total < done) total = done;
    if (done > total) done = total;
    if (total < runs.length) total = runs.length;
    if (done > total) done = total;
    return { done, total };
  }

  function makePod({ id, title, goal, runs, done, total, kind, hasSupervisor, supervisorLabel }) {
    const list = Array.isArray(runs) ? runs.filter(Boolean) : [];
    const stats = normalizePodStats(list, done, total);
    const latestTs = list.reduce((m, r) => Math.max(m, runTimestampMs(r)), 0);
    const totalTokens = list.reduce((sum, r) => sum + runTokens(r), 0);
    let supervisorFlag = Boolean(hasSupervisor);
    let supLabel = String(supervisorLabel || '').trim();
    if (!supervisorFlag) {
      const child = list.find((r) => {
        const role = String(r?.lineageRole || '').trim();
        return Boolean(role) && role.toLowerCase() !== 'direct';
      });
      if (child) {
        supervisorFlag = true;
        if (!supLabel) {
          supLabel =
            formatAgySubagentLabel(
              child.lineageLabel || child.subagentLabel || child.subagentConversationId || child.lineageRole,
            ) || 'Supervisor';
        }
      }
    }
    return {
      id: String(id || 'pod'),
      title: String(title || 'Pod'),
      goal: String(goal || ''),
      runs: list,
      done: stats.done,
      total: stats.total,
      status: clusterStatusOf(list, stats.done, stats.total),
      latestTs,
      totalTokens,
      hasSupervisor: supervisorFlag,
      supervisorLabel: supLabel,
      kind: kind || 'auto',
    };
  }

  function splitByWavesIntoPods(list, label, idPrefix, opts = {}) {
    const items = Array.isArray(list) ? list : [];
    const { waves } = splitChronologicalWaves(items, WAVE_GAP_MS);
    const extra = {
      hasSupervisor: Boolean(opts.hasSupervisor),
      supervisorLabel: opts.supervisorLabel || '',
      kind: opts.kind || 'auto',
    };
    if (waves.length <= 1) {
      const title = label || opts.fallbackTitle || 'Swarm';
      return [makePod({ id: `${idPrefix}-all`, title, goal: '', runs: items, ...extra })];
    }
    return waves.map((wave, idx) => {
      const title = label ? `${label} · W${idx + 1}` : `Wave ${idx + 1}`;
      return makePod({ id: `${idPrefix}-w${idx + 1}`, title, goal: '', runs: wave, ...extra });
    });
  }

  function subdivideLargeGroup(list, idPrefix, opts = {}) {
    const items = Array.isArray(list) ? list : [];
    if (items.length === 0) return [];
    const fallbackTitle = String(opts.fallbackTitle || '').trim() || 'Swarm';
    const rawBase = String(idPrefix || 'group');
    const baseId = (rawBase.startsWith('auto:') ? rawBase : `auto:${rawBase}`)
      .replace(/[^a-z0-9:_-]+/gi, '-')
      .toLowerCase();
    const baseMeta = {
      hasSupervisor: Boolean(opts.hasSupervisor),
      supervisorLabel: String(opts.supervisorLabel || ''),
      kind: opts.kind || 'auto',
    };
    const buckets = new Map();
    for (const r of items) {
      const prefix = semanticPrefixOf(r?.memberName);
      if (!buckets.has(prefix)) buckets.set(prefix, []);
      buckets.get(prefix).push(r);
    }
    const entries = [...buckets.entries()].map(([prefix, subList]) => ({
      prefix,
      label: prettyPrefixLabel(prefix),
      list: subList,
    }));
    if (entries.length <= 1) {
      const only = entries[0];
      const label = only && only.prefix ? only.label : '';
      return splitByWavesIntoPods(items, label, `${baseId}-all`, { ...baseMeta, fallbackTitle });
    }
    const pods = [];
    entries.forEach((entry, idx) => {
      const subId = `${baseId}-${entry.prefix || 'other'}-${idx}`;
      if (entry.list.length > 6) {
        pods.push(
          ...splitByWavesIntoPods(entry.list, entry.prefix ? entry.label : 'Other', subId, {
            ...baseMeta,
            fallbackTitle,
          }),
        );
      } else {
        pods.push(
          makePod({
            id: subId,
            title: entry.prefix ? entry.label : 'Other',
            goal: '',
            runs: entry.list,
            ...baseMeta,
          }),
        );
      }
    });
    return pods;
  }

  function buildClustersOrThreads(runs, plan, fallbackTitle) {
    const source = Array.isArray(runs) ? runs : [];
    const deduped = deduplicateRuns(source);
    const threads = Array.isArray(plan?.threads) ? plan.threads : [];
    const planTasks =
      plan?.tasks && typeof plan.tasks === 'object' && !Array.isArray(plan.tasks) ? plan.tasks : {};
    const fallback = String(fallbackTitle || plan?.title || 'Swarm').trim() || 'Swarm';
    if (threads.length > 0) {
      const clusters = [];
      const matchedRunIds = new Set();
      const threadMatchedRuns = threads.map((thread) => {
        const taskTokens = Array.isArray(thread?.tasks) ? thread.tasks : [];
        const matchedByKey = new Map();
        const doneKeys = new Set();
        for (const token of taskTokens) {
          const desc = typeof planTasks[token] === 'string' ? planTasks[token] : '';
          const matches = findRunsForThreadToken(token, desc, source);
          let best = null;
          for (const r of matches) {
            if (!r) continue;
            best = pickBetterRun(best, r);
            const runName = String(r.memberName || '').trim().replace(/^@+/, '');
            const key = runName ? `m:${runName.toLowerCase()}` : `t:${r.taskId}`;
            matchedByKey.set(key, pickBetterRun(matchedByKey.get(key), r));
            if (r.taskId) matchedRunIds.add(r.taskId);
          }
          if (best && statusUpper(best.status) === 'COMPLETED') doneKeys.add(token);
        }
        if (matchedByKey.size === 0) {
          const idMatches = findRunsForPlanThread(thread, planTasks, source, {
            allowKeywordFallback: false,
          });
          for (const r of idMatches) {
            if (!r) continue;
            const runName = String(r.memberName || '').trim().replace(/^@+/, '');
            const key = runName ? `m:${runName.toLowerCase()}` : `t:${r.taskId}`;
            matchedByKey.set(key, pickBetterRun(matchedByKey.get(key), r));
            if (r.taskId) matchedRunIds.add(r.taskId);
          }
        }
        return { thread, taskTokens, matchedByKey, doneKeys };
      });
      // Pass 2: keyword fallback only for threads still empty, searching unmatched runs
      for (const entry of threadMatchedRuns) {
        if (entry.matchedByKey.size > 0) continue;
        const unmatchedPool = source.filter((r) => r && !matchedRunIds.has(r.taskId));
        const fallbackMatches = findRunsForPlanThread(entry.thread, planTasks, unmatchedPool, {
          allowKeywordFallback: true,
        });
        for (const r of fallbackMatches) {
          if (!r) continue;
          const runName = String(r.memberName || '').trim().replace(/^@+/, '');
          const key = runName ? `m:${runName.toLowerCase()}` : `t:${r.taskId}`;
          entry.matchedByKey.set(key, pickBetterRun(entry.matchedByKey.get(key), r));
          if (r.taskId) matchedRunIds.add(r.taskId);
        }
      }
      threadMatchedRuns.forEach(({ thread, taskTokens, matchedByKey, doneKeys }, tIdx) => {
        const clusterRuns = [...matchedByKey.values()];
        const computedDone =
          doneKeys.size > 0
            ? doneKeys.size
            : clusterRuns.filter((r) => statusUpper(r?.status) === 'COMPLETED').length;
        const total = Math.max(taskTokens.length, clusterRuns.length);
        clusters.push(
          makePod({
            id: thread.id || `plan:thread-${tIdx}`,
            title: thread.title || thread.id || `Thread ${tIdx + 1}`,
            goal: thread.goal || '',
            runs: clusterRuns,
            done: Math.min(computedDone, total),
            total,
            kind: 'plan',
          }),
        );
      });
      const unmatched = deduped.filter((r) => !matchedRunIds.has(r.taskId));
      if (unmatched.length > 0 && clusters.length > 0) {
        if (unmatched.length > 6) {
          const subs = subdivideLargeGroup(unmatched, 'plan-other', { fallbackTitle: 'Other Runs' });
          for (const p of subs) clusters.push(p);
        } else {
          clusters.push(
            makePod({
              id: 'auto:other',
              title: 'Other Runs',
              goal: '',
              runs: unmatched,
              kind: 'auto',
            }),
          );
        }
      }
      if (clusters.length > 0) return clusters;
    }
    if (deduped.length === 0) return [];

    const lineageGroups = new Map();
    for (const r of deduped) {
      const role = String(r.lineageRole || '').trim();
      const isChild = Boolean(role) && role.toLowerCase() !== 'direct';
      const label = isChild
        ? formatAgySubagentLabel(
            r.lineageLabel || r.subagentLabel || r.subagentConversationId || r.lineageRole,
          ) || 'Supervisor'
        : 'Direct';
      if (!lineageGroups.has(label)) lineageGroups.set(label, { label, isChild, runs: [] });
      lineageGroups.get(label).runs.push(r);
    }

    if (lineageGroups.size >= 2) {
      const pods = [];
      let idx = 0;
      for (const group of lineageGroups.values()) {
        idx += 1;
        const isDirect = group.label === 'Direct' || !group.isChild;
        if (group.runs.length > 6) {
          pods.push(
            ...subdivideLargeGroup(group.runs, isDirect ? 'lineage-direct' : `lineage-sup-${idx}`, {
              fallbackTitle: isDirect ? 'Direct Workers' : group.label,
              hasSupervisor: !isDirect,
              supervisorLabel: isDirect ? '' : group.label,
            }),
          );
        } else {
          pods.push(
            makePod({
              id: `auto:lineage-${idx}-${isDirect ? 'direct' : 'sup'}`,
              title: isDirect ? 'Direct Workers' : group.label,
              goal: '',
              runs: group.runs,
              kind: 'auto',
              hasSupervisor: !isDirect,
              supervisorLabel: isDirect ? '' : group.label,
            }),
          );
        }
      }
      if (pods.length > 0) return pods;
    }

    const onlyGroup = [...lineageGroups.values()][0];
    if (onlyGroup) {
      const isDirect = onlyGroup.label === 'Direct' || !onlyGroup.isChild;
      if (onlyGroup.runs.length > 6 || isDirect) {
        return subdivideLargeGroup(onlyGroup.runs, isDirect ? 'direct' : 'supervisor', {
          fallbackTitle: isDirect ? fallback : onlyGroup.label,
          hasSupervisor: !isDirect,
          supervisorLabel: isDirect ? '' : onlyGroup.label,
        });
      }
      return [
        makePod({
          id: 'auto:supervisor-all',
          title: onlyGroup.label,
          goal: '',
          runs: onlyGroup.runs,
          kind: 'auto',
          hasSupervisor: true,
          supervisorLabel: onlyGroup.label,
        }),
      ];
    }
    return [makePod({ id: 'auto:all', title: fallback, goal: '', runs: deduped, kind: 'auto' })];
  }

  function classifyPodRing(pod, latestNonActiveWaveTs, opts = {}) {
    const options = opts || {};
    const scope = options.scope === 'all' ? 'all' : 'latest';
    const runs = Array.isArray(pod?.runs) ? pod.runs : [];
    if (runs.some((r) => isActiveRunStatus(r?.status))) return 'active';
    const refTs = Number(latestNonActiveWaveTs) || 0;
    const podTs =
      Number(pod?.latestTs) > 0
        ? Number(pod.latestTs)
        : runs.reduce((m, r) => Math.max(m, runTimestampMs(r)), 0);
    if (pod?.hasSupervisor && refTs > 0 && podTs > 0 && podTs < refTs) return 'archive';
    if (scope === 'all' && refTs > 0 && podTs > 0 && refTs - podTs > WAVE_GAP_MS) return 'archive';
    const podStatus = statusUpper(pod?.status);
    const hasFailedRun = runs.some((r) => FAILED_STATUSES.has(statusUpper(r?.status)));
    const done = Number.isFinite(Number(pod?.done)) ? Number(pod.done) : 0;
    const total = Math.max(Number.isFinite(Number(pod?.total)) ? Number(pod.total) : runs.length, runs.length);
    const unresolvedFailure = podStatus === 'FAILED' || podStatus === 'CANCELLED' || (hasFailedRun && done < total);
    if (unresolvedFailure && refTs > 0 && podTs > 0 && podTs < refTs) return 'archive';
    return 'recent';
  }

  function podRunSortPriority(status) {
    const s = statusUpper(status);
    if (WAITING_PRIORITY_STATUSES.has(s) || s === 'INTERRUPTED') return 0;
    if (s === 'RUNNING' || s === 'IN_PROGRESS') return 1;
    if (s === 'FAILED' || s === 'CANCELLED') return 2;
    return 3;
  }

  function sortRunsForPod(runs) {
    return (Array.isArray(runs) ? runs : [])
      .filter(Boolean)
      .map((r, idx) => ({ r, idx }))
      .sort((a, b) => {
        const pa = podRunSortPriority(a.r?.status);
        const pb = podRunSortPriority(b.r?.status);
        if (pa !== pb) return pa - pb;
        const ta = runTimestampMs(a.r);
        const tb = runTimestampMs(b.r);
        if (tb !== ta) return tb - ta;
        return a.idx - b.idx;
      })
      .map((x) => x.r);
  }

  function podPriority(pod) {
    const runs = Array.isArray(pod?.runs) ? pod.runs : [];
    let priority = 3;
    for (const r of runs) {
      const s = statusUpper(r?.status);
      if (WAITING_PRIORITY_STATUSES.has(s)) {
        priority = 0;
        break;
      }
      if (s === 'RUNNING' || s === 'IN_PROGRESS') {
        if (priority > 1) priority = 1;
      } else if (s === 'FAILED' || s === 'CANCELLED' || s === 'INTERRUPTED') {
        if (priority > 2) priority = 2;
      }
    }
    if (priority === 3) {
      const st = String(pod?.status || '').toLowerCase();
      if (st === 'waiting') priority = 0;
      else if (st === 'running') priority = 1;
      else if (st === 'failed') priority = 2;
    }
    return priority;
  }

  function makeOverflowPod(ring, rest, isArchiveBucket) {
    const folded = Array.isArray(rest) ? rest : [];
    const runs = folded.flatMap((p) => (Array.isArray(p.runs) ? p.runs : []));
    const done = folded.reduce((sum, p) => sum + (Number(p.done) || 0), 0);
    const total = folded.reduce(
      (sum, p) => sum + Math.max(Number(p.total) || 0, Array.isArray(p.runs) ? p.runs.length : 0),
      0,
    );
    const totalTokens = folded.reduce((sum, p) => sum + (Number(p.totalTokens) || 0), 0);
    const latestTs = folded.reduce((m, p) => Math.max(m, Number(p.latestTs) || 0), 0);
    const count = folded.length;
    const title = isArchiveBucket ? `+${count} archived` : `+${count} more`;
    const hasSupervisor = folded.some((p) => p.hasSupervisor);
    const supervisorLabel = (folded.find((p) => p.hasSupervisor)?.supervisorLabel) || '';
    const totalSafe = Math.max(total, done);
    return {
      id: isArchiveBucket ? 'overflow:archive' : `overflow:${ring}`,
      title,
      goal: '',
      runs,
      done: Math.min(done, totalSafe),
      total: totalSafe,
      status: clusterStatusOf(runs, done, totalSafe),
      latestTs,
      totalTokens,
      hasSupervisor,
      supervisorLabel,
      kind: 'auto',
      isOverflow: true,
      isArchiveBucket: Boolean(isArchiveBucket),
      count,
      overflowPods: folded,
      ring,
      r: OVERFLOW_R,
    };
  }

  function layoutSonarPods(pods, opts = {}) {
    const options = opts || {};
    const scope = options.scope === 'all' ? 'all' : 'latest';
    const expandArchive = Boolean(options.expandArchive);
    const maxPerRing = Math.max(1, Number(options.maxPerRing) || 6);
    const archiveVisibleCap = Math.max(1, Number(options.archiveVisibleCap) || 4);
    const inputPods = Array.isArray(pods) ? pods.filter(Boolean) : [];
    let computedLatest = 0;
    for (const p of inputPods) {
      const runs = Array.isArray(p.runs) ? p.runs : [];
      if (runs.some((r) => isActiveRunStatus(r?.status))) continue;
      const ts =
        Number(p.latestTs) > 0
          ? Number(p.latestTs)
          : runs.reduce((m, r) => Math.max(m, runTimestampMs(r)), 0);
      if (ts > computedLatest) computedLatest = ts;
    }
    const latestNonActiveWaveTs = Number(options.latestNonActiveWaveTs) || computedLatest;
    const buckets = { active: [], recent: [], archive: [] };
    for (const pod of inputPods) {
      const sortedRuns = sortRunsForPod(pod.runs);
      const computedDone = sortedRuns.filter((r) => statusUpper(r?.status) === 'COMPLETED').length;
      const parsedDone = Number(pod.done);
      const parsedTotal = Number(pod.total);
      const doneBase = Number.isFinite(parsedDone) ? Math.max(0, parsedDone) : computedDone;
      const totalBase = Number.isFinite(parsedTotal) ? Math.max(0, parsedTotal) : sortedRuns.length;
      const total = Math.max(totalBase, sortedRuns.length, doneBase);
      const done = Math.max(0, Math.min(doneBase, total));
      const computedLatestTs = sortedRuns.reduce((m, r) => Math.max(m, runTimestampMs(r)), 0);
      const latestTs = Number(pod.latestTs) > 0 ? Number(pod.latestTs) : computedLatestTs;
      const computedTokens = sortedRuns.reduce((sum, r) => sum + runTokens(r), 0);
      const totalTokens =
        Number.isFinite(Number(pod.totalTokens)) && Number(pod.totalTokens) >= 0
          ? Number(pod.totalTokens)
          : computedTokens;
      let hasSupervisor = Boolean(pod.hasSupervisor);
      let supervisorLabel = String(pod.supervisorLabel || '').trim();
      if (!hasSupervisor) {
        const child = sortedRuns.find((r) => {
          const role = String(r?.lineageRole || '').trim();
          return Boolean(role) && role.toLowerCase() !== 'direct';
        });
        if (child) {
          hasSupervisor = true;
          if (!supervisorLabel) {
            supervisorLabel =
              formatAgySubagentLabel(
                child.lineageLabel || child.subagentLabel || child.subagentConversationId || child.lineageRole,
              ) || 'Supervisor';
          }
        }
      }
      const enriched = {
        ...pod,
        runs: sortedRuns,
        done,
        total,
        latestTs,
        totalTokens,
        status: pod.status || clusterStatusOf(sortedRuns, done, total),
        hasSupervisor,
        supervisorLabel,
        kind: pod.kind || 'auto',
      };
      const ring = classifyPodRing(enriched, latestNonActiveWaveTs, { scope });
      enriched.ring = ring;
      buckets[ring].push(enriched);
    }
    const sortPods = (list) =>
      list.slice().sort((a, b) => {
        const pa = podPriority(a);
        const pb = podPriority(b);
        if (pa !== pb) return pa - pb;
        const ta = Number(a.latestTs) || 0;
        const tb = Number(b.latestTs) || 0;
        if (tb !== ta) return tb - ta;
        return String(a.id || '').localeCompare(String(b.id || ''));
      });
    buckets.active = sortPods(buckets.active);
    buckets.recent = sortPods(buckets.recent);
    buckets.archive = sortPods(buckets.archive);

    const finalizeRing = (ring) => {
      const list = buckets[ring];
      if (list.length === 0) return [];
      if (ring === 'archive' && scope === 'all' && !expandArchive && list.length > archiveVisibleCap) {
        const visibleCount = Math.max(0, archiveVisibleCap - 1);
        const visible = list.slice(0, visibleCount);
        const rest = list.slice(visibleCount);
        visible.push(makeOverflowPod('archive', rest, true));
        return visible;
      }
      if (list.length > maxPerRing) {
        const visibleCount = Math.max(0, maxPerRing - 1);
        const visible = list.slice(0, visibleCount);
        const rest = list.slice(visibleCount);
        visible.push(makeOverflowPod(ring, rest, false));
        return visible;
      }
      return list.slice();
    };

    function ringAnglesForCount(baseDeg, count) {
      if (count === 1) return [baseDeg];
      if (count === 2) return [baseDeg, baseDeg + 180];
      return Array.from({ length: count }, (_, i) => baseDeg + (i * 360) / count);
    }

    function boxesOverlap(a, b) {
      return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
    }

    function circleOverlapsBox(cx, cy, cr, box) {
      const nearestX = Math.max(box.x1, Math.min(cx, box.x2));
      const nearestY = Math.max(box.y1, Math.min(cy, box.y2));
      return Math.hypot(cx - nearestX, cy - nearestY) < cr;
    }

    function pickNonCollidingBaseAngle(ring, count, entries, placedNodes) {
      const defaultBase = RING_BASE_ANGLES[ring];
      if (!placedNodes.length || count <= 0) return defaultBase;
      const ringRadius = SONAR_RINGS[ring];
      const halfSpan = Math.round(360 / Math.max(count, 1) / 2);
      const deltas = [0];
      for (let step = 3; step <= halfSpan; step += 3) {
        deltas.push(step, -step);
      }

      const scoreBase = (baseDeg) => {
        const angles = ringAnglesForCount(baseDeg, count);
        if (count === 2) {
          for (const deg of angles) {
            const rad = (deg * Math.PI) / 180;
            if (Math.abs(Math.cos(rad)) < 0.38) return -1e9;
          }
        }
        let minScore = Infinity;
        for (let i = 0; i < count; i += 1) {
          const pod = entries[i];
          const r = pod.isOverflow ? OVERFLOW_R : POD_RADII[ring];
          const rad = (angles[i] * Math.PI) / 180;
          const x = ringRadius * Math.cos(rad);
          const y = ringRadius * Math.sin(rad);
          const pillA = pod.isOverflow
            ? null
            : { x1: x - 48, x2: x + 48, y1: y + r - 12, y2: y + r + 5 };
          for (const q of placedNodes) {
            let clearance = Math.hypot(x - q.x, y - q.y) - (r + q.r + 14);
            const pillB = q.isOverflow
              ? null
              : { x1: q.x - 48, x2: q.x + 48, y1: q.y + q.r - 12, y2: q.y + q.r + 5 };
            if (pillA && pillB && boxesOverlap(pillA, pillB)) {
              clearance -= 40;
            }
            if (pillA && circleOverlapsBox(q.x, q.y, q.r + 2, pillA)) {
              clearance -= 40;
            }
            if (pillB && circleOverlapsBox(x, y, r + 2, pillB)) {
              clearance -= 40;
            }
            if (clearance < minScore) minScore = clearance;
          }
        }
        return minScore;
      };

      const defaultScore = scoreBase(defaultBase);
      if (defaultScore >= 0) return defaultBase;

      let bestBase = defaultBase;
      let bestScore = defaultScore;
      let bestAbs = 0;
      for (const d of deltas) {
        const cand = defaultBase + d;
        const sc = scoreBase(cand);
        const absD = Math.abs(d);
        if (sc > bestScore + 1e-6 || (Math.abs(sc - bestScore) <= 1e-6 && absD < bestAbs)) {
          bestScore = sc;
          bestBase = cand;
          bestAbs = absD;
        }
      }
      return bestBase;
    }

    const nodes = [];
    const rings = { active: [], recent: [], archive: [] };
    for (const ring of ['active', 'recent', 'archive']) {
      const entries = finalizeRing(ring);
      const ringRadius = SONAR_RINGS[ring];
      const n = entries.length;
      const baseDeg =
        ring === 'active'
          ? RING_BASE_ANGLES[ring]
          : pickNonCollidingBaseAngle(ring, n, entries, nodes);
      const angles = ringAnglesForCount(baseDeg, n);
      const ringNodes = entries.map((pod, i) => {
        const angleDeg = angles[i];
        const angleRad = (angleDeg * Math.PI) / 180;
        const r = pod.isOverflow ? OVERFLOW_R : POD_RADII[ring];
        const x = ringRadius * Math.cos(angleRad);
        const y = ringRadius * Math.sin(angleRad);
        const sortedRuns = pod.isOverflow ? pod.runs : sortRunsForPod(pod.runs);
        const node = {
          ...pod,
          runs: sortedRuns,
          ring,
          ringR: ringRadius,
          ringRadius,
          angleDeg,
          angleRad,
          r,
          podR: r,
          x,
          y,
          visibleRuns: pod.isOverflow ? [] : sortedRuns.slice(0, 3),
          overflowWhales: pod.isOverflow ? 0 : Math.max(0, sortedRuns.length - 3),
        };
        return node;
      });
      try {
        Object.defineProperty(ringNodes, 'key', { value: ring, enumerable: false });
        Object.defineProperty(ringNodes, 'r', { value: ringRadius, enumerable: false });
        Object.defineProperty(ringNodes, 'radius', { value: ringRadius, enumerable: false });
      } catch {}
      rings[ring] = ringNodes;
      for (const node of ringNodes) nodes.push(node);
    }

    let minX = -BOSS_R;
    let maxX = BOSS_R;
    let minY = -BOSS_R;
    let maxY = BOSS_R;
    for (const node of nodes) {
      const padX = node.r + 4;
      const padTop = node.r + 4;
      const padBottom = node.r + 16;
      minX = Math.min(minX, node.x - padX);
      maxX = Math.max(maxX, node.x + padX);
      minY = Math.min(minY, node.y - padTop);
      maxY = Math.max(maxY, node.y + padBottom);
    }
    let bossDone = 0;
    let bossTotal = 0;
    for (const p of inputPods) {
      const runs = Array.isArray(p.runs) ? p.runs : [];
      const computedDone = runs.filter((r) => statusUpper(r?.status) === 'COMPLETED').length;
      const parsedDone = Number(p.done);
      const parsedTotal = Number(p.total);
      const done = Number.isFinite(parsedDone) ? Math.max(0, parsedDone) : computedDone;
      const total = Math.max(
        Number.isFinite(parsedTotal) ? Math.max(0, parsedTotal) : runs.length,
        runs.length,
        done,
      );
      bossDone += Math.min(done, total);
      bossTotal += total;
    }
    if (bossTotal < bossDone) bossTotal = bossDone;
    const totalRuns = inputPods.reduce(
      (sum, p) => sum + (Array.isArray(p.runs) ? p.runs.length : 0),
      0,
    );
    const bounds = {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
    return {
      nodes,
      rings,
      boss: { x: 0, y: 0, r: BOSS_R, done: bossDone, total: bossTotal },
      bounds,
      activeCount: buckets.active.length,
      podCount: inputPods.length,
      totalRuns,
      latestNonActiveWaveTs,
      scope,
      expandArchive,
    };
  }

  function clampSonarZoom(z) {
    return Math.max(0.6, Math.min(2.6, Number(z) || 1));
  }

  function clampInspectorHeight(targetPx, stageHeight) {
    const minH = 116;
    const h = Number(stageHeight) > 0 ? Number(stageHeight) : 540;
    const halfMax = Math.max(248, Math.round(h * 0.54));
    const capH = Math.min(halfMax, Math.max(minH, Math.round(h - 64)));
    const raw = Number.isFinite(Number(targetPx)) && Number(targetPx) > 0 ? Number(targetPx) : 248;
    return Math.max(minH, Math.min(capH, Math.round(raw)));
  }

  function getSonarLod(zoom) {
    const z = Number.isFinite(Number(zoom)) ? Number(zoom) : 1;
    if (z < 0.88) return 'compact';
    if (z >= 1.45) return 'detail';
    return 'standard';
  }

  function computeFitViewBox(layout, pad = 28) {
    const p = Number.isFinite(Number(pad)) ? Math.max(0, Number(pad)) : 28;
    const l = layout || {};
    const scopeAll = l.scope === 'all' || l.isAll === true;
    let extent = BOSS_R;
    if (scopeAll) extent = Math.max(extent, DIAL_R);
    const nodes = Array.isArray(l.nodes) ? l.nodes : [];
    for (const node of nodes) {
      if (!node) continue;
      const r = Number(node.r) || 0;
      const x = Number(node.x) || 0;
      const y = Number(node.y) || 0;
      extent = Math.max(extent, Math.abs(x) + r + 12, Math.abs(y) + r + 18);
    }
    const rings = l.rings || {};
    for (const key of ['active', 'recent', 'archive']) {
      const list = Array.isArray(rings[key]) ? rings[key] : [];
      if (!list.length) continue;
      if (key === 'archive') {
        extent = Math.max(extent, DIAL_R);
      } else {
        const podR = key === 'active' ? POD_RADII.active : POD_RADII.recent;
        extent = Math.max(extent, SONAR_RINGS[key] + podR + 12);
      }
    }
    const half = Math.ceil(extent + p);
    const size = half * 2;
    return {
      x: -half,
      y: -half,
      width: size,
      height: size,
      minX: -half,
      minY: -half,
      maxX: half,
      maxY: half,
      viewBox: `${-half} ${-half} ${size} ${size}`,
    };
  }

  function computeLineageSwimlaneLayout(pods, opts = {}) {
    const LANE_HEAD_H = 30;
    const LANE_PAD_BOTTOM = 16;
    const CARD_H = 48;
    const TOP_PAD = 44;
    const BOTTOM_PAD = 18;

    const inputPods = Array.isArray(pods) ? pods.filter(Boolean) : [];
    const podCount = inputPods.length;
    const columns = podCount <= 4 ? 1 : podCount <= 10 ? 2 : 3;

    const VIEW_W = columns === 1 ? 680 : columns === 2 ? 1156 : 1468;
    const BOSS_R = columns === 3 ? 36 : 38;
    const BOSS_CX = columns === 1 ? 64 : columns === 2 ? 578 : 734;
    const BOSS_CY_FIXED = columns === 3 ? 62 : 0;
    const LANE_W = columns === 1 ? 512 : columns === 2 ? 468 : 436;
    const CARD_W = columns === 1 ? 192 : columns === 2 ? 186 : 180;
    const CARD_GAP_X = columns === 1 ? 72 : columns === 2 ? 48 : 36;
    const CARD_GAP_Y = columns === 1 ? 14 : 12;
    const LANE_GAP = columns === 1 ? 16 : 14;
    const CARD_PAD_X = columns === 1 ? 28 : columns === 2 ? 24 : 20;
    const SOLO_CARD_OFFSET = Math.round((LANE_W - CARD_W) / 2) === 160 ? 112 : Math.round((LANE_W - CARD_W) / 2);

    const COL_CONFIG =
      columns === 1
        ? [{ laneX: 148, side: 'right', gutterX: 132 }]
        : columns === 2
          ? [
              { laneX: 668, side: 'right', gutterX: 652 },
              { laneX: 20, side: 'left', gutterX: 504 },
            ]
          : [
              { laneX: 48, side: 'down', gutterX: 32 },
              { laneX: 530, side: 'down', gutterX: 514 },
              { laneX: 1012, side: 'down', gutterX: 996 },
            ];
    const LANES_TOP = columns === 3 ? 134 : TOP_PAD;
    const colY = COL_CONFIG.map(() => LANES_TOP);
    const hasPlanThreads = Array.isArray(opts?.plan?.threads) && opts.plan.threads.length > 0;
    const planOrderMap = new Map();
    if (hasPlanThreads) {
      opts.plan.threads.forEach((t, idx) => {
        if (t?.id) planOrderMap.set(String(t.id), idx);
      });
    }

    const runChronTs = (r) => {
      if (!r) return 0;
      return Date.parse(r.createdAt || r.startedAt || r.updatedAt || r.finishedAt || '') || 0;
    };

    const podSortRank = (p) => {
      const runs = Array.isArray(p?.runs) ? p.runs : [];
      if (runs.some((r) => WAITING_PRIORITY_STATUSES.has(statusUpper(r?.status)))) return 0;
      if (runs.some((r) => isActiveRunStatus(r?.status))) return 1;
      const st = String(p?.status || '').toLowerCase();
      if (st === 'waiting') return 0;
      if (st === 'running') return 1;
      if (st === 'done' || (Number(p?.total) > 0 && Number(p?.done) >= Number(p?.total))) return 2;
      if (st === 'failed' || runs.some((r) => FAILED_STATUSES.has(statusUpper(r?.status)))) return 3;
      return 4;
    };

    const orderedPods = inputPods
      .map((pod, idx) => ({ pod, idx }))
      .sort((a, b) => {
        const aIsPlan = a.pod.kind === 'plan' || planOrderMap.has(String(a.pod.id));
        const bIsPlan = b.pod.kind === 'plan' || planOrderMap.has(String(b.pod.id));
        if (hasPlanThreads) {
          if (aIsPlan && bIsPlan) {
            const oa = planOrderMap.has(String(a.pod.id)) ? planOrderMap.get(String(a.pod.id)) : 9999 + a.idx;
            const ob = planOrderMap.has(String(b.pod.id)) ? planOrderMap.get(String(b.pod.id)) : 9999 + b.idx;
            if (oa !== ob) return oa - ob;
          } else if (aIsPlan !== bIsPlan) {
            return aIsPlan ? -1 : 1;
          }
        }
        const ra = podSortRank(a.pod);
        const rb = podSortRank(b.pod);
        if (ra !== rb) return ra - rb;
        const ta = Number(a.pod.latestTs) || 0;
        const tb = Number(b.pod.latestTs) || 0;
        if (tb !== ta) return tb - ta;
        return a.idx - b.idx;
      })
      .map((x) => x.pod);

    const cardStatusDisplay = (status) => {
      const s = statusUpper(status);
      if (s === 'RUNNING' || s === 'IN_PROGRESS') return { text: '• Running', tone: 'running' };
      if (s === 'NEEDS_ASSISTANCE') return { text: '• Needs help', tone: 'help' };
      if (WAITING_PRIORITY_STATUSES.has(s) || s === 'INTERRUPTED') {
        return { text: '• Waiting', tone: 'waiting' };
      }
      if (s === 'COMPLETED') return { text: '✓ Done', tone: 'done' };
      if (s === 'FAILED' || s === 'CANCELLED') return { text: '✕ Failed', tone: 'failed' };
      return { text: '• Pending', tone: 'pending' };
    };

    const planTasksMap =
      opts?.plan?.tasks && typeof opts.plan.tasks === 'object' && !Array.isArray(opts.plan.tasks)
        ? opts.plan.tasks
        : {};

    const lanes = [];
    let totalDone = 0;
    let totalCount = 0;

    orderedPods.forEach((pod, pIdx) => {
      const podRuns = Array.isArray(pod.runs) ? pod.runs.filter(Boolean) : [];
      const threadDef =
        hasPlanThreads && pod.id
          ? opts.plan.threads.find((t) => String(t?.id) === String(pod.id)) || null
          : null;
      const taskTokens = Array.isArray(threadDef?.tasks) ? threadDef.tasks : [];

      const orderedRuns = podRuns
        .map((r, rIdx) => {
          let planPos = 9999;
          if (taskTokens.length > 0) {
            const matchedIdx = taskTokens.findIndex((tok) => {
              const desc = typeof planTasksMap[tok] === 'string' ? planTasksMap[tok] : '';
              return findRunsForThreadToken(tok, desc, [r]).length > 0;
            });
            if (matchedIdx >= 0) planPos = matchedIdx;
          }
          return { r, planPos, ts: runChronTs(r), rIdx };
        })
        .sort((a, b) => {
          if (a.planPos !== b.planPos) return a.planPos - b.planPos;
          if (a.ts !== b.ts) return a.ts - b.ts;
          return a.rIdx - b.rIdx;
        })
        .map((x) => x.r);

      const entries = [];
      for (const r of orderedRuns) {
        const cleanName = String(r.memberName || '').trim().replace(/^@+/, '') || 'worker';
        const disp = cardStatusDisplay(r.status);
        entries.push({
          id: `run:${r.taskId || cleanName}:${entries.length}`,
          taskId: r.taskId || '',
          name: cleanName,
          label: `@${cleanName}`,
          role: String(r.role || '').trim(),
          kind: 'executor',
          lineageRole: String(r.lineageRole || '').trim(),
          status: r.status || '',
          statusText: disp.text,
          statusTone: disp.tone,
          provider: String(r.provider || '').trim(),
          model: String(r.model || '').trim(),
          reasoningEffort: String(r.reasoningEffort || '').trim(),
          durationMs: r.durationMs,
          isSubagent: false,
          isPlaceholder: false,
          parentTaskId: '',
        });
        const subs = (Array.isArray(r.members) ? r.members : []).filter(
          (m) => m && String(m.kind || '').toLowerCase() === 'subagent',
        );
        for (const sm of subs) {
          const sName = String(sm.name || '').trim().replace(/^@+/, '') || 'subagent';
          const sDisp = cardStatusDisplay(sm.status);
          entries.push({
            id: `sub:${r.taskId || cleanName}:${sm.id || sm.sessionId || sName}:${entries.length}`,
            taskId: r.taskId || '',
            name: sName,
            label: `@${sName}`,
            role: 'DSH Subagent',
            kind: 'subagent',
            lineageRole: 'subagent',
            status: sm.status || '',
            statusText: sDisp.text,
            statusTone: sDisp.tone,
            provider: '',
            model: String(sm.model || '').trim(),
            reasoningEffort: '',
            durationMs: undefined,
            isSubagent: true,
            isPlaceholder: false,
            parentTaskId: r.taskId || '',
          });
        }
      }

      const computedDone = podRuns.filter((r) => statusUpper(r?.status) === 'COMPLETED').length;
      const done = Number.isFinite(Number(pod.done)) ? Math.max(0, Number(pod.done)) : computedDone;
      const total = Math.max(
        Number.isFinite(Number(pod.total)) ? Math.max(0, Number(pod.total)) : podRuns.length,
        podRuns.length,
        done,
      );
      totalDone += Math.min(done, total);
      totalCount += total;

      if (entries.length === 0) {
        const plannedCount = total || 1;
        entries.push({
          id: `placeholder:${pod.id || pIdx}`,
          taskId: '',
          name: 'pending',
          label: 'Pending',
          role: '',
          kind: 'executor',
          lineageRole: '',
          status: 'PENDING',
          statusText: `${plannedCount} planned`,
          statusTone: 'pending',
          provider: '',
          model: '',
          reasoningEffort: '',
          durationMs: undefined,
          isSubagent: false,
          isPlaceholder: true,
          parentTaskId: '',
        });
      }

      const rowsCount = Math.ceil(entries.length / 2);
      const laneH = LANE_HEAD_H + rowsCount * CARD_H + (rowsCount - 1) * CARD_GAP_Y + LANE_PAD_BOTTOM;
      let colIdx = 0;
      for (let ci = 1; ci < colY.length; ci += 1) {
        if (colY[ci] < colY[colIdx]) colIdx = ci;
      }
      const colCfg = COL_CONFIG[colIdx];
      const laneX = colCfg.laneX;
      const laneY = colY[colIdx];
      const cards = [];
      for (let i = 0; i < entries.length; i += 1) {
        const row = Math.floor(i / 2);
        const col = i % 2;
        const rowLen = Math.min(2, entries.length - row * 2);
        const x =
          rowLen === 1
            ? laneX + SOLO_CARD_OFFSET
            : laneX + CARD_PAD_X + col * (CARD_W + CARD_GAP_X);
        const y = laneY + LANE_HEAD_H + row * (CARD_H + CARD_GAP_Y);
        cards.push({ ...entries[i], x, y, w: CARD_W, h: CARD_H, row, col });
      }

      const innerLinks = [];
      for (let r = 0; r < rowsCount; r += 1) {
        const rowCards = cards.filter((c) => c.row === r);
        if (rowCards.length === 2) {
          const [c0, c1] = rowCards;
          innerLinks.push({
            type: 'row',
            x1: c0.x + CARD_W,
            y1: c0.y + CARD_H / 2,
            x2: c1.x,
            y2: c1.y + CARD_H / 2,
          });
        }
        if (r < rowsCount - 1) {
          const prev = rowCards[rowCards.length - 1];
          const next = cards.find((c) => c.row === r + 1);
          if (prev && next) {
            const px = prev.x + CARD_W / 2;
            const nx = next.x + CARD_W / 2;
            const midY = prev.y + CARD_H + CARD_GAP_Y / 2;
            innerLinks.push({
              type: 'wrap',
              d: `M${Math.round(px)} ${prev.y + CARD_H} L${Math.round(px)} ${Math.round(midY)} L${Math.round(nx)} ${Math.round(midY)} L${Math.round(nx)} ${next.y}`,
            });
          }
        }
      }

      const wtBranch = podRuns
        .map((r) => String(r?.worktree?.branch || '').trim())
        .find(Boolean);
      const hasWaiting = podRuns.some((r) =>
        WAITING_PRIORITY_STATUSES.has(statusUpper(r?.status)) || statusUpper(r?.status) === 'INTERRUPTED',
      );
      const hasRunning = podRuns.some((r) =>
        ['RUNNING', 'IN_PROGRESS'].includes(statusUpper(r?.status)),
      );
      const hasFailed = podRuns.some((r) => FAILED_STATUSES.has(statusUpper(r?.status)));
      const matchesVerify = /qa|verif|audit|sec|test/i.test(
        [pod.title, ...podRuns.map((r) => `${r.memberName || ''} ${r.role || ''}`)].join(' '),
      );

      let rightBadgeText;
      let rightBadgeTone;
      if (wtBranch) {
        const shortBranch = wtBranch.replace(/^refs\/heads\//, '').replace(/^agy-dsh\//, '');
        rightBadgeText = truncateMonoByWidth(`wt:${shortBranch}`, 22);
        rightBadgeTone = 'worktree';
      } else if (hasWaiting) {
        rightBadgeText = 'needs attention';
        rightBadgeTone = 'waiting';
      } else if (hasRunning) {
        rightBadgeText = 'active thread';
        rightBadgeTone = 'active';
      } else if (total > 0 && done >= total) {
        rightBadgeText = `${done}/${total} ${matchesVerify ? 'verified' : 'done'}`;
        rightBadgeTone = 'done';
      } else if (hasFailed) {
        rightBadgeText = 'failed';
        rightBadgeTone = 'failed';
      } else {
        rightBadgeText = `${done}/${total} pending`;
        rightBadgeTone = 'muted';
      }

      const laneStatus = hasWaiting
        ? 'waiting'
        : hasRunning
          ? 'active'
          : total > 0 && done >= total
            ? 'done'
            : hasFailed
              ? 'failed'
              : 'pending';

      lanes.push({
        id: String(pod.id || `lane-${pIdx}`),
        title: String(pod.title || 'Thread'),
        status: laneStatus,
        done: Math.min(done, total),
        total,
        x: laneX,
        y: laneY,
        w: LANE_W,
        h: laneH,
        colIdx,
        side: colCfg.side,
        gutterX: colCfg.gutterX,
        rightBadgeText,
        rightBadgeTone,
        cards,
        innerLinks,
        bossCurve: null,
      });

      colY[colIdx] += laneH + LANE_GAP;
    });

    const stackTop = lanes.length > 0 ? Math.min(...lanes.map((l) => l.y)) : LANES_TOP;
    const stackBottom = lanes.length > 0 ? Math.max(...lanes.map((l) => l.y + l.h)) : LANES_TOP + 120;
    const bossCy =
      columns === 3
        ? BOSS_CY_FIXED
        : Math.max(TOP_PAD + BOSS_R + 12, Math.round((stackTop + stackBottom) / 2));
    const pillLabel = `Boss · ${totalDone}/${totalCount}`;
    const pillW = Math.max(66, Math.ceil(svgTextWidth(pillLabel) * 6.2) + 18);

    for (const lane of lanes) {
      const firstCard = lane.cards[0];
      const tone =
        lane.status === 'active'
          ? 'active'
          : lane.status === 'waiting'
            ? 'waiting'
            : lane.status === 'failed'
              ? 'failed'
              : 'done';
      if (columns === 3) {
        const sx = BOSS_CX;
        const sy = bossCy + BOSS_R;
        const gutterX = lane.gutterX;
        const tx = lane.x;
        const ty = firstCard ? firstCard.y + CARD_H / 2 : lane.y + lane.h / 2;
        const corY = 120;
        const rTurn = 10;
        const dirX = gutterX < sx ? -1 : 1;
        const d =
          `M${sx.toFixed(1)} ${sy.toFixed(1)} ` +
          `L${sx.toFixed(1)} ${(corY - rTurn).toFixed(1)} ` +
          `Q${sx.toFixed(1)} ${corY.toFixed(1)}, ${(sx + dirX * rTurn).toFixed(1)} ${corY.toFixed(1)} ` +
          `L${(gutterX - dirX * rTurn).toFixed(1)} ${corY.toFixed(1)} ` +
          `Q${gutterX.toFixed(1)} ${corY.toFixed(1)}, ${gutterX.toFixed(1)} ${(corY + rTurn).toFixed(1)} ` +
          `L${gutterX.toFixed(1)} ${(ty - rTurn).toFixed(1)} ` +
          `Q${gutterX.toFixed(1)} ${ty.toFixed(1)}, ${(gutterX + rTurn).toFixed(1)} ${ty.toFixed(1)} ` +
          `L${tx.toFixed(1)} ${ty.toFixed(1)}`;
        lane.bossCurve = {
          sx,
          sy,
          c1x: sx,
          c1y: corY,
          c2x: gutterX,
          c2y: ty,
          tx,
          ty,
          d,
          dotX: gutterX,
          dotY: Number(((corY + ty) / 2).toFixed(1)),
          tone,
        };
      } else if (lane.side === 'left') {
        const firstRowCards = lane.cards.filter((c) => c.row === 0);
        const anchorCard =
          firstRowCards.length > 0 ? firstRowCards[firstRowCards.length - 1] : firstCard;
        const sx = BOSS_CX - BOSS_R;
        const sy = bossCy;
        const tx = anchorCard ? anchorCard.x + CARD_W : lane.x + lane.w;
        const ty = anchorCard ? anchorCard.y + CARD_H / 2 : lane.y + lane.h / 2;
        const dx = sx - tx;
        const c1x = sx - Math.max(36, dx * 0.42);
        const c1y = sy;
        const c2x = tx + Math.max(44, dx * 0.44);
        const c2y = ty;
        const t = 0.56;
        const mt = 1 - t;
        const dotX = mt * mt * mt * sx + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * tx;
        const dotY = mt * mt * mt * sy + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * ty;
        lane.bossCurve = {
          sx,
          sy,
          c1x,
          c1y,
          c2x,
          c2y,
          tx,
          ty,
          d: `M${sx.toFixed(1)} ${sy.toFixed(1)} C${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`,
          dotX: Number(dotX.toFixed(1)),
          dotY: Number(dotY.toFixed(1)),
          tone,
        };
      } else {
        const sx = BOSS_CX + BOSS_R;
        const sy = bossCy;
        const tx = firstCard ? firstCard.x : lane.x;
        const ty = firstCard ? firstCard.y + CARD_H / 2 : lane.y + lane.h / 2;
        const dx = tx - sx;
        const c1x = sx + Math.max(36, dx * 0.42);
        const c1y = sy;
        const c2x = tx - Math.max(44, dx * 0.44);
        const c2y = ty;
        const t = 0.56;
        const mt = 1 - t;
        const dotX = mt * mt * mt * sx + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * tx;
        const dotY = mt * mt * mt * sy + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * ty;
        lane.bossCurve = {
          sx,
          sy,
          c1x,
          c1y,
          c2x,
          c2y,
          tx,
          ty,
          d: `M${sx.toFixed(1)} ${sy.toFixed(1)} C${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`,
          dotX: Number(dotX.toFixed(1)),
          dotY: Number(dotY.toFixed(1)),
          tone,
        };
      }
    }

    const maxColBottom = Math.max(...colY.map((y) => y - LANE_GAP), LANES_TOP);
    const totalHeight = Math.max(240, Math.ceil(maxColBottom + BOTTOM_PAD));
    return {
      columns,
      width: VIEW_W,
      height: totalHeight,
      boss: {
        x: BOSS_CX,
        y: bossCy,
        r: BOSS_R,
        done: totalDone,
        total: totalCount,
        pillLabel,
        pillW,
      },
      lanes,
    };
  }

  function classifyBoardMessageTone(msg) {
    if (String(msg?.kind || '').toLowerCase() === 'help') return 'help';
    const body = String(msg?.body || '');
    if (/\[need-help\]/i.test(body)) return 'help';
    if (
      /\b(completed|done|verified|green|passed|all tests pass|\d+\/\d+\s*(?:green|pass|done))\b|已完成|通过|绿灯/i.test(
        body,
      )
    ) {
      return 'done';
    }
    return 'info';
  }

  function extractBoardMessageTag(msg, maxUnits = 16) {
    const seqLabel = `#${msg?.seq ?? '?'}`;
    if (classifyBoardMessageTone(msg) === 'help') return `${seqLabel} [need-help]`;
    let body = String(msg?.body || '');
    body = body.replace(/```[\s\S]*?```/g, ' ');
    const lines = body
      .split(/\r?\n/)
      .map((line) => {
        let s = line.trim();
        if (!s) return '';
        s = s.replace(/^(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,63}[\s,;:—–-]*)+/, '');
        s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
        s = s.replace(/^#+\s*/, '');
        s = s.replace(/(\*\*|__|`|\*|~~)/g, '');
        s = s.replace(/^(?:COMPLETED|DONE|STATUS|UPDATE|REPORT)\s*[:—–-]\s*/i, '');
        s = s.replace(/\s+/g, ' ').trim();
        s = s.replace(/[,.;:!?—–-]+$/, '').trim();
        return s;
      })
      .filter(Boolean);
    const first = lines[0] || '';
    if (!first) return seqLabel;
    const snippet = truncateSvgByWidth(first, maxUnits);
    return snippet ? `${seqLabel} ${snippet}` : seqLabel;
  }

  function computeBoardOrbitLayout(input = {}) {
    const VIEW_W = 640;
    const VIEW_H = 580;
    const CX = 320;
    const CY = 285;
    const HUB_R = 44;
    const PILL_H = 22;

    const boardId = String(input?.boardId || '').trim() || 'board';
    const rawMembers = Array.isArray(input?.members) ? input.members : [];
    const rawMessages = Array.isArray(input?.messages) ? input.messages : [];

    const memberMap = new Map();
    const ensureMember = (rawName, meta = {}) => {
      const clean = String(rawName || '').trim().replace(/^@+/, '');
      if (!clean || clean.toLowerCase() === 'all' || clean.startsWith('#')) return null;
      const key = clean.toLowerCase();
      let entry = memberMap.get(key);
      if (!entry) {
        entry = {
          name: clean,
          status: '',
          role: '',
          kind: '',
          whaleKind: '',
          lineageRole: '',
          activity: 0,
        };
        memberMap.set(key, entry);
      }
      if (!entry.status && meta.status) entry.status = String(meta.status);
      if (!entry.role && meta.role) entry.role = String(meta.role);
      if (!entry.kind && meta.kind) entry.kind = String(meta.kind);
      if (!entry.whaleKind && meta.whaleKind) entry.whaleKind = String(meta.whaleKind);
      if (!entry.lineageRole && meta.lineageRole) entry.lineageRole = String(meta.lineageRole);
      return entry;
    };

    for (const m of rawMembers) {
      if (!m) continue;
      ensureMember(m.name, {
        status: m.status,
        role: m.role,
        kind: m.kind,
        whaleKind: m.whaleKind,
        lineageRole: m.lineageRole,
      });
    }

    const extractMentions = (msg) => {
      const list =
        Array.isArray(msg?.mentions) && msg.mentions.length > 0
          ? msg.mentions
          : (String(msg?.body || '').match(/(^|[\s,;(])@[A-Za-z0-9][A-Za-z0-9._-]{0,63}/g) || []).map((s) =>
              s.replace(/^[\s,;(]+/, ''),
            );
      const out = [];
      const seen = new Set();
      for (const raw of list) {
        const clean = String(raw || '').trim().replace(/^@+/, '');
        if (!clean || clean.toLowerCase() === 'all' || clean.startsWith('#')) continue;
        const low = clean.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          out.push(clean);
        }
      }
      return out;
    };

    for (const msg of rawMessages) {
      if (!msg) continue;
      const author = ensureMember(msg.author, {
        kind: msg.authorKind,
        whaleKind: msg.authorWhaleKind,
      });
      if (author) author.activity += 1;
      for (const target of extractMentions(msg)) {
        const t = ensureMember(target, {});
        if (t) t.activity += 1;
      }
    }

    const allEntries = [...memberMap.values()];
    let hubMember = null;
    if (input?.hubName) {
      const explicitKey = String(input.hubName).trim().replace(/^@+/, '').toLowerCase();
      hubMember = memberMap.get(explicitKey) || {
        name: String(input.hubName).trim().replace(/^@+/, ''),
        status: 'active',
        role: '',
        kind: 'supervisor',
        whaleKind: 'supervisor-dispatch',
      };
    } else {
      const isSup = (e) =>
        /supervisor/i.test(e.name) ||
        /supervisor/i.test(e.role) ||
        /^supervisor/i.test(e.kind) ||
        /^supervisor/i.test(e.whaleKind);
      const isCoord = (e) =>
        /^(coordinator|boss|lead|dsh-lead)$/i.test(e.name) ||
        /^(coordinator|boss|lead)$/i.test(e.kind) ||
        /^boss$/i.test(e.whaleKind);
      hubMember = allEntries.find(isSup) || allEntries.find(isCoord) || null;
    }

    const hubKey = hubMember ? hubMember.name.toLowerCase() : '';
    let outerList = allEntries.filter((e) => !hubKey || e.name.toLowerCase() !== hubKey);

    const foldedToOverflow = new Map();
    if (outerList.length > 12) {
      const ranked = outerList
        .map((e, idx) => ({ e, idx }))
        .sort((a, b) => b.e.activity - a.e.activity || a.idx - b.idx);
      const kept = ranked.slice(0, 11).sort((a, b) => a.idx - b.idx).map((x) => x.e);
      const folded = ranked.slice(11).map((x) => x.e);
      for (const fe of folded) foldedToOverflow.set(fe.name.toLowerCase(), '__overflow__');
      outerList = [
        ...kept,
        {
          name: `+${folded.length} more`,
          status: '',
          role: '',
          kind: 'overflow',
          whaleKind: '',
          lineageRole: '',
          activity: folded.reduce((s, x) => s + x.activity, 0),
          isOverflow: true,
          overflowCount: folded.length,
          overflowNames: folded.map((x) => x.name),
        },
      ];
    }

    const n = outerList.length;
    const orbitR = n <= 6 ? 192 : n <= 10 ? 208 : 222;
    const nodeR = n <= 6 ? 32 : n <= 10 ? 26 : 22;
    let anglesDeg;
    if (n === 1) anglesDeg = [-90];
    else if (n === 2) anglesDeg = [-160, -20];
    else {
      const startDeg = -90 - 180 / n;
      anglesDeg = Array.from({ length: n }, (_, i) => startDeg + (i * 360) / n);
    }

    const outerIdxByKey = new Map();
    const outerMembers = outerList.map((e, i) => {
      const angleDeg = anglesDeg[i] ?? -90;
      const angleRad = (angleDeg * Math.PI) / 180;
      const cx = CX + orbitR * Math.cos(angleRad);
      const cy = CY + orbitR * Math.sin(angleRad);
      const rawPill = e.isOverflow ? e.name : `@${e.name}`;
      const pillLabel = truncateSvgByWidth(rawPill, 16);
      const pillW = Math.max(54, Math.min(144, Math.ceil(svgTextWidth(pillLabel) * 6.4) + 16));
      const key = e.isOverflow ? '__overflow__' : e.name.toLowerCase();
      outerIdxByKey.set(key, i);
      const stLow = String(e.status || '').toLowerCase();
      const mappedStatus =
        stLow === 'needs_assistance'
          ? 'WAITING_QUESTION'
          : stLow === 'active'
            ? 'RUNNING'
            : e.status || '';
      return {
        ...e,
        key,
        index: i,
        angleDeg,
        angleRad,
        cx: Number(cx.toFixed(1)),
        cy: Number(cy.toFixed(1)),
        r: nodeR,
        pillLabel,
        pillW,
        pillY: Number((cy + nodeR + 3).toFixed(1)),
        mappedStatus,
      };
    });

    const resolveEndpoint = (rawName) => {
      const clean = String(rawName || '').trim().replace(/^@+/, '').toLowerCase();
      if (!clean) return null;
      if (hubKey && clean === hubKey) return '__hub__';
      if (outerIdxByKey.has(clean)) return clean;
      if (foldedToOverflow.has(clean)) return '__overflow__';
      return null;
    };

    const edgeMap = new Map();
    const recordEdge = (fromKey, toKey, msg) => {
      if (!fromKey || !toKey || fromKey === toKey) return;
      const key = `${fromKey}->${toKey}`;
      const tone = classifyBoardMessageTone(msg);
      const seq = Number(msg?.seq) || 0;
      let cur = edgeMap.get(key);
      if (!cur) {
        cur = {
          key,
          from: fromKey,
          to: toKey,
          count: 0,
          latestMsg: msg,
          featuredMsg: msg,
          featuredTone: tone,
          seq,
        };
        edgeMap.set(key, cur);
      }
      cur.count += 1;
      if ((Number(msg?.seq) || 0) >= (Number(cur.latestMsg?.seq) || 0)) cur.latestMsg = msg;
      const curIsHelp = cur.featuredTone === 'help';
      if (tone === 'help' && (!curIsHelp || seq >= (Number(cur.featuredMsg?.seq) || 0))) {
        cur.featuredMsg = msg;
        cur.featuredTone = tone;
        cur.seq = seq;
      } else if (!curIsHelp && seq >= (Number(cur.featuredMsg?.seq) || 0)) {
        cur.featuredMsg = msg;
        cur.featuredTone = tone;
        cur.seq = seq;
      }
    };

    for (const msg of rawMessages) {
      if (!msg) continue;
      const fromKey = resolveEndpoint(msg.author);
      if (!fromKey) continue;
      const mentions = extractMentions(msg);
      const resolvedTargets = [];
      for (const m of mentions) {
        const tk = resolveEndpoint(m);
        if (tk && tk !== fromKey && !resolvedTargets.includes(tk)) resolvedTargets.push(tk);
      }
      if (resolvedTargets.length === 0) {
        if (fromKey !== '__hub__') recordEdge(fromKey, '__hub__', msg);
      } else {
        for (const tk of resolvedTargets) recordEdge(fromKey, tk, msg);
      }
    }

    const quadAt = (sx, sy, qx, qy, ex, ey, t) => {
      const mt = 1 - t;
      return {
        x: mt * mt * sx + 2 * mt * t * qx + t * t * ex,
        y: mt * mt * sy + 2 * mt * t * qy + t * t * ey,
      };
    };

    const edges = [];
    for (const e of edgeMap.values()) {
      const hasReverse = edgeMap.has(`${e.to}->${e.from}`);
      const isHubEdge = e.from === '__hub__' || e.to === '__hub__';
      const fi = outerIdxByKey.get(e.from);
      const ti = outerIdxByKey.get(e.to);
      const isAdjacent =
        !isHubEdge &&
        n >= 3 &&
        fi !== undefined &&
        ti !== undefined &&
        ((fi + 1) % n === ti || (ti + 1) % n === fi);

      let pathD = '';
      let pillX = CX;
      let pillY = CY;
      let dotX = CX;
      let dotY = CY;
      let kind = 'chord';

      if (isAdjacent) {
        kind = 'arc';
        const dir = (fi + 1) % n === ti ? 1 : -1;
        const arcR = hasReverse ? orbitR + (dir === 1 ? 14 : -14) : orbitR;
        const a1 = outerMembers[fi].angleRad;
        const a2 = outerMembers[ti].angleRad;
        let delta = a2 - a1;
        if (dir === 1 && delta <= 0) delta += Math.PI * 2;
        if (dir === -1 && delta >= 0) delta -= Math.PI * 2;
        const trimAngle =
          arcR === orbitR
            ? 2 * Math.asin(Math.min(0.9, (nodeR + 3) / Math.max(2 * arcR, 1)))
            : Math.asin(Math.min(0.9, (nodeR + 3) / Math.max(arcR, 1)));
        const sa = a1 + dir * trimAngle;
        const ea = a2 - dir * trimAngle;
        const span = delta - dir * 2 * trimAngle;
        const sx = CX + arcR * Math.cos(sa);
        const sy = CY + arcR * Math.sin(sa);
        const ex = CX + arcR * Math.cos(ea);
        const ey = CY + arcR * Math.sin(ea);
        const sweep = dir === 1 ? 1 : 0;
        pathD = `M${sx.toFixed(1)} ${sy.toFixed(1)} A${arcR.toFixed(1)} ${arcR.toFixed(1)} 0 0 ${sweep} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
        const midA = sa + span * 0.5;
        const dotA = sa + span * 0.78;
        pillX = CX + arcR * Math.cos(midA);
        pillY = CY + arcR * Math.sin(midA);
        dotX = CX + arcR * Math.cos(dotA);
        dotY = CY + arcR * Math.sin(dotA);
      } else {
        const aPos = e.from === '__hub__' ? { cx: CX, cy: CY, r: HUB_R + 4 } : outerMembers[fi];
        const bPos = e.to === '__hub__' ? { cx: CX, cy: CY, r: HUB_R + 4 } : outerMembers[ti];
        if (!aPos || !bPos) continue;
        const dx = bPos.cx - aPos.cx;
        const dy = bPos.cy - aPos.cy;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const trimA = e.from === '__hub__' ? HUB_R + 4 : nodeR + 3;
        const trimB = e.to === '__hub__' ? HUB_R + 4 : nodeR + 3;
        const sx = aPos.cx + ux * trimA;
        const sy = aPos.cy + uy * trimA;
        const ex = bPos.cx - ux * trimB;
        const ey = bPos.cy - uy * trimB;
        const mx = (sx + ex) / 2;
        const my = (sy + ey) / 2;
        let qx;
        let qy;
        if (isHubEdge) {
          kind = 'hub';
          const curve = hasReverse ? 18 : 10;
          qx = mx - uy * curve;
          qy = my + ux * curve;
        } else {
          kind = 'chord';
          let vx = mx - CX;
          let vy = my - CY;
          const vlen = Math.hypot(vx, vy);
          if (vlen < 1e-3) {
            vx = -uy;
            vy = ux;
          } else {
            vx /= vlen;
            vy /= vlen;
          }
          const minClear = HUB_R + 28;
          const push = vlen < minClear ? Math.max(48, (minClear - vlen) * 1.9 + 34) : 28;
          const sign = hasReverse ? (e.from < e.to ? 1 : -1) : 1;
          qx = mx + vx * push * sign;
          qy = my + vy * push * sign;
        }
        pathD = `M${sx.toFixed(1)} ${sy.toFixed(1)} Q${qx.toFixed(1)} ${qy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
        const pPt = quadAt(sx, sy, qx, qy, ex, ey, isHubEdge ? 0.52 : 0.5);
        const dPt = quadAt(sx, sy, qx, qy, ex, ey, 0.78);
        pillX = pPt.x;
        pillY = pPt.y;
        dotX = dPt.x;
        dotY = dPt.y;
      }

      const tag = extractBoardMessageTag(e.featuredMsg, 16);
      const pillW = Math.max(66, Math.min(132, Math.ceil(svgTextWidth(tag) * 6.0) + 18));
      edges.push({
        key: e.key,
        from: e.from,
        to: e.to,
        kind,
        tone: e.featuredTone,
        count: e.count,
        seq: Number(e.featuredMsg?.seq) || 0,
        bodyPreview: String(e.featuredMsg?.body || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        author: String(e.featuredMsg?.author || ''),
        tag,
        pillW,
        pillH: PILL_H,
        pillX,
        pillY,
        dotX: Number(dotX.toFixed(1)),
        dotY: Number(dotY.toFixed(1)),
        pathD,
        showPill: false,
      });
    }

    const hubPillLabel = truncateSvgByWidth(boardId, 18);
    const hubPillW = Math.max(72, Math.min(168, Math.ceil(svgTextWidth(hubPillLabel) * 6.4) + 20));

    // Deduplicate visible pills by unique seq > 0 (prefer arc > hub > chord)
    const kindRank = (k) => (k === 'arc' ? 0 : k === 'hub' ? 1 : 2);
    const bestEdgeBySeq = new Map();
    const unkeyedEdges = [];
    for (const e of edges) {
      if (e.seq > 0) {
        const prev = bestEdgeBySeq.get(e.seq);
        if (!prev) {
          bestEdgeBySeq.set(e.seq, e);
        } else {
          const rCur = kindRank(e.kind);
          const rPrev = kindRank(prev.kind);
          if (rCur < rPrev || (rCur === rPrev && String(e.key).localeCompare(String(prev.key)) < 0)) {
            bestEdgeBySeq.set(e.seq, e);
          }
        }
      } else {
        unkeyedEdges.push(e);
      }
    }
    const prioritized = [...bestEdgeBySeq.values(), ...unkeyedEdges].sort((a, b) => {
      const ah = a.tone === 'help' ? 0 : 1;
      const bh = b.tone === 'help' ? 0 : 1;
      if (ah !== bh) return ah - bh;
      return b.seq - a.seq;
    });
    prioritized.slice(0, 8).forEach((e) => {
      e.showPill = true;
    });

    const visiblePills = edges.filter((e) => e.showPill);
    const obstacles = [
      { x: CX, y: CY, hw: HUB_R + 14, hh: HUB_R + 14 },
      { x: CX, y: CY + HUB_R + 15, hw: hubPillW / 2 + 8, hh: 16 },
      ...outerMembers.flatMap((m) => [
        { x: m.cx, y: m.cy, hw: m.r + 8, hh: m.r + 8 },
        { x: m.cx, y: m.pillY + 9, hw: m.pillW / 2 + 4, hh: 13 },
      ]),
    ];

    const clampPill = (p) => {
      const halfW = p.pillW / 2;
      const halfH = p.pillH / 2;
      p.pillX = Math.max(12 + halfW, Math.min(VIEW_W - 12 - halfW, p.pillX));
      p.pillY = Math.max(12 + halfH, Math.min(VIEW_H - 12 - halfH, p.pillY));
    };
    for (const p of visiblePills) clampPill(p);

    for (let iter = 0; iter < 28; iter += 1) {
      for (let i = 0; i < visiblePills.length; i += 1) {
        const a = visiblePills[i];
        for (let j = i + 1; j < visiblePills.length; j += 1) {
          const b = visiblePills[j];
          const ox = a.pillW / 2 + b.pillW / 2 + 6 - Math.abs(a.pillX - b.pillX);
          const oy = a.pillH / 2 + b.pillH / 2 + 5 - Math.abs(a.pillY - b.pillY);
          if (ox > 0 && oy > 0) {
            if (oy <= ox) {
              const sign = a.pillY <= b.pillY ? -1 : 1;
              a.pillY += sign * (oy / 2 + 0.5);
              b.pillY -= sign * (oy / 2 + 0.5);
            } else {
              const sign = a.pillX <= b.pillX ? -1 : 1;
              a.pillX += sign * (ox / 2 + 0.5);
              b.pillX -= sign * (ox / 2 + 0.5);
            }
          }
        }
        for (const ob of obstacles) {
          const ox = a.pillW / 2 + ob.hw - Math.abs(a.pillX - ob.x);
          const oy = a.pillH / 2 + ob.hh - Math.abs(a.pillY - ob.y);
          if (ox > 0 && oy > 0) {
            if (oy <= ox) {
              const sign = a.pillY <= ob.y ? -1 : 1;
              a.pillY += sign * oy * 0.85;
            } else {
              const sign = a.pillX <= ob.x ? -1 : 1;
              a.pillX += sign * ox * 0.85;
            }
          }
        }
        clampPill(a);
      }
    }
    for (const p of visiblePills) {
      p.pillX = Number(p.pillX.toFixed(1));
      p.pillY = Number(p.pillY.toFixed(1));
    }

    return {
      width: VIEW_W,
      height: VIEW_H,
      cx: CX,
      cy: CY,
      orbitR,
      nodeR,
      centerHub: {
        boardId,
        memberName: hubMember ? hubMember.name : '',
        whaleKind: hubMember ? hubMember.whaleKind || hubMember.kind || 'supervisor-dispatch' : 'supervisor-dispatch',
        status: hubMember ? hubMember.status || 'active' : 'running',
        cx: CX,
        cy: CY,
        r: HUB_R,
        pillLabel: hubPillLabel,
        pillW: hubPillW,
        pillY: Number((CY + HUB_R + 5).toFixed(1)),
      },
      outerMembers,
      edges,
    };
  }

  return {
    SONAR_RINGS,
    DIAL_R,
    BOSS_R,
    BOSS_NODE_ID,
    POD_RADII,
    OVERFLOW_R,
    WAVE_GAP_MS,
    PAN_LIMIT,
    runTimestampMs,
    isActiveRunStatus,
    pickBetterRun,
    deduplicateRuns,
    svgTextWidth,
    truncateSvgByWidth,
    clampSonarPan,
    computeLineageNodeWidth,
    computeBoardNodeWidth,
    computeBoardFlowLayout,
    computeLineageSwimlaneLayout,
    classifyBoardMessageTone,
    extractBoardMessageTag,
    computeBoardOrbitLayout,
    svgMonoWidth,
    truncateMonoByWidth,
    fitNodeTextUnits,
    computeSonarWhaleScale,
    splitLatestWaveRuns,
    buildClustersOrThreads,
    subdivideLargeGroup,
    classifyPodRing,
    sortRunsForPod,
    layoutSonarPods,
    clampSonarZoom,
    clampInspectorHeight,
    getSonarLod,
    computeFitViewBox,
    clusterStatusOf,
    formatAgySubagentLabel,
    findRunsForThreadToken,
    findRunsForPlanThread,
    runTokens,
  };
})();
if (typeof globalThis !== 'undefined') globalThis.__DSH_SONAR_LOGIC__ = DshSonarLogic;

const DshDetailLogic = (() => {
  const GERUND_VERB_MAP = {
    upgrading: 'Upgrade',
    implementing: 'Implement',
    syncing: 'Sync',
    fixing: 'Fix',
    updating: 'Update',
    refactoring: 'Refactor',
    building: 'Build',
    creating: 'Create',
    auditing: 'Audit',
    reviewing: 'Review',
    polishing: 'Polish',
    adding: 'Add',
    handling: 'Handle',
    running: 'Run',
    migrating: 'Migrate',
    redesigning: 'Redesign',
    optimizing: 'Optimize',
  };
  const DSH_GERUND_HEAD_RE =
    /^You are (?:a |an |the )?DSH (?:worker|subagent|agent)\s+`?[^\s`]+`?\s+(upgrading|implementing|syncing|fixing|updating|refactoring|building|creating|auditing|reviewing|polishing|adding|handling|running|migrating|redesigning|optimizing)\s+(?:(?:the|a|an)\s+)?/i;
  const DSH_GERUND_HEAD_RE_NO_NAME =
    /^You are (?:a |an |the )?DSH (?:worker|subagent|agent)\s+(upgrading|implementing|syncing|fixing|updating|refactoring|building|creating|auditing|reviewing|polishing|adding|handling|running|migrating|redesigning|optimizing)\s+(?:(?:the|a|an)\s+)?/i;
  const LEADING_GERUND_RE =
    /^(upgrading|implementing|syncing|fixing|updating|refactoring|building|creating|auditing|reviewing|polishing|adding|handling|running|migrating|redesigning|optimizing)\s+(?:(?:the|a|an)\s+)?/i;
  const TITLE_PREFIX_PATTERNS = [
    /^You are (?:a |an |the )?DSH (?:worker|subagent|agent)\s+`?[^\s`]+`?\s+(?:implementing|working|handling|building|fixing|updating|refactoring|auditing|reviewing|creating|upgrading|running)\s+/i,
    /^You are (?:a |an |the )?[^.:;\n]{2,60}?\bworking in\s+[^\n:,;]+[,:;\s-]+/i,
    /^You are (?:a |an |the )?[^.:;\n]{2,60}?\b(?:implementing|building|fixing|updating|refactoring)\s+/i,
    /^你是[^，,。:\n]{1,40}(?:负责|处理|执行|实现)[：:\s]*/,
    /^You are (?:a |an |the )?[^.:;\n]{2,60}?\b(?:working|implementing|building|fixing|updating|refactoring|handling|reviewing|auditing|creating|upgrading|running)\s+/i,
  ];
  const DISPATCH_PREFIX_PATTERNS = [
    /^Implement the following\s*[:：]?\s+/i,
    /^Please\s+(?:implement|fix|update|refactor|review|audit|add|build|create|upgrade|polish|redesign|optimize)\s+(?:the\s+following\s*[:：]?\s*)?/i,
    /^(?:Task|Goal|Objective|Prompt)\s*[:：]\s*/i,
    /^请(?:实现|修复|更新|重构|审查|优化|完成)(?:以下|如下|下面)?[：:\s]*/,
  ];
  const WINDOWS_PATH_CLAUSE_RE =
    /\s*\bin\s+`?[A-Za-z]:\\[^\s,;，；`]+`?[.,;:，；。、—–-]*/gi;
  const ERROR_KEYWORD_RE =
    /\b(error|failed|exception|crash|blocked|warning|reject|conflict|abort|cannot|unable|broken|revert|oops|bug|wrong)\b|失败|报错|错误|冲突|阻塞/i;

  function formatFilePathParts(filePath, cwd) {
    const raw = String(filePath || '');
    const normFile = raw.replaceAll('\\', '/');
    const segments = normFile.split('/').filter(Boolean);
    const baseName = segments[segments.length - 1] || raw;
    let relPath = raw;
    if (cwd) {
      const normCwd = String(cwd).replaceAll('\\', '/').replace(/\/+$/, '');
      if (normFile.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
        relPath = normFile.slice(normCwd.length + 1);
      }
    }
    return { baseName, relPath };
  }

  function isGlobReadEvent(ev) {
    if (!ev) return false;
    if (String(ev.toolName || '').trim().toLowerCase() === 'glob') return true;
    if (ev.filePath && /[*?]/.test(String(ev.filePath))) return true;
    if (/^glob\b/i.test(String(ev.title || '').trim())) return true;
    return false;
  }

  function isPseudoPermissionEvent(ev) {
    if (!ev) return false;
    return (
      /^Permission preset:/i.test(String(ev.title || '').trim()) ||
      /^Permission preset:/i.test(String(ev.detail || '').trim()) ||
      /^Permission preset:/i.test(String(ev.subtitle || '').trim())
    );
  }

  function normalizeTitleMarkdown(value) {
    return String(value ?? '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`/g, '')
      .replace(/\*\*/g, '')
      .replace(/^\s*#{1,6}\s*/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractPromptFirstLine(prompt) {
    const lines = String(prompt ?? '').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) return trimmed;
    }
    return '';
  }

  function stripLeadingPromptMarkdown(line) {
    let s = String(line ?? '').trim();
    let prev = null;
    let guard = 0;
    while (s !== prev && guard < 8) {
      prev = s;
      guard += 1;
      s = s.replace(/^(?:#{1,6}\s*|\*\*|`+|\s+)+/, '');
    }
    return s;
  }

  function cleanRunTitle(runOrRaw) {
    let raw = '';
    let run = null;
    if (runOrRaw && typeof runOrRaw === 'object') {
      run = runOrRaw;
      raw = String(runOrRaw.title ?? '');
    } else {
      raw = String(runOrRaw ?? '');
    }
    let recoveredFromPrompt = false;
    if (
      run &&
      /(?:…|\.\.\.)\s*$/.test(raw) &&
      typeof run.prompt === 'string' &&
      run.prompt.trim()
    ) {
      const firstLine = extractPromptFirstLine(run.prompt);
      if (firstLine) {
        const promptLine = stripLeadingPromptMarkdown(firstLine);
        const stem = normalizeTitleMarkdown(raw).replace(/(?:…|\.\.\.)\s*$/, '').trim();
        const stemLow = stem.toLowerCase();
        const lineLow = normalizeTitleMarkdown(promptLine).toLowerCase();
        const prefixMatch = stemLow.length > 0 && lineLow.startsWith(stemLow);
        const headMatch =
          stemLow.length >= 18 &&
          lineLow.length >= 18 &&
          stemLow.slice(0, 18) === lineLow.slice(0, 18);
        if (prefixMatch || headMatch) {
          raw = promptLine;
          recoveredFromPrompt = true;
        }
      }
    }
    let s = raw
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!?\[([^\]]+)\]\((?:<[^>]+>|[^)\n]+)\)/g, '$1')
      .replace(/!?\[([^\]]+)\]\([^)\n]*$/g, '$1')
      .replace(/`/g, '')
      .replace(/\*\*/g, '')
      .replace(/^\s*#{1,6}\s*/gm, '');
    let prev = null;
    let guard = 0;
    while (s !== prev && guard < 8) {
      prev = s;
      guard += 1;
      s = s.replace(/\s+/g, ' ').trim();
      s = s
        .replace(WINDOWS_PATH_CLAUSE_RE, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (DSH_GERUND_HEAD_RE.test(s)) {
        s = s.replace(
          DSH_GERUND_HEAD_RE,
          (_m, verb) => `${GERUND_VERB_MAP[String(verb || '').toLowerCase()] || String(verb || '')} `,
        );
      } else if (DSH_GERUND_HEAD_RE_NO_NAME.test(s)) {
        s = s.replace(
          DSH_GERUND_HEAD_RE_NO_NAME,
          (_m, verb) => `${GERUND_VERB_MAP[String(verb || '').toLowerCase()] || String(verb || '')} `,
        );
      }
      if (LEADING_GERUND_RE.test(s)) {
        s = s.replace(
          LEADING_GERUND_RE,
          (_m, verb) => `${GERUND_VERB_MAP[String(verb || '').toLowerCase()] || String(verb || '')} `,
        );
      }
      for (const re of TITLE_PREFIX_PATTERNS) {
        if (re.test(s)) {
          s = s.replace(re, '').replace(/\s+/g, ' ').trim();
        }
      }
      for (const re of DISPATCH_PREFIX_PATTERNS) {
        if (re.test(s)) {
          s = s.replace(re, '').replace(/\s+/g, ' ').trim();
        }
      }
      s = s
        .replace(/^[\s:：\-–—;,]+/, '')
        .replace(/[\s:：\-–—]+$/, '')
        .trim();
    }
    if (recoveredFromPrompt) s = s.replace(/\.$/, '');
    s = s
      .replace(/^[\s:：\-–—;,]+/, '')
      .replace(/[\s:：\-–—]+$/, '')
      .trim();
    if (s.length < 4) {
      const role = run ? String(run.role || '').trim() : '';
      const member = run ? String(run.memberName || '').trim() : '';
      const rawTrim = raw.replace(/\s+/g, ' ').trim();
      if (role) return role;
      if (member) return member;
      if (rawTrim) return rawTrim;
      return s;
    }
    s = s.replace(/^([a-z])/, (_m, ch) => ch.toUpperCase());
    return s;
  }

  function toCount(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function extractEditedFallbackPath(ev) {
    if (!ev) return '';
    if (typeof ev.filePath === 'string' && ev.filePath.trim()) return ev.filePath;
    if (Array.isArray(ev.changedFiles) && ev.changedFiles[0] && ev.changedFiles[0].path) {
      return String(ev.changedFiles[0].path);
    }
    const m = /^Edited\s+(?!via\s+)(\S+?)(?:\s+\(\+\d+\s+-\d+\))?$/i.exec(String(ev.title || '').trim());
    return m ? m[1] : '';
  }

  function normalizeChangedPath(rawPath, cwd) {
    const pathStr = String(rawPath || '').trim();
    if (!pathStr) return null;
    const parts = formatFilePathParts(pathStr, cwd);
    const relPath = parts.relPath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!relPath) return null;
    return { pathStr, relPath, baseName: parts.baseName || relPath, key: relPath.toLowerCase() };
  }

  function collectChangedFiles(run, events) {
    const cwd = run && run.cwd;
    const byKey = new Map();
    const hasRunStats = new Set();
    const put = (rawPath, additions, deletions, eventId, isEdit) => {
      const normalized = normalizeChangedPath(rawPath, cwd);
      if (!normalized) return null;
      const { pathStr, relPath, baseName, key } = normalized;
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          filePath: pathStr,
          relPath,
          baseName,
          additions: 0,
          deletions: 0,
          editCount: 0,
          eventId: '',
        };
        byKey.set(key, entry);
      } else if (!entry.filePath) {
        entry.filePath = pathStr;
      }
      if (baseName) entry.baseName = baseName;
      if (eventId) entry.eventId = String(eventId);
      const add = toCount(additions);
      const del = toCount(deletions);
      if (!hasRunStats.has(key)) {
        if (isEdit) {
          entry.additions += add;
          entry.deletions += del;
        } else {
          entry.additions = Math.max(entry.additions, add);
          entry.deletions = Math.max(entry.deletions, del);
        }
      }
      if (isEdit) entry.editCount += 1;
      return entry;
    };
    const changed = Array.isArray(run && run.changedFiles) ? run.changedFiles : [];
    for (const cf of changed) {
      if (typeof cf === 'string') {
        put(cf, 0, 0, '', false);
      } else if (cf && typeof cf === 'object') {
        const entry = put(cf.path || cf.filePath || cf.file, cf.additions, cf.deletions, cf.eventId || '', false);
        if (entry && (toCount(cf.additions) > 0 || toCount(cf.deletions) > 0)) {
          hasRunStats.add(entry.relPath.toLowerCase());
        }
      }
    }
    for (const ev of Array.isArray(events) ? events : []) {
      if (!ev || ev.kind !== 'edited') continue;
      if (Array.isArray(ev.changedFiles) && ev.changedFiles.length > 0) {
        for (const cf of ev.changedFiles) {
          if (!cf) continue;
          const fp = typeof cf === 'string' ? cf : cf.path || cf.filePath || cf.file;
          if (fp) put(fp, cf.additions, cf.deletions, ev.id, true);
        }
      } else {
        const fp = extractEditedFallbackPath(ev);
        if (fp) put(fp, ev.additions, ev.deletions, ev.id, true);
      }
    }
    return [...byKey.values()];
  }

  function summarizeExploreGroup(events, cwd) {
    const list = Array.isArray(events) ? events : [];
    const readEvents = list.filter((ev) => ev && ev.kind !== 'thought');
    const thoughtEvents = list.filter((ev) => ev && ev.kind === 'thought');
    const nonGlobFiles = [];
    const nonGlobMap = new Map();
    const globFiles = [];
    const globMap = new Map();
    for (const ev of readEvents) {
      const isGlob = isGlobReadEvent(ev);
      const target = isGlob ? globFiles : nonGlobFiles;
      const map = isGlob ? globMap : nonGlobMap;
      let filePath = String(ev.filePath || '').trim();
      let relPath = '';
      let baseName = '';
      if (filePath) {
        const parts = formatFilePathParts(filePath, cwd);
        baseName = parts.baseName || filePath;
        relPath =
          parts.relPath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '') || baseName;
      } else {
        baseName = String(ev._semanticLabel || ev.title || 'file').replace(/^analyzed\s+/i, '').trim() || 'file';
        relPath = baseName;
      }
      const key = (relPath || baseName).toLowerCase();
      let entry = map.get(key);
      if (!entry) {
        entry = { filePath, relPath, baseName, count: 0, isGlob };
        map.set(key, entry);
        target.push(entry);
      }
      entry.count += 1;
    }
    const uniqueFiles = nonGlobFiles.length > 0 ? nonGlobFiles : globFiles;
    const uniqueFileCount = uniqueFiles.length || readEvents.length;
    let preview = '';
    if (uniqueFiles.length === 1 && uniqueFiles[0].count > 1) {
      preview = `${uniqueFiles[0].baseName} (×${uniqueFiles[0].count})`;
    } else if (uniqueFiles.length > 0) {
      const shown = uniqueFiles.slice(0, 3).map((f) => f.baseName);
      const extra = Math.max(0, uniqueFiles.length - 3);
      preview = shown.join(', ') + (extra > 0 ? `, +${extra} more` : '');
    }
    const tooltip = uniqueFiles
      .map((f) => (f.count > 1 ? `${f.relPath} (×${f.count})` : f.relPath))
      .join(', ');
    return {
      uniqueFileCount,
      readCount: readEvents.length,
      thoughtCount: thoughtEvents.length,
      uniqueFiles,
      preview,
      tooltip,
    };
  }

  function thoughtDurationMs(ev) {
    if (ev && typeof ev.durationMs === 'number' && Number.isFinite(ev.durationMs)) {
      return ev.durationMs;
    }
    const title = String((ev && ev.title) || '');
    if (/<1s/i.test(title)) return 500;
    const m = /(\d+(?:\.\d+)?)\s*s\b/i.exec(title);
    if (m) return Math.round(Number(m[1]) * 1000);
    return 0;
  }

  function isExpandedThought(ev, opts) {
    const expanded = opts && opts.expandedThoughtIds;
    if (!expanded || !ev) return false;
    if (typeof expanded.has === 'function') return Boolean(expanded.has(ev.id));
    if (Array.isArray(expanded)) return expanded.includes(ev.id);
    return false;
  }

  function isMicroThought(ev, opts = {}) {
    if (!ev || ev.kind !== 'thought') return false;
    const options = opts || {};
    if (isExpandedThought(ev, options)) return false;
    if (options.runningLatestThoughtId && ev.id === options.runningLatestThoughtId) return false;
    if (thoughtDurationMs(ev) >= 5000) return false;
    const text = `${ev.subtitle || ''} ${ev.detail || ''}`;
    if (ERROR_KEYWORD_RE.test(text)) return false;
    return true;
  }

  function buildTraceItems(activityEvents, filter = 'all', opts = {}) {
    const mode = filter === 'edits' || filter === 'commands' ? filter : 'all';
    const options = opts || {};
    const list = (Array.isArray(activityEvents) ? activityEvents : []).filter(
      (ev) => ev && !isPseudoPermissionEvent(ev),
    );
    const items = [];
    if (mode === 'edits' || mode === 'commands') {
      const kind = mode === 'edits' ? 'edited' : 'ran';
      for (const ev of list) {
        if (ev.kind === kind) items.push({ type: 'step', id: ev.id, ev });
      }
      return items;
    }
    let i = 0;
    while (i < list.length) {
      const ev = list[i];
      if (ev.kind === 'analyzed') {
        const slice = [];
        let analyzedCount = 0;
        let j = i;
        while (j < list.length) {
          const cur = list[j];
          if (cur.kind === 'analyzed') {
            slice.push(cur);
            analyzedCount += 1;
            j += 1;
            continue;
          }
          if (isMicroThought(cur, options)) {
            if (j + 1 < list.length && list[j + 1].kind === 'analyzed') {
              slice.push(cur);
              j += 1;
              continue;
            }
            if (
              j + 2 < list.length &&
              isMicroThought(list[j + 1], options) &&
              list[j + 2].kind === 'analyzed'
            ) {
              slice.push(cur, list[j + 1]);
              j += 2;
              continue;
            }
            break;
          }
          break;
        }
        if (analyzedCount >= 2) {
          items.push({ type: 'explore-group', id: `explore:${slice[0].id}`, events: slice });
          i = j;
        } else {
          items.push({ type: 'step', id: ev.id, ev });
          i += 1;
        }
        continue;
      }
      if (isMicroThought(ev, options)) {
        let k = i;
        while (k < list.length && isMicroThought(list[k], options)) k += 1;
        const group = list.slice(i, k);
        if (group.length >= 2) {
          let totalDurationMs = 0;
          for (const g of group) totalDurationMs += thoughtDurationMs(g);
          items.push({
            type: 'thought-group',
            id: `thoughts:${group[0].id}`,
            events: group,
            totalDurationMs,
          });
          i = k;
        } else {
          items.push({
            type: 'thought',
            id: ev.id,
            ev,
            significant: thoughtDurationMs(ev) >= 5000,
            micro: true,
          });
          i += 1;
        }
        continue;
      }
      if (ev.kind === 'thought') {
        items.push({
          type: 'thought',
          id: ev.id,
          ev,
          significant: thoughtDurationMs(ev) >= 5000,
          micro: false,
        });
      } else if (ev.kind === 'prompt') {
        items.push({ type: 'prompt', id: ev.id, ev });
      } else {
        items.push({ type: 'step', id: ev.id, ev });
      }
      i += 1;
    }
    return items;
  }

  function primaryEditedPath(ev) {
    if (!ev) return '';
    if (typeof ev.filePath === 'string' && ev.filePath.trim()) return ev.filePath;
    if (Array.isArray(ev.changedFiles) && ev.changedFiles[0] && ev.changedFiles[0].path) {
      return String(ev.changedFiles[0].path);
    }
    return extractEditedFallbackPath(ev);
  }

  function pathKeyOf(p) {
    return String(p || '')
      .replaceAll('\\', '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
      .toLowerCase();
  }

  function pathsMatch(a, b) {
    const ka = pathKeyOf(a);
    const kb = pathKeyOf(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    return ka.endsWith(`/${kb}`) || kb.endsWith(`/${ka}`);
  }

  function isEditStepItem(item) {
    return Boolean(item && item.type === 'step' && item.ev && item.ev.kind === 'edited');
  }

  function isMicroThoughtItem(item) {
    if (!item) return false;
    if (item.type === 'thought') {
      if (typeof item.micro === 'boolean') return item.micro;
      return isMicroThought(item.ev, {});
    }
    if (item.type === 'thought-group') return true;
    return false;
  }

  function bridgeEventsOf(item) {
    if (!item) return [];
    if (item.type === 'thought') return item.ev ? [item.ev] : [];
    if (item.type === 'thought-group') return Array.isArray(item.events) ? item.events : [];
    return [];
  }

  function compactTraceItems(items) {
    const source = Array.isArray(items) ? items.filter(Boolean) : [];
    const pass = [];
    let i = 0;
    while (i < source.length) {
      const item = source[i];
      if (!isEditStepItem(item)) {
        pass.push(item);
        i += 1;
        continue;
      }
      const primaryPath = primaryEditedPath(item.ev);
      const groupEdits = [item];
      const groupEvents = [item.ev];
      let pendingEvents = [];
      let scan = i + 1;
      let groupEnd = i + 1;
      while (scan < source.length) {
        const next = source[scan];
        if (isEditStepItem(next)) {
          const nextPath = primaryEditedPath(next.ev);
          if (pathsMatch(primaryPath, nextPath)) {
            for (const ev of pendingEvents) groupEvents.push(ev);
            pendingEvents = [];
            groupEdits.push(next);
            groupEvents.push(next.ev);
            scan += 1;
            groupEnd = scan;
            continue;
          }
          break;
        }
        if (isMicroThoughtItem(next)) {
          for (const ev of bridgeEventsOf(next)) pendingEvents.push(ev);
          scan += 1;
          continue;
        }
        if (
          next.type === 'step' &&
          next.ev &&
          next.ev.kind === 'analyzed' &&
          pathsMatch(primaryPath, next.ev.filePath)
        ) {
          pendingEvents.push(next.ev);
          scan += 1;
          continue;
        }
        break;
      }
      if (groupEdits.length >= 2) {
        let additions = 0;
        let deletions = 0;
        for (const step of groupEdits) {
          additions += toCount(step.ev && step.ev.additions);
          deletions += toCount(step.ev && step.ev.deletions);
        }
        pass.push({
          type: 'edit-group',
          id: `edits:${groupEdits[0].id || groupEdits[0].ev.id}`,
          filePath: primaryPath,
          events: groupEvents,
          editSteps: groupEdits,
          editCount: groupEdits.length,
          additions,
          deletions,
        });
        i = groupEnd;
      } else {
        pass.push(item);
        i += 1;
      }
    }
    if (pass.length > 14) {
      const first = pass.slice(0, 3);
      const last = pass.slice(pass.length - 6);
      const middle = pass.slice(3, pass.length - 6);
      return [
        ...first,
        { type: 'collapsed-middle', id: 'middle', count: middle.length, events: middle },
        ...last,
      ];
    }
    return pass;
  }

  function stripFileLineSuffix(p) {
    const drivePrefix = /^[A-Za-z]:[/\\]/.test(p) ? p.slice(0, 2) : '';
    let rest = drivePrefix ? p.slice(2) : p;
    rest = rest.replace(/#(?:L?\d+(?:-L?\d+)?)$/i, '');
    rest = rest.replace(/:\d+(?::\d+)?(?:-\d+)?$/, '');
    return drivePrefix + rest;
  }

  function classifyMdLink(rawUrl) {
    const trimmed = String(rawUrl ?? '').trim();
    if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) return null;

    const angleMatch = /^<([^>]+)>$/.exec(trimmed);
    const wasAngle = Boolean(angleMatch);
    const inner = angleMatch ? angleMatch[1].trim() : trimmed;
    if (!inner || /[\u0000-\u001f]/.test(inner)) return null;

    const extMatch = /^((?:https?:\/\/|mailto:)[^\s]+)(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?$/i.exec(inner);
    if (extMatch) {
      const href = extMatch[1];
      const title = extMatch[2] ?? extMatch[3];
      return title !== undefined
        ? { kind: 'external', href, title }
        : { kind: 'external', href };
    }

    if (/^file:\/\//i.test(inner)) {
      const noFrag = inner.split('#')[0].split('?')[0];
      let rawPath = noFrag.replace(/^file:\/\//i, '');
      try {
        rawPath = decodeURIComponent(rawPath);
      } catch {
        // Keep raw path when percent-encoding is malformed.
      }
      if (/^\/[A-Za-z]:[/\\]/.test(rawPath)) {
        rawPath = rawPath.slice(1);
      }
      rawPath = rawPath.trim();
      return rawPath ? { kind: 'file', filePath: rawPath, displayTarget: trimmed } : null;
    }

    if (/^[A-Za-z]:[/\\]/.test(inner)) {
      const filePath = stripFileLineSuffix(inner);
      return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
    }

    if (/^\\\\[^\\]+\\/.test(inner)) {
      const filePath = stripFileLineSuffix(inner);
      return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
    }

    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(inner)) return null;

    if (/^\/(?!\/)/.test(inner)) {
      if (!wasAngle && /\s/.test(inner)) return null;
      const filePath = stripFileLineSuffix(inner);
      return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
    }

    if (/^\.\.?[/\\]/.test(inner)) {
      if (!wasAngle && /\s/.test(inner)) return null;
      const filePath = stripFileLineSuffix(inner);
      return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
    }

    if (!wasAngle && /\s/.test(inner)) return null;
    const stripped = stripFileLineSuffix(inner);
    if (!stripped || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(stripped)) return null;
    if (stripped.includes('/') || /^[\w.-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(stripped)) {
      return { kind: 'file', filePath: stripped, displayTarget: trimmed };
    }

    return null;
  }

  function cleanPreviewText(raw) {
    let s = String(raw ?? '').trim();
    if (!s) return '';
    let httpCode = '';
    const looksJson = /^\s*[\{\[]/.test(s) || /"message"\s*:/.test(s);
    const lead = /^(?:HTTP\s+)?([45]\d\d)\s*(?:[:·-]\s*)?/i.exec(s);
    if (lead && (looksJson || /^HTTP\s+/i.test(s) || /^\s*[45]\d\d\s*:/.test(s))) {
      httpCode = `HTTP ${lead[1]}`;
      s = s.slice(lead[0].length).trim();
    }
    const jsonStart = s.indexOf('{');
    if (jsonStart !== -1) {
      const jsonPart = s.slice(jsonStart);
      let extracted = '';
      try {
        const parsed = JSON.parse(jsonPart);
        if (typeof parsed === 'string') extracted = parsed;
        else if (parsed && typeof parsed === 'object') {
          const cand = parsed.message ?? parsed.error?.message ?? parsed.error ?? parsed.detail ?? parsed.msg ?? '';
          extracted = typeof cand === 'string' ? cand : (cand ? JSON.stringify(cand) : '');
        }
      } catch {
        extracted = '';
      }
      if (!extracted) {
        const mm = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(s);
        if (mm) {
          try { extracted = JSON.parse(`"${mm[1]}"`); } catch { extracted = mm[1]; }
        } else {
          const mmOpen = /"message"\s*:\s*"([^"]*)/.exec(s);
          if (mmOpen) extracted = mmOpen[1];
        }
      }
      if (!extracted) {
        const em = /"error"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(s);
        if (em) {
          try { extracted = JSON.parse(`"${em[1]}"`); } catch { extracted = em[1]; }
        }
      }
      if (extracted) s = extracted;
      else if (httpCode || looksJson) {
        s = s.replace(/^\{+|\}+$/g, '').replace(/\s*,\s*/g, ' · ').replace(/"/g, '').trim();
      }
    }
    s = s
      .replace(/```[a-zA-Z0-9_-]*\s*/g, ' ')
      .replace(/!?\[([^\]]+)\]\((?:<[^>]+>|[^)\n]+)\)/g, '$1')
      .replace(/!?\[([^\]]+)\]\([^)\n]*$/g, '$1')
      .replace(/`/g, '')
      .replace(/^\s*#{1,6}\s*/gm, '')
      .replace(/\*\*/g, '')
      .replace(/__/g, '')
      .replace(/~~/g, '')
      .replace(/(^|[^*])\*(?!\s|\*)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1$2')
      .replace(/^\s*(?:>\s*|[-*]\s+)/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (httpCode) s = s ? `${httpCode} · ${s}` : httpCode;
    return s;
  }

  return {
    formatFilePathParts,
    isGlobReadEvent,
    isPseudoPermissionEvent,
    classifyMdLink,
    cleanPreviewText,
    cleanRunTitle,
    extractEditedFallbackPath,
    collectChangedFiles,
    summarizeExploreGroup,
    thoughtDurationMs,
    isMicroThought,
    buildTraceItems,
    compactTraceItems,
  };
})();
if (typeof globalThis !== 'undefined') globalThis.__DSH_DETAIL_LOGIC__ = DshDetailLogic;

// Pure, DOM-free hybrid-hierarchy pixel whale role resolver (mirrored from @agy-dsh-collab/shared/ui-logic).
const DshWhaleLogic = (() => {
  const WHALE_DEPT_LABELS = {
    eng: 'Eng',
    dispatch: 'Dispatch',
    data: 'Data',
    qa: 'QA',
    ops: 'Ops',
    perf: 'Perf',
    research: 'Research',
    design: 'Design',
    security: 'Security',
    docs: 'Docs',
    general: 'General',
  };

  const SPECIFIC_DEPT_PATTERNS = [
    ['security', /(?:^|[-_@\s/:(),&])(?:sec|security|auth|oauth|crypto|perm|permission|guard|policy|firewall|pentest|vuln)(?:$|[-_@\s/:(),&])|安全|权限|合规|风控/],
    ['perf', /(?:^|[-_@\s/:(),&])(?:perf|performance|opt|optimize|bench|benchmark|speed|fast|cache|bundle|refactor|cleanup|prune|migration|migrate|turbo)(?:$|[-_@\s/:(),&])|性能|优化|重构|压测|提速/],
    ['data', /(?:^|[-_@\s/:(),&])(?:data|ml|ai|model|quant|analytics|stats|sql|etl|sim|spice|spectre|eda|circuit|analog|signal|dataset)(?:$|[-_@\s/:(),&])|数据|算法|模型|仿真|分析/],
    ['docs', /(?:^|[-_@\s/:(),&])(?:doc|docs|writer|readme|changelog|i18n|l10n|locale|translate|copy|pm|product|guide|manual|wiki)(?:$|[-_@\s/:(),&])|文档|翻译|本地化|产品|文案/],
    ['ops', /(?:^|[-_@\s/:(),&])(?:ops|devops|release|deploy|git|worktree|captain|sre|ci|cd)(?:$|[-_@\s/:(),&])|运维|发版|发布|船长/],
    ['qa', /(?:^|[-_@\s/:(),&])(?:qa|test|tests|verify|verifier|audit|auditor|review|reviewer|check|lint|bug|debug)(?:$|[-_@\s/:(),&])|测试|验收|审校|审计/],
    ['design', /(?:^|[-_@\s/:(),&])(?:ui|ux|fe|frontend|design|css|style|styles|visual|graph|sonar|sidecar|theme|polish|avatar|icon|whale|app-ui)(?:$|[-_@\s/:(),&])|前端|视觉|界面|设计/],
    ['research', /(?:^|[-_@\s/:(),&])(?:research|researcher|arch|architect|spec|plan|planner|analyst|study|survey|paper)(?:$|[-_@\s/:(),&])|调研|架构|研究|规划/],
    ['eng', /(?:^|[-_@\s/:(),&])(?:eng|engineer|backend|be|core|api|db|server|mcp|sdk|parser|runtime|code|impl|patch)(?:$|[-_@\s/:(),&])|后端|研发|工程|核心/],
    ['dispatch', /(?:^|[-_@\s/:(),&])(?:dispatch|dispatcher|coord|router|triage|relay|swarm|dsh-supervisor)(?:$|[-_@\s/:(),&])|调度|总控|协同|派单/],
  ];

  const EXPLICIT_SPECIFIC_DEPT_RE =
    /(?:supervisor|dept)[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs)\b/;
  const EXPLICIT_ANY_DEPT_RE =
    /(?:supervisor|dept)[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs|general)\b/;
  const EXPLICIT_KIND_DEPT_RE =
    /^dept[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs)\b/;
  const GENERIC_SUPERVISOR_NAME_RE = /^(?:supervisor|dsh-supervisor|swarm-supervisor)$/;
  const GENERIC_WORKER_NAME_RE = /^(?:worker|member|executor|dsh|agent|run|subagent|task[-_]?\w*)$/i;
  const BOSS_PROBE_RE = /(?:^|[-_@\s/:(),&])(?:boss|lead|coordinator|main-session)(?:$|[-_@\s/:(),&])/;

  function matchSpecificWhaleDept(probe) {
    const low = String(probe ?? '').toLowerCase();
    if (!low.trim()) return undefined;
    const explicit = EXPLICIT_SPECIFIC_DEPT_RE.exec(low);
    if (explicit && explicit[1]) return explicit[1];
    for (const [dept, pattern] of SPECIFIC_DEPT_PATTERNS) {
      if (pattern.test(low)) return dept;
    }
    return undefined;
  }

  function resolveSupervisorDept(name, kindOrRole) {
    const lowName = String(name ?? '').trim().replace(/^@+/, '').toLowerCase();
    const lowExtra = String(kindOrRole ?? '').trim().toLowerCase();
    const explicitExtra = EXPLICIT_ANY_DEPT_RE.exec(lowExtra);
    if (explicitExtra && explicitExtra[1]) return explicitExtra[1];
    const explicitName = EXPLICIT_ANY_DEPT_RE.exec(lowName);
    if (explicitName && explicitName[1]) return explicitName[1];
    if (lowName && !GENERIC_SUPERVISOR_NAME_RE.test(lowName)) {
      const byName = matchSpecificWhaleDept(lowName);
      if (byName) return byName;
    }
    const byExtra = matchSpecificWhaleDept(lowExtra);
    if (byExtra) return byExtra;
    if (lowName === 'dsh-supervisor' || lowName === 'swarm-supervisor') return 'dispatch';
    return 'general';
  }

  function resolveWhaleRole(input) {
    const rawName = String(input?.name ?? '').trim().replace(/^@+/, '');
    const rawRole = String(input?.role ?? '').trim();
    const rawKind = String(input?.kind ?? '').trim();
    const rawLineage = String(input?.lineageRole ?? '').trim();
    const lowName = rawName.toLowerCase();
    const lowRole = rawRole.toLowerCase();
    const lowKind = rawKind.toLowerCase();
    const lowLineage = rawLineage.toLowerCase();

    const bossProbe = `${lowName} ${lowRole} ${lowKind}`.trim();
    if (
      lowKind === 'boss' ||
      lowKind === 'lead' ||
      lowKind === 'coordinator' ||
      lowName === 'coordinator' ||
      BOSS_PROBE_RE.test(bossProbe)
    ) {
      return { whaleKind: 'boss', tier: 'boss' };
    }

    if (
      lowKind === 'supervisor' ||
      /^supervisor[-_\s:]/.test(lowKind) ||
      /supervisor/.test(lowName) ||
      /supervisor/.test(lowRole) ||
      /supervisor/.test(lowKind)
    ) {
      const dept = resolveSupervisorDept(rawName, `${rawRole} ${rawKind}`.trim());
      return {
        whaleKind: `supervisor-${dept}`,
        tier: 'supervisor',
        dept,
        deptLabel: WHALE_DEPT_LABELS[dept],
      };
    }

    if (
      lowKind === 'subagent' ||
      lowKind === 'swarm-worker' ||
      lowLineage === 'swarm-worker' ||
      lowLineage === 'subagent'
    ) {
      return { whaleKind: 'subagent', tier: 'worker' };
    }

    const explicitKind = EXPLICIT_KIND_DEPT_RE.exec(lowKind);
    let dept = explicitKind && explicitKind[1] ? explicitKind[1] : undefined;
    if (!dept && lowName && !GENERIC_WORKER_NAME_RE.test(lowName)) {
      dept = matchSpecificWhaleDept(lowName);
    }
    if (!dept && lowRole) {
      dept = matchSpecificWhaleDept(lowRole);
    }
    if (dept) {
      return {
        whaleKind: `dept-${dept}`,
        tier: 'dept-worker',
        dept,
        deptLabel: WHALE_DEPT_LABELS[dept],
      };
    }
    return { whaleKind: lowKind === 'dsh' ? 'dsh' : 'executor', tier: 'worker' };
  }

  function appendDeptToRoleLabel(roleText, dept) {
    const base = String(roleText ?? '').trim();
    if (!dept) return base;
    const label = WHALE_DEPT_LABELS[dept];
    if (!base) return label;
    const re = new RegExp(`(?:^|[\\s·/_():&-]|[^a-z0-9])${label}(?:$|[\\s·/_():&-]|[^a-z0-9])`, 'i');
    return re.test(base) ? base : `${base} · ${label}`;
  }

  function resolveSonarWhaleKind(pod, run) {
    const res = resolveWhaleRole({
      name: run?.memberName,
      role: run?.role,
      kind: run?.kind || 'executor',
      lineageRole: run?.lineageRole,
    });
    if (res.tier === 'boss' || res.tier === 'supervisor' || res.tier === 'dept-worker') {
      return res.whaleKind;
    }
    if (res.whaleKind === 'subagent') {
      return 'subagent';
    }
    const podDept = pod && pod.title ? matchSpecificWhaleDept(String(pod.title)) : undefined;
    if (podDept) return `dept-${podDept}`;
    return 'executor';
  }

  function resolveBoardAuthorRole(author, authorKind, boardMembers, aggMembers, runs) {
    const key = String(author ?? '').trim().replace(/^@+/, '').toLowerCase();
    let role = '';
    let kind = String(authorKind ?? '').trim();
    let lineageRole = '';
    const apply = (r, k, lr) => {
      if (!role && r) role = String(r);
      if (!kind && k) kind = String(k);
      if (!lineageRole && lr) lineageRole = String(lr);
    };
    if (key) {
      for (const bm of Array.isArray(boardMembers) ? boardMembers : []) {
        const bk = String(bm?.name ?? '').trim().replace(/^@+/, '').toLowerCase();
        if (bk === key) apply(bm.role, bm.kind, bm.lineageRole);
      }
      for (const am of Array.isArray(aggMembers) ? aggMembers : []) {
        const ak = String(am?.name ?? '').trim().replace(/^@+/, '').toLowerCase();
        if (ak === key) apply(am.role, am.kind, am.lineageRole);
      }
      for (const run of Array.isArray(runs) ? runs : []) {
        const rk = String(run?.memberName ?? '').trim().replace(/^@+/, '').toLowerCase();
        if (rk === key) apply(run.role, 'executor', run.lineageRole);
      }
    }
    return resolveWhaleRole({ name: author, role, kind: kind || undefined, lineageRole: lineageRole || undefined });
  }

  return {
    WHALE_DEPT_LABELS,
    matchSpecificWhaleDept,
    resolveSupervisorDept,
    resolveWhaleRole,
    appendDeptToRoleLabel,
    resolveSonarWhaleKind,
    resolveBoardAuthorRole,
  };
})();
if (typeof globalThis !== 'undefined') globalThis.__DSH_WHALE_LOGIC__ = DshWhaleLogic;

const DshBoardTreeLogic = (() => {
  function normalizeBoardChannel(raw) {
    return String(raw ?? '').trim().replace(/^#+/, '') || 'main';
  }

  function wsShort(cwd) {
    const cleaned = String(cwd ?? '').trim().replace(/[\\/]+$/, '');
    if (!cleaned) return '';
    const parts = cleaned.split(/[\\/]/);
    return parts[parts.length - 1] || cleaned;
  }

  function normPathKey(cwd) {
    return String(cwd ?? '').trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  }

  function resolveBoardMeta(board, runs, sessions, projects) {
    const rList = Array.isArray(runs) ? runs : [];
    const sList = Array.isArray(sessions) ? sessions : [];
    const pList = Array.isArray(projects) ? projects : [];
    const matchedRun = rList.find((r) => r && r.boardId === board?.boardId) || null;
    const cwd = String(board?.cwd || matchedRun?.cwd || '').trim();
    const convId =
      String(board?.agyConversationId || matchedRun?.rootConversationId || matchedRun?.agyConversationId || '').trim() ||
      'unassigned';
    const sessObj = convId !== 'unassigned' ? sList.find((s) => s && s.conversationId === convId) : null;
    const title =
      convId === 'unassigned'
        ? 'Other / Standalone Boards'
        : String(
            board?.agyConversationTitle ||
              sessObj?.title ||
              matchedRun?.agyConversationTitle ||
              `Session ${convId.slice(0, 8)}`,
          ).trim();

    let projectId =
      String(board?.agyProjectId || matchedRun?.agyProjectId || sessObj?.projectId || '').trim() || 'unassigned';
    const projObj = projectId !== 'unassigned' ? pList.find((p) => p && p.projectId === projectId) : null;
    let projectName =
      projectId === 'unassigned'
        ? 'Other / Unassigned'
        : String(
            board?.agyProjectName ||
              matchedRun?.agyProjectName ||
              sessObj?.projectName ||
              projObj?.projectName ||
              `Project ${projectId.slice(0, 8)}`,
          ).trim();
    if (projectId === 'unassigned' && cwd) {
      projectId = `ws:${normPathKey(cwd)}`;
      projectName = wsShort(cwd) || cwd;
    }
    const members = Array.isArray(board?.members) ? board.members : [];
    const helpCount = Number(board?.activeHelpCount) || 0;
    const active =
      helpCount > 0 || members.some((m) => m && (m.status === 'active' || m.status === 'needs_assistance'));
    return { projectId, projectName, convId, title, cwd, active, helpCount };
  }

  function filterBoards(boards, query, workspace, runs, sessions, projects) {
    const list = Array.isArray(boards) ? boards.filter(Boolean) : [];
    const q = String(query ?? '').trim().toLowerCase();
    const wsKey = workspace ? normPathKey(workspace) : '';
    return list.filter((b) => {
      const meta = resolveBoardMeta(b, runs, sessions, projects);
      if (wsKey && normPathKey(meta.cwd) !== wsKey) return false;
      if (q) {
        const memNames = (Array.isArray(b.members) ? b.members : []).map((m) => m?.name || '').join(' ');
        const hay = `${b.boardId || ''} ${meta.projectName} ${meta.title} ${meta.cwd} ${memNames}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function buildGlobalBoardTree(boards, runs, sessions, projects, opts = {}) {
    const filtered = filterBoards(boards, opts.query, opts.workspace, runs, sessions, projects);
    const pOrder = [];
    for (const p of Array.isArray(projects) ? projects : []) {
      if (p?.projectId && !pOrder.includes(p.projectId)) pOrder.push(p.projectId);
    }
    const sOrder = [];
    for (const s of Array.isArray(sessions) ? sessions : []) {
      if (s?.conversationId && !sOrder.includes(s.conversationId)) sOrder.push(s.conversationId);
    }

    const projMap = new Map();
    for (const b of filtered) {
      const meta = resolveBoardMeta(b, runs, sessions, projects);
      let pg = projMap.get(meta.projectId);
      if (!pg) {
        pg = {
          id: meta.projectId,
          name: meta.projectName,
          activeCount: 0,
          helpCount: 0,
          boardCount: 0,
          messageCount: 0,
          sessionsMap: new Map(),
        };
        projMap.set(meta.projectId, pg);
      }
      let sg = pg.sessionsMap.get(meta.convId);
      if (!sg) {
        sg = {
          id: meta.convId,
          name: meta.title,
          activeCount: 0,
          helpCount: 0,
          boardCount: 0,
          messageCount: 0,
          boards: [],
        };
        pg.sessionsMap.set(meta.convId, sg);
      }
      const msgCount = Number(b.messageCount) || 0;
      const helpCount = Number(b.activeHelpCount) || 0;
      pg.boardCount += 1;
      pg.messageCount += msgCount;
      pg.helpCount += helpCount;
      if (meta.active) pg.activeCount += 1;
      sg.boardCount += 1;
      sg.messageCount += msgCount;
      sg.helpCount += helpCount;
      if (meta.active) sg.activeCount += 1;
      sg.boards.push({ ...b, _meta: meta });
    }

    const idxOf = (arr, id) => {
      if (id === 'unassigned') return Number.MAX_SAFE_INTEGER;
      const i = arr.indexOf(id);
      return i === -1 ? Number.MAX_SAFE_INTEGER - 1 : i;
    };

    const orderedProjects = [...projMap.values()]
      .sort((a, b) => idxOf(pOrder, a.id) - idxOf(pOrder, b.id) || a.name.localeCompare(b.name))
      .map((pg) => ({
        id: pg.id,
        name: pg.name,
        activeCount: pg.activeCount,
        helpCount: pg.helpCount,
        boardCount: pg.boardCount,
        messageCount: pg.messageCount,
        sessions: [...pg.sessionsMap.values()]
          .sort((a, b) => idxOf(sOrder, a.id) - idxOf(sOrder, b.id) || a.name.localeCompare(b.name))
          .map((sg) => ({
            ...sg,
            boards: sg.boards.sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0)),
          })),
      }));

    return { projects: orderedProjects };
  }

  function computeInitialProviderOrder(providers, checkedKeys) {
    const list = Array.isArray(providers) ? providers : [];
    const checkedSet =
      checkedKeys && typeof checkedKeys.has === 'function'
        ? checkedKeys
        : new Set(Array.isArray(checkedKeys) ? checkedKeys : []);
    const checked = [];
    const rest = [];
    for (const prov of list) {
      const hasChecked = (Array.isArray(prov?.models) ? prov.models : []).some((m) => {
        const key = m?.modelKey || (m?.provider && m?.id ? `${m.provider}/${m.id}` : `${prov?.provider || ''}/${m?.id || ''}`);
        return checkedSet.has(key);
      });
      if (hasChecked) checked.push(prov.provider);
      else rest.push(prov.provider);
    }
    return [...checked, ...rest];
  }

  function orderModelProviders(providers, pinnedOrder) {
    const list = Array.isArray(providers) ? providers : [];
    const order = Array.isArray(pinnedOrder) ? pinnedOrder : [];
    if (order.length === 0) return list.slice();
    const rank = new Map();
    order.forEach((id, idx) => rank.set(id, idx));
    return list
      .map((p, idx) => ({ p, idx }))
      .sort((a, b) => {
        const ra = rank.has(a.p.provider) ? rank.get(a.p.provider) : Number.MAX_SAFE_INTEGER;
        const rb = rank.has(b.p.provider) ? rank.get(b.p.provider) : Number.MAX_SAFE_INTEGER;
        return ra !== rb ? ra - rb : a.idx - b.idx;
      })
      .map((x) => x.p);
  }

  function applyOptimisticModelPolicy(sm, models, defaultModelKey) {
    const nextModels = (Array.isArray(models) ? models : []).map((m) => ({ ...m }));
    const defKey =
      defaultModelKey && nextModels.some((m) => m.modelKey === defaultModelKey)
        ? defaultModelKey
        : nextModels[0]?.modelKey || '';
    const defEntry = nextModels.find((m) => m.modelKey === defKey);
    const nextDefaults = defEntry
      ? {
          provider: defEntry.provider,
          model: defEntry.model,
          modelKey: defEntry.modelKey,
          ...(defEntry.reasoningEffort ? { reasoningEffort: defEntry.reasoningEffort } : {}),
        }
      : sm?.defaults;
    return {
      ...sm,
      policy: { ...(sm?.policy || {}), defaultModelKey: defKey, models: nextModels },
      defaults: nextDefaults,
    };
  }

  function enterBoardFromGraphState(cur, opts = {}) {
    const c = cur || {};
    const o = opts || {};
    const curBoardId = c.selectedBoardId || '';
    const curChannel = c.boardChannel || '';
    const boardTabSaved = c.boardFromGraph
      ? c.boardTabSaved || { selectedBoardId: '', boardAuthor: '', boardChannel: '', boardSearch: '' }
      : {
          selectedBoardId: curBoardId,
          boardAuthor: c.boardAuthor || '',
          boardChannel: curChannel,
          boardSearch: c.boardSearch || '',
        };
    const nextBoardId = o.boardId || curBoardId;
    const nextAuthor = String(o.author || '');
    const needsReload = nextBoardId !== curBoardId || Boolean(curChannel);
    return {
      selectedBoardId: nextBoardId,
      boardAuthor: nextAuthor,
      boardChannel: '',
      boardSearch: '',
      boardFromGraph: true,
      boardTabSaved,
      needsReload,
    };
  }

  function restoreBoardTabState(cur) {
    if (!cur?.boardFromGraph) {
      return { changed: false, needsReload: false };
    }
    const saved = cur.boardTabSaved || {
      selectedBoardId: '',
      boardAuthor: '',
      boardChannel: '',
      boardSearch: '',
    };
    const nextBoardId = saved.selectedBoardId || '';
    const nextChannel = saved.boardChannel || '';
    const needsReload =
      nextBoardId !== (cur.selectedBoardId || '') || nextChannel !== (cur.boardChannel || '');
    return {
      changed: true,
      needsReload,
      selectedBoardId: nextBoardId,
      boardAuthor: saved.boardAuthor || '',
      boardChannel: nextChannel,
      boardSearch: saved.boardSearch || '',
      boardFromGraph: false,
      boardTabSaved: null,
    };
  }

  function resolveBoardPollTarget(cur) {
    const c = cur || {};
    let targetBoardId = '';
    let channel = '';
    if (c.activeTab === 'graph' && c.graphView === 'board') {
      targetBoardId = c.graphBoardId || c.selectedBoardId || c.boards?.[0]?.boardId || '';
      channel = '';
    } else if (c.activeTab === 'board') {
      targetBoardId = c.selectedBoardId || '';
      channel = targetBoardId ? c.boardChannel || '' : '';
    } else {
      return { targetBoardId: '', channel: '', wantBoardData: false, cacheKey: '' };
    }
    return {
      wantBoardData: Boolean(targetBoardId),
      targetBoardId,
      channel,
      cacheKey: targetBoardId ? `${targetBoardId}\0${channel}` : '',
    };
  }

  return {
    normalizeBoardChannel,
    wsShort,
    resolveBoardMeta,
    filterBoards,
    buildGlobalBoardTree,
    computeInitialProviderOrder,
    orderModelProviders,
    applyOptimisticModelPolicy,
    enterBoardFromGraphState,
    restoreBoardTabState,
    resolveBoardPollTarget,
  };
})();
if (typeof globalThis !== 'undefined') globalThis.__DSH_BOARD_TREE_LOGIC__ = DshBoardTreeLogic;

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
(() => {
  const LONG_POLL_MS = 25000;
  const BACKOFF_MS = [2000, 5000, 10000];
  const $ = (id) => document.getElementById(id);
  function isHidden() { return Boolean(document.hidden || window.innerWidth === 0 || window.innerHeight === 0); }
  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }
  const urlParams = new URLSearchParams(location.search);
  const currentConv = () => window.sidecar?.conversationId || urlParams.get('conversationId') || '';

  const state = {
    view: 'loading', // loading | board | empty
    mode: 'list',    // list | detail
    activeTab: 'runs', // overview | runs | members | graph | models | tasks | board
    tabChosen: false,
    graphView: 'sonar', // 'sonar' | 'lineage' | 'board'
    graphScope: 'latest', // 'latest' | 'all'
    graphHideFailed: false,
    sonarZoom: 1,
    sonarPanX: 0,
    sonarPanY: 0,
    sonarSelectedPodId: '',
    sonarExpandArchive: false,
    sonarLod: 'standard',
    lineageZoom: 1,
    lineagePanX: 0,
    lineagePanY: 0,
    boardGraphZoom: 1,
    boardGraphPanX: 0,
    boardGraphPanY: 0,
    inspectorHeight: 0,
    sessionPlan: null,
    planSig: '',
    projects: [],
    sessions: [],
    collapsedProjects: new Set(),
    collapsedSessions: new Set(),
    statusFilter: 'ALL',
    workspace: '',
    search: '',
    scope: 'global', // 'session' | 'global'
    conversationId: currentConv(),
    conversationTitle: '',
    totalGlobalRuns: 0,
    runs: [],
    members: [],
    teamTasks: [],
    boards: [],
    selectedBoardId: '',
    graphBoardId: '',
    boardFromGraph: false,
    boardTabSaved: null,
    boardChannel: '',
    boardSearch: '',
    boardDirSearch: '',
    boardAuthor: '',
    boardFollow: true,
    boardLastSeq: 0,
    pendingBoardJump: 0,
    expandedBoardSeqs: new Set(),
    boardData: null,
    boardDataKey: '',
    boardEtag: '',
    workspaces: [],
    runsEtag: '',
    selectedTaskId: '',
    run: null,
    events: [],
    afterSeq: -1,
    timelineEtag: '',
    groupOpen: true,
    collapsedThoughtIds: new Set(),
    expandedThoughtIds: new Set(),
    expandedExploreGroups: new Set(),
    traceFilter: 'all',
    traceShowAll: false,
    promptOpen: false,
    changedFilesOpen: true,
    changedFilesShowAll: false,
    expandedThoughtGroups: new Set(),
    expandedEditGroups: new Set(),
    expandedChangedPaths: new Set(),
    diffsByPath: new Map(),
    loadingPaths: new Set(),
    expandedIds: new Set(),
    detailsById: new Map(),
    diffsById: new Map(),
    loadingIds: new Set(),
    selectMode: false,
    selectedTaskIds: new Set(),
    confirmKind: '', // '' | 'selected' | 'completed' | 'delete'
    modelCatalog: null,
    sessionModels: null,
    sessionLocked: false,
    modelsSearch: '',
    modelsCheckedOnly: false,
    modelsProviderOrder: [],
    modelsLoadedForConv: '',
    modelPopoverOpen: false,
    modelSaving: false,
    modelsLoading: false,
    modelError: '',
    lastPolicySig: '',
    lastSessionLocked: null,
    overviewProgOpen: true,
    expandedThreads: new Set(),
    retiredMembersOpen: null,
  };
  let graphRenderedWidth = 0;
  let sonarLastBaseVb = null;
  let sonarLastLayout = null;
  let lineageLastLayout = null;
  let sonarSuppressClick = false;
  let sonarDragState = null;
  let inspResizeState = null;

  const FALLBACK_CATALOG = {
    provider: 'deepseek-official',
    source: 'fallback',
    defaults: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
    models: [
      {
        id: 'deepseek-flash',
        name: 'DeepSeek-V4.1-Flash',
        contextWindow: 1048576,
        defaultMaxTokens: 256000,
        supportsMultimodal: true,
        reasoning: {
          efforts: [
            { id: 'off', description: 'Use for simple tasks that do not need reasoning.' },
            { id: 'low', description: 'Prefer for routine or latency-sensitive tasks.' },
            { id: 'high', description: 'The default balance for most tasks.' },
            { id: 'max', description: 'Reserve for the hardest quality-first tasks.' },
          ],
        },
      },
      {
        id: 'deepseek-v4-pro',
        name: 'DeepSeek-V4-Pro',
        contextWindow: 1048576,
        defaultMaxTokens: 256000,
        supportsMultimodal: false,
        reasoning: {
          efforts: [
            { id: 'off', description: 'Use for simple tasks that do not need reasoning.' },
            { id: 'low', description: 'Prefer for routine or latency-sensitive tasks.' },
            { id: 'high', description: 'The default balance for most tasks.' },
            { id: 'max', description: 'Reserve for the hardest quality-first tasks.' },
          ],
        },
      },
    ],
  };

  function applyConversationWidth(width) {
    if (width === 'narrow' || width === 'default' || width === 'wide' || width === 'fill') {
      if (document.documentElement.dataset.width !== width) {
        document.documentElement.dataset.width = width;
      }
    }
  }

  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const theme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
  }
  syncScheme();
  new MutationObserver(syncScheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  function apiFetch(path, init) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    return f(path, init);
  }

  async function getJson(path, signal) {
    const res = await apiFetch(path, signal ? { method: 'GET', signal } : { method: 'GET' });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  async function postJson(path, body) {
    const res = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  async function postJsonResult(path, body) {
    const res = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  }

  let toastTimer;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function isActiveStatus(status) {
    return (
      status === 'RUNNING' ||
      status === 'WAITING_APPROVAL' ||
      status === 'WAITING_QUESTION' ||
      status === 'NEEDS_ASSISTANCE'
    );
  }

  const NEEDS_YOU_STATUSES = ['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'INTERRUPTED'];

  function needsYouRuns() {
    return state.runs.filter((r) => NEEDS_YOU_STATUSES.includes(r.status));
  }

  function needsYouReason(run) {
    if (!run) return '';
    if (run.status === 'WAITING_APPROVAL') {
      const pa = run.pendingApproval;
      if (pa) {
        const cmd = pa.command || pa.filePath || pa.reason || '';
        return `${pa.toolName || 'tool'}${cmd ? ` · ${cmd}` : ''}`;
      }
      return 'Waiting for approval';
    }
    if (run.status === 'WAITING_QUESTION') {
      const pq = run.pendingQuestion;
      const first = pq?.questions?.[0];
      return first?.question || first?.header || 'Waiting for your answer';
    }
    if (run.status === 'NEEDS_ASSISTANCE') {
      return run.pendingAssistance?.blocker || 'Needs assistance';
    }
    if (run.status === 'INTERRUPTED') {
      return run.error || 'Host MCP server exited while active';
    }
    return '';
  }

  function formatCompactTokens(n, opts) {
    const v = Number(n) || 0;
    if (opts && opts.omitZero && v <= 0) return '';
    let formatted;
    if (v >= 1e9) {
      formatted = `${v >= 1e10 ? Math.round(v / 1e9) : Number((v / 1e9).toFixed(1))}B`;
    } else if (v >= 1e6) {
      formatted = `${v >= 1e8 ? Math.round(v / 1e6) : Number((v / 1e6).toFixed(1))}M`;
    } else if (v >= 1e3) {
      formatted = `${v >= 1e5 ? Math.round(v / 1e3) : Number((v / 1e3).toFixed(1))}K`;
    } else {
      formatted = String(Math.round(v));
    }
    return opts && opts.unit === false ? formatted : `${formatted} tok`;
  }

  function formatCompactModel(provider, model, effort) {
    const rawProvider = String(provider || '').trim();
    const eff = String(effort || '').trim();
    let m = String(model || '').trim();
    if (rawProvider) {
      const lp = rawProvider.toLowerCase();
      const lm = m.toLowerCase();
      if (lm.startsWith(`${lp}/`)) m = m.slice(rawProvider.length + 1).trim();
      else if (lm.startsWith(`${lp} / `)) m = m.slice(rawProvider.length + 3).trim();
    } else if (m.includes('/')) {
      m = m.slice(m.indexOf('/') + 1).trim();
    }
    m = m.replace(/^deepseek-official\s*\/\s*/i, '');
    let shortProv = '';
    if (rawProvider && rawProvider !== 'deepseek-official') {
      shortProv = rawProvider.replace(/^deepseek-/i, '');
    }
    const shortModel = m
      .replace(/^deepseek-/i, '')
      .replace(/\bv(\d+)-(\d+)\b/gi, 'v$1.$2');
    return [shortProv, shortModel, eff].filter(Boolean).join(' · ');
  }

  function cleanRunTitle(runOrRaw) {
    return DshDetailLogic.cleanRunTitle(runOrRaw);
  }

  function cleanPreviewText(raw) {
    return DshDetailLogic.cleanPreviewText(raw);
  }

  function runTimestampMs(r) {
    return DshSonarLogic.runTimestampMs(r);
  }

  function pickBetterRun(a, b) {
    return DshSonarLogic.pickBetterRun(a, b);
  }

  function isMemberActive(status) {
    return status === 'running' || status === 'waiting' || status === 'idle';
  }

  function formatStatusLabel(status) {
    const key = String(status || '').trim().toUpperCase();
    switch (key) {
      case 'RUNNING': return 'Running';
      case 'WAITING_APPROVAL': return 'Waiting Approval';
      case 'WAITING_QUESTION': return 'Waiting Question';
      case 'NEEDS_ASSISTANCE': return 'Needs Assistance';
      case 'INTERRUPTED': return 'Interrupted';
      case 'WAITING': return 'Waiting';
      case 'COMPLETED': return 'Completed';
      case 'FAILED': return 'Failed';
      case 'CANCELLED': return 'Cancelled';
      case 'IDLE': return 'Idle';
      case 'IN_PROGRESS': return 'In Progress';
      case 'PENDING': return 'Pending';
      default:
        return key
          ? key.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())
          : 'Unknown';
    }
  }

  function statusTagClass(status) {
    const key = String(status || '').trim().toUpperCase();
    if (key === 'RUNNING') return 'run-badge tag-running';
    if (key === 'COMPLETED') return 'run-badge tag-completed';
    if (key === 'WAITING_APPROVAL' || key === 'WAITING_QUESTION' || key === 'WAITING' || key === 'IN_PROGRESS') {
      return 'run-badge tag-waiting';
    }
    if (key === 'NEEDS_ASSISTANCE') return 'run-badge tag-help';
    if (key === 'INTERRUPTED') return 'run-badge tag-interrupted';
    if (key === 'FAILED') return 'run-badge tag-failed';
    if (key === 'CANCELLED') return 'run-badge tag-cancelled';
    if (key === 'IDLE' || key === 'PENDING') return 'run-badge tag-idle';
    return 'run-badge';
  }

  function formatRoleKindLabel(kind) {
    const k = String(kind || '').trim().toLowerCase();
    if (k === 'executor') return 'Executor';
    if (k === 'subagent') return 'DSH Subagent';
    if (k === 'team') return 'Team';
    return k ? k.charAt(0).toUpperCase() + k.slice(1) : '';
  }

  function roleTagClass(kind) {
    const k = String(kind || '').trim().toLowerCase();
    if (k === 'executor') return 'run-badge tag-executor';
    if (k === 'subagent') return 'run-badge tag-subagent';
    if (k === 'team') return 'run-badge tag-team';
    return 'run-badge';
  }

  function permissionBadgeHtml(mode) {
    if (!mode || mode === 'workspace-write') {
      return mode === 'workspace-write' ? '<span class="run-badge perm-ws" title="Permission: workspace-write">ws-write</span>' : '';
    }
    if (mode === 'read-only') return '<span class="run-badge perm-read" title="Permission: read-only">read-only</span>';
    if (mode === 'auto') return '<span class="run-badge perm-auto" title="Permission: auto-review EXP">auto EXP</span>';
    if (mode === 'danger-full-access') return '<span class="run-badge perm-full" title="Permission: danger-full-access (unrestricted)">full-access</span>';
    return `<span class="run-badge">${esc(mode)}</span>`;
  }

  function formatAgySubagentLabel(raw) {
    return DshSonarLogic.formatAgySubagentLabel(raw);
  }

  function lineageTagHtml(item) {
    if (!item || !item.lineageRole || item.lineageRole === 'direct') return '';
    const raw =
      String(item.lineageLabel || '').trim() ||
      (item.lineageRole === 'swarm-worker' ? 'via swarm' : 'via subagent');
    return `<span class="run-badge lineage-tag" title="Child session lineage">${esc(formatAgySubagentLabel(raw))}</span>`;
  }

  function worktreeTagHtml(item) {
    const wt = item?.worktree;
    if (!wt || !wt.branch) return '';
    const suffix = wt.status && wt.status !== 'active' ? ` (${wt.status})` : '';
    return `<span class="run-badge wt-tag" title="${esc(wt.worktreePath || 'Isolated git worktree')}">wt:${esc(wt.branch)}${esc(suffix)}</span>`;
  }

  function modelTagHtml(providerOrModel, modelOrEffort, maybeEffort) {
    let provider = '';
    let model = '';
    let effort = '';
    if (arguments.length >= 3) {
      provider = String(providerOrModel || '').trim();
      model = String(modelOrEffort || '').trim();
      effort = String(maybeEffort || '').trim();
    } else {
      model = String(providerOrModel || '').trim();
      effort = String(modelOrEffort || '').trim();
    }
    if (!model) return '';
    const compact = formatCompactModel(provider, model, effort);
    const rawTitle = `${provider ? `${provider} / ` : ''}${model}${effort ? ` · ${effort}` : ''}`;
    const isPro = model === 'deepseek-v4-pro' || (provider === 'deepseek-official' && model.includes('pro'));
    const isFlash = model === 'deepseek-flash' || (provider === 'deepseek-official' && !isPro);
    const cls = isPro
      ? 'run-badge tag-model-pro'
      : isFlash
        ? 'run-badge tag-model-flash'
        : 'run-badge tag-model-custom';
    return `<span class="${cls}" title="${esc(rawTitle)}">${esc(compact)}</span>`;
  }

  function statusDotClass(status) {
    const s = String(status || '').toUpperCase();
    if (s === 'RUNNING') return 'status-dot running';
    if (s === 'WAITING_APPROVAL' || s === 'WAITING_QUESTION' || s === 'NEEDS_ASSISTANCE' || s === 'WAITING' || s === 'IN_PROGRESS') {
      return 'status-dot waiting';
    }
    if (s === 'FAILED' || s === 'CANCELLED') return 'status-dot failed';
    return 'status-dot completed';
  }

  function memberDotState(status) {
    const s = String(status || '').trim().toLowerCase();
    if (!s) return '';
    if (s === 'running' || s === 'active' || s === 'in_progress') return 'running';
    if (s === 'completed' || s === 'done') return 'completed';
    if (s === 'failed' || s === 'cancelled') return 'failed';
    if (s === 'idle') return 'idle';
    return 'waiting';
  }

  const MINI_WHALE_MARKUP =
    '<rect x="8" y="2" width="1" height="1" fill="#FEF08A"/><rect x="8" y="3" width="1" height="1" fill="#FACC15"/><rect x="7" y="3" width="1" height="1" fill="#FEF08A"/><rect x="9" y="3" width="1" height="1" fill="#FEF08A"/><rect x="11" y="3" width="1" height="1" fill="#FB7185"/><rect x="5" y="4" width="1" height="1" fill="#34D399"/><rect x="6" y="6" width="6" height="1" fill="#1E294B"/><rect x="5" y="7" width="1" height="1" fill="#1E294B"/><rect x="6" y="7" width="4" height="1" fill="#BAE6FD"/><rect x="10" y="7" width="2" height="1" fill="#60A5FA"/><rect x="12" y="7" width="1" height="1" fill="#1E294B"/><rect x="15" y="7" width="2" height="1" fill="#1E294B"/><rect x="4" y="8" width="1" height="1" fill="#1E294B"/><rect x="5" y="8" width="3" height="1" fill="#BAE6FD"/><rect x="8" y="8" width="3" height="1" fill="#60A5FA"/><rect x="11" y="8" width="1" height="1" fill="#3B82F6"/><rect x="12" y="8" width="1" height="1" fill="#1E294B"/><rect x="14" y="8" width="1" height="1" fill="#1E294B"/><rect x="15" y="8" width="2" height="1" fill="#60A5FA"/><rect x="17" y="8" width="1" height="1" fill="#1E294B"/><rect x="3" y="9" width="1" height="1" fill="#1E294B"/><rect x="4" y="9" width="2" height="1" fill="#BAE6FD"/><rect x="6" y="9" width="3" height="1" fill="#60A5FA"/><rect x="9" y="9" width="4" height="1" fill="#3B82F6"/><rect x="13" y="9" width="1" height="1" fill="#1E294B"/><rect x="14" y="9" width="3" height="1" fill="#3B82F6"/><rect x="17" y="9" width="1" height="1" fill="#1E294B"/><rect x="3" y="10" width="1" height="1" fill="#1E294B"/><rect x="4" y="10" width="2" height="1" fill="#60A5FA"/><rect x="6" y="10" width="1" height="1" fill="#FFFFFF"/><rect x="7" y="10" width="1" height="1" fill="#111827"/><rect x="8" y="10" width="5" height="1" fill="#3B82F6"/><rect x="13" y="10" width="3" height="1" fill="#2563EB"/><rect x="16" y="10" width="2" height="1" fill="#1E294B"/><rect x="3" y="11" width="1" height="1" fill="#1E294B"/><rect x="4" y="11" width="1" height="1" fill="#60A5FA"/><rect x="5" y="11" width="1" height="1" fill="#3B82F6"/><rect x="6" y="11" width="2" height="1" fill="#111827"/><rect x="8" y="11" width="5" height="1" fill="#3B82F6"/><rect x="13" y="11" width="2" height="1" fill="#2563EB"/><rect x="15" y="11" width="1" height="1" fill="#1E294B"/><rect x="3" y="12" width="1" height="1" fill="#1E294B"/><rect x="4" y="12" width="1" height="1" fill="#3B82F6"/><rect x="5" y="12" width="2" height="1" fill="#FDA4AF"/><rect x="7" y="12" width="5" height="1" fill="#3B82F6"/><rect x="12" y="12" width="2" height="1" fill="#2563EB"/><rect x="14" y="12" width="1" height="1" fill="#1E294B"/><rect x="4" y="13" width="1" height="1" fill="#1E294B"/><rect x="5" y="13" width="6" height="1" fill="#F0F9FF"/><rect x="11" y="13" width="2" height="1" fill="#2563EB"/><rect x="13" y="13" width="1" height="1" fill="#1E294B"/><rect x="5" y="14" width="1" height="1" fill="#1E294B"/><rect x="6" y="14" width="5" height="1" fill="#F0F9FF"/><rect x="11" y="14" width="1" height="1" fill="#2563EB"/><rect x="12" y="14" width="1" height="1" fill="#1E294B"/><rect x="6" y="15" width="6" height="1" fill="#1E294B"/>';

  function miniWhaleSvg(size = 12) {
    const sz = Number(size) || 12;
    return `<svg class="mini-whale" width="${sz}" height="${sz}" viewBox="0 0 20 20" shape-rendering="crispEdges" aria-hidden="true">${MINI_WHALE_MARKUP}</svg>`;
  }

  function hashNameIndex(name, mod) {
    const s = String(name || '').toLowerCase();
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % Math.max(1, mod);
  }

  const WHALE_HUES = [152, 8, 198, 268, 36, 332, 174, 224, 98, 350, 212, 24];

  function hsl2hex(h, s, l) {
    const hue = (((Number(h) || 0) % 360) + 360) % 360;
    const sat = Math.max(0, Math.min(100, Number(s) || 0)) / 100;
    const lig = Math.max(0, Math.min(100, Number(l) || 0)) / 100;
    const c = (1 - Math.abs(2 * lig - 1)) * sat;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = lig - c / 2;
    let r = 0;
    let g = 0;
    let b = 0;
    if (hue < 60) [r, g, b] = [c, x, 0];
    else if (hue < 120) [r, g, b] = [x, c, 0];
    else if (hue < 180) [r, g, b] = [0, c, x];
    else if (hue < 240) [r, g, b] = [0, x, c];
    else if (hue < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    const hex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0').toUpperCase();
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  }

  function shiftHue(h, target, amount) {
    const base = (((Number(h) || 0) % 360) + 360) % 360;
    const tgt = (((Number(target) || 0) % 360) + 360) % 360;
    let diff = tgt - base;
    if (diff > 180) diff -= 360;
    if (diff < -180) diff += 360;
    const mixed = base + diff * (Number(amount) || 0);
    return ((mixed % 360) + 360) % 360;
  }

  const SUPERVISOR_PALETTES = {
    dispatch: { hi: '#FEF08A', mid: '#EAB308', sh: '#A16207', ol: '#2D240B', belly: '#FEFCE8', blush: '#FDA4AF', tint: '#eab308' },
    eng: { hi: '#FDBA74', mid: '#F97316', sh: '#C2410C', ol: '#2C1810', belly: '#FFF7ED', blush: '#FDA4AF', tint: '#f97316' },
    design: { hi: '#FDA4AF', mid: '#F43F5E', sh: '#BE123C', ol: '#33121E', belly: '#FFF1F2', blush: '#FDE68A', tint: '#f43f5e' },
    qa: { hi: '#6EE7B7', mid: '#10B981', sh: '#047857', ol: '#0B2B22', belly: '#ECFDF5', blush: '#FDA4AF', tint: '#10b981' },
    research: { hi: '#D8B4FE', mid: '#9333EA', sh: '#6B21A8', ol: '#26123B', belly: '#FAF5FF', blush: '#FDA4AF', tint: '#9333ea' },
    ops: { hi: '#7DD3FC', mid: '#0284C7', sh: '#0369A1', ol: '#0C2438', belly: '#F0F9FF', blush: '#FDA4AF', tint: '#0284c7' },
    security: { hi: '#CBD5E1', mid: '#64748B', sh: '#334155', ol: '#0F172A', belly: '#F8FAFC', blush: '#FDA4AF', tint: '#64748b' },
    data: { hi: '#D9F99D', mid: '#84CC16', sh: '#4D7C0F', ol: '#1A2E05', belly: '#F7FEE7', blush: '#FDA4AF', tint: '#84cc16' },
    perf: { hi: '#A5B4FC', mid: '#6366F1', sh: '#4338CA', ol: '#1E1B4B', belly: '#EEF2FF', blush: '#FDA4AF', tint: '#6366f1' },
    docs: { hi: '#DEC2AA', mid: '#B07D5B', sh: '#7D5136', ol: '#2D1C12', belly: '#FFFBF7', blush: '#FDA4AF', tint: '#b07d5b' },
    general: { hi: '#9AD4CF', mid: '#4EA3A0', sh: '#2F6F6D', ol: '#102C2B', belly: '#F3FCFB', blush: '#FDA4AF', tint: '#4ea3a0' },
  };

  function resolveSupervisorDept(name, kind) {
    return DshWhaleLogic.resolveSupervisorDept(name, kind);
  }

  function whalePalette(name, kind, status) {
    const k = String(kind || '').toLowerCase();
    const low = String(name || '').trim().replace(/^@+/, '').toLowerCase();
    const roleProbe = `${low} ${k}`.trim();
    const st = String(status || '').trim().toLowerCase();
    const isBoss =
      k === 'boss' ||
      k === 'lead' ||
      k === 'coordinator' ||
      low === 'coordinator' ||
      /(?:^|[-_@\s/:(),&])(?:boss|lead|coordinator|main-session)(?:$|[-_@\s/:(),&])/.test(roleProbe);
    const isSupervisor =
      !isBoss && (k === 'supervisor' || /^supervisor[-_\s:]/.test(k) || /supervisor/.test(low) || /supervisor/.test(k));
    const isSubordinate = !isBoss && !isSupervisor && (k === 'subagent' || k === 'swarm-worker');
    const explicitDeptMatch = /^dept[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs)\b/.exec(k);
    const dept = isSupervisor
      ? resolveSupervisorDept(name, kind)
      : !isBoss && !isSubordinate
        ? (explicitDeptMatch && explicitDeptMatch[1] ? explicitDeptMatch[1] : DshWhaleLogic.matchSpecificWhaleDept(low))
        : undefined;
    const isFailed = st === 'failed' || st === 'cancelled' || st === 'interrupted' || st === 'error';
    const isWaiting =
      st === 'waiting' ||
      st === 'waiting_approval' ||
      st === 'waiting_question' ||
      st === 'needs_assistance';
    const isRunning = st === 'running' || st === 'active' || st === 'in_progress';
    const isAsleep = !isBoss && !dept && !isRunning && !isWaiting && !isFailed;

    let pal;
    if (isBoss) {
      pal = {
        hi: '#93C5FD',
        mid: '#3B82F6',
        sh: '#1D4ED8',
        ol: '#0F172A',
        belly: '#EFF6FF',
        blush: '#FDA4AF',
        tileBg: '#181D2E',
        accent: '#F5C542',
        isBoss: true,
      };
    } else if (dept) {
      if (isFailed) {
        pal = {
          hi: '#D5C8CE',
          mid: '#B09FA7',
          sh: '#84747C',
          ol: '#292128',
          belly: '#F3ECEF',
          blush: '#E5A3AD',
          tileBg: 'color-mix(in srgb, #b88b94 20%, var(--sw-card, #ffffff))',
          accent: '#E06C75',
          isSupervisor,
          supervisorDept: dept,
        };
      } else {
        const sp = SUPERVISOR_PALETTES[dept];
        pal = {
          hi: sp.hi,
          mid: sp.mid,
          sh: sp.sh,
          ol: sp.ol,
          belly: sp.belly,
          blush: sp.blush,
          tileBg: 'color-mix(in srgb, ' + sp.tint + ' 20%, var(--sw-card, #ffffff))',
          accent: sp.tint,
          isSupervisor,
          supervisorDept: dept,
        };
      }
    } else if (isFailed) {
      pal = {
        hi: '#D5C8CE',
        mid: '#B09FA7',
        sh: '#84747C',
        ol: '#292128',
        belly: '#F3ECEF',
        blush: '#E5A3AD',
        tileBg: 'color-mix(in srgb, #b88b94 20%, var(--sw-card, #ffffff))',
        accent: '#E06C75',
      };
    } else {
      const idx = hashNameIndex(name, WHALE_HUES.length);
      const h = WHALE_HUES[idx];
      pal = {
        hi: hsl2hex(shiftHue(h, 60, 0.16), 80, 82),
        mid: hsl2hex(h, 68, 63),
        sh: hsl2hex(shiftHue(h, 245, 0.18), 54, 46),
        ol: hsl2hex(shiftHue(h, 232, 0.35), 42, 20),
        belly: '#F0F9FF',
        blush: '#FDA4AF',
        tileBg: 'color-mix(in srgb, ' + hsl2hex(h, 76, 60) + ' 18%, var(--sw-card, #ffffff))',
        accent: hsl2hex(h, 68, 56),
      };
    }

    const visualState = isFailed
      ? 'failed'
      : isWaiting
        ? st === 'needs_assistance'
          ? 'help'
          : 'waiting'
        : isBoss
          ? 'boss'
          : dept
            ? 'supervisor'
            : isRunning
              ? 'running'
              : isAsleep
                ? 'asleep'
                : 'awake';

    pal.visualState = visualState;
    pal.isBoss = Boolean(pal.isBoss || isBoss);
    pal.isSupervisor = Boolean(pal.isSupervisor || isSupervisor);
    if (dept) pal.supervisorDept = dept;
    pal.isFailed = isFailed;
    pal.isWaiting = isWaiting;
    pal.isRunning = isRunning;
    pal.isAsleep = isAsleep;
    pal.needsAssist = st === 'needs_assistance';
    return pal;
  }

  const whaleSvgCache = new Map();

  function buildPixelWhaleMarkup(name, kind, status) {
    const pal = whalePalette(name, kind, status);
    const st = String(status || '').trim().toLowerCase();
    const grid = Array.from({ length: 18 }, () => Array(22).fill(null));
    const setPx = (x, y, color) => {
      if (x >= 0 && x < 22 && y >= 0 && y < 18) grid[y][x] = color;
    };
    const fill = (x1, y1, x2, y2, color) => {
      for (let y = y1; y <= y2; y++) {
        for (let x = x1; x <= x2; x++) setPx(x, y, color);
      }
    };
    const paint = (key, x1, y1, x2, y2) => fill(x1, y1, x2, y2, pal[key]);
    const rect = (x, y, w, h, color) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`;

    // Body rows (22 x 18 grid, tail left, domed head right)
    paint('ol', 9, 6, 16, 6);
    paint('ol', 2, 7, 3, 7);
    paint('ol', 5, 7, 6, 7);
    setPx(8, 7, pal.ol);
    setPx(17, 7, pal.ol);
    paint('hi', 9, 7, 14, 7);
    paint('mid', 15, 7, 16, 7);
    setPx(1, 8, pal.ol);
    setPx(4, 8, pal.ol);
    setPx(7, 8, pal.ol);
    setPx(18, 8, pal.ol);
    paint('mid', 2, 8, 3, 8);
    paint('mid', 5, 8, 6, 8);
    paint('hi', 8, 8, 12, 8);
    paint('mid', 13, 8, 17, 8);
    setPx(2, 9, pal.ol);
    setPx(6, 9, pal.ol);
    setPx(18, 9, pal.ol);
    paint('mid', 3, 9, 5, 9);
    paint('hi', 7, 9, 10, 9);
    paint('mid', 11, 9, 17, 9);
    setPx(3, 10, pal.ol);
    setPx(18, 10, pal.ol);
    paint('sh', 4, 10, 5, 10);
    paint('mid', 6, 10, 17, 10);
    setPx(4, 11, pal.ol);
    setPx(18, 11, pal.ol);
    paint('sh', 5, 11, 6, 11);
    paint('mid', 7, 11, 17, 11);
    setPx(5, 12, pal.ol);
    setPx(18, 12, pal.ol);
    paint('sh', 6, 12, 8, 12);
    paint('mid', 9, 12, 17, 12);
    paint('blush', 12, 12, 13, 12);
    setPx(6, 13, pal.ol);
    setPx(18, 13, pal.ol);
    paint('sh', 7, 13, 8, 13);
    paint('belly', 9, 13, 16, 13);
    setPx(16, 13, pal.ol);
    setPx(17, 13, pal.ol);
    setPx(7, 14, pal.ol);
    setPx(17, 14, pal.ol);
    setPx(8, 14, pal.sh);
    paint('belly', 9, 14, 16, 14);
    paint('ol', 8, 15, 16, 15);

    // Eyes
    if (pal.isFailed) {
      for (const [x, y] of [[13, 10], [15, 10], [14, 11], [13, 12], [15, 12]]) setPx(x, y, pal.ol);
    } else if (pal.isBoss || pal.supervisorDept || pal.isRunning || pal.isWaiting) {
      setPx(14, 10, '#FFFFFF');
      for (const [x, y] of [[15, 10], [14, 11], [15, 11]]) setPx(x, y, '#111827');
    } else {
      for (const [x, y] of [[13, 11], [14, 10], [15, 10], [16, 11]]) setPx(x, y, pal.ol);
    }

    // Role / status accessories (y = 0..5)
    let animatedMarkup = '';
    if (pal.isBoss) {
      for (let x = 10; x <= 14; x++) setPx(x, 5, '#F7CE5B');
      setPx(10, 5, '#C98A2B');
      setPx(14, 5, '#C98A2B');
      setPx(12, 5, '#E4566A');
      for (let x = 10; x <= 14; x++) setPx(x, 4, '#F7CE5B');
      setPx(10, 3, '#FFE9A6');
      setPx(12, 2, '#FFE9A6');
      setPx(12, 3, '#FFE9A6');
      setPx(14, 3, '#FFE9A6');
    } else if (pal.supervisorDept) {
      const dept = pal.supervisorDept || 'general';
      if (dept === 'eng') {
        fill(11, 1, 14, 1, '#92400E');
        setPx(10, 2, '#92400E'); setPx(11, 2, '#FACC15'); fill(12, 2, 13, 2, '#FEF08A'); setPx(14, 2, '#FACC15'); setPx(15, 2, '#92400E');
        setPx(9, 3, '#92400E'); fill(10, 3, 11, 3, '#FDE047'); fill(12, 3, 13, 3, '#FEF9C3'); fill(14, 3, 15, 3, '#FACC15'); setPx(16, 3, '#92400E');
        setPx(9, 4, '#92400E'); fill(10, 4, 14, 4, '#FACC15'); setPx(15, 4, '#D97706'); setPx(16, 4, '#92400E');
        setPx(12, 4, '#FDE047');
        fill(8, 5, 17, 5, '#78350F'); fill(9, 5, 16, 5, '#F59E0B');
      } else if (dept === 'design') {
        setPx(11, 1, '#FBCFE8'); setPx(12, 1, '#831843');
        fill(9, 2, 14, 2, '#831843');
        setPx(7, 3, '#831843'); fill(8, 3, 12, 3, '#F472B6'); fill(13, 3, 15, 3, '#DB2777'); setPx(16, 3, '#831843');
        setPx(10, 3, '#FBCFE8');
        setPx(7, 4, '#831843'); fill(8, 4, 11, 4, '#EC4899'); fill(12, 4, 15, 4, '#BE185D'); setPx(16, 4, '#831843');
        fill(8, 5, 15, 5, '#831843'); fill(9, 5, 14, 5, '#9D174D');
      } else if (dept === 'qa') {
        fill(10, 2, 14, 2, '#064E3B');
        setPx(9, 3, '#064E3B'); fill(10, 3, 12, 3, '#6EE7B7'); fill(13, 3, 14, 3, '#10B981'); setPx(15, 3, '#064E3B');
        setPx(9, 4, '#064E3B'); fill(10, 4, 14, 4, '#059669'); setPx(15, 4, '#064E3B');
        fill(9, 5, 17, 5, '#064E3B'); fill(10, 5, 13, 5, '#A7F3D0'); setPx(14, 5, '#047857'); fill(15, 5, 16, 5, '#10B981');
        fill(14, 9, 15, 9, '#FACC15');
        setPx(13, 10, '#FACC15'); setPx(16, 10, '#FACC15');
        setPx(13, 11, '#FACC15'); setPx(16, 11, '#FACC15');
        fill(14, 12, 15, 12, '#FACC15'); setPx(13, 12, '#D97706');
      } else if (dept === 'research') {
        fill(11, 1, 14, 1, '#1E1B4B');
        setPx(8, 2, '#1E1B4B'); fill(9, 2, 16, 2, '#312E81'); setPx(17, 2, '#1E1B4B');
        setPx(7, 3, '#1E1B4B'); fill(8, 3, 12, 3, '#4338CA'); fill(13, 3, 17, 3, '#312E81'); setPx(18, 3, '#1E1B4B');
        setPx(12, 2, '#FACC15'); setPx(13, 2, '#FEF08A');
        fill(10, 4, 15, 4, '#1E1B4B');
        setPx(9, 5, '#1E1B4B'); fill(10, 5, 14, 5, '#312E81'); setPx(15, 5, '#1E1B4B');
        setPx(8, 4, '#FACC15'); setPx(8, 5, '#FACC15'); setPx(7, 6, '#F59E0B'); setPx(8, 6, '#FACC15');
      } else if (dept === 'ops') {
        fill(9, 1, 16, 1, '#334155');
        setPx(8, 2, '#334155'); fill(9, 2, 13, 2, '#FFFFFF'); fill(14, 2, 16, 2, '#E2E8F0'); setPx(17, 2, '#334155');
        setPx(9, 3, '#334155'); fill(10, 3, 14, 3, '#F8FAFC'); setPx(15, 3, '#CBD5E1'); setPx(16, 3, '#334155');
        setPx(12, 2, '#FACC15'); setPx(12, 3, '#F59E0B'); setPx(13, 2, '#FEF08A');
        fill(9, 4, 16, 4, '#0F172A'); fill(10, 4, 14, 4, '#0EA5E9');
        fill(9, 5, 18, 5, '#0F172A'); fill(14, 5, 17, 5, '#334155');
      } else if (dept === 'dispatch') {
        fill(10, 4, 14, 4, '#1E293B'); fill(11, 4, 13, 4, '#CBD5E1');
        setPx(9, 5, '#1E293B'); setPx(10, 5, '#64748B'); setPx(11, 5, '#38BDF8'); setPx(15, 5, '#1E293B');
        fill(8, 8, 10, 8, '#1E293B');
        setPx(7, 9, '#1E293B'); setPx(8, 9, '#38BDF8'); setPx(9, 9, '#E0F2FE'); setPx(10, 9, '#1E293B');
        setPx(7, 10, '#1E293B'); setPx(8, 10, '#0284C7'); setPx(9, 10, '#38BDF8'); setPx(10, 10, '#1E293B');
        fill(8, 11, 10, 11, '#1E293B');
        setPx(9, 12, '#1E293B'); setPx(10, 12, '#1E293B'); setPx(11, 12, '#38BDF8');
        setPx(16, 2, '#38BDF8'); setPx(17, 1, '#7DD3FC'); setPx(17, 3, '#7DD3FC'); setPx(18, 2, '#BAE6FD');
      } else if (dept === 'security') {
        setPx(12, 0, '#EF4444'); setPx(13, 0, '#FCA5A5');
        fill(10, 1, 15, 1, '#0F172A');
        setPx(9, 2, '#0F172A'); fill(10, 2, 11, 2, '#475569'); fill(12, 2, 13, 2, '#FACC15'); setPx(14, 2, '#334155'); setPx(15, 2, '#1E293B'); setPx(16, 2, '#0F172A');
        setPx(9, 3, '#0F172A'); fill(10, 3, 11, 3, '#334155'); setPx(12, 3, '#F59E0B'); setPx(13, 3, '#FEF08A'); fill(14, 3, 15, 3, '#1E293B'); setPx(16, 3, '#0F172A');
        fill(9, 4, 16, 4, '#0F172A'); fill(10, 4, 11, 4, '#EF4444'); fill(14, 4, 15, 4, '#3B82F6');
        fill(8, 5, 17, 5, '#0F172A'); fill(9, 5, 15, 5, '#475569');
      } else if (dept === 'data') {
        setPx(7, 1, '#38BDF8'); setPx(6, 2, '#A5F3FC'); setPx(8, 2, '#38BDF8'); setPx(7, 3, '#0EA5E9');
        fill(8, 5, 17, 5, '#1E293B');
        fill(9, 2, 11, 2, '#451A03'); fill(13, 2, 15, 2, '#451A03');
        setPx(8, 3, '#451A03'); setPx(9, 3, '#E0F2FE'); setPx(10, 3, '#22D3EE'); setPx(11, 3, '#0891B2'); setPx(12, 3, '#92400E'); setPx(13, 3, '#E0F2FE'); setPx(14, 3, '#22D3EE'); setPx(15, 3, '#0891B2'); setPx(16, 3, '#451A03');
        setPx(8, 4, '#451A03'); setPx(9, 4, '#22D3EE'); setPx(10, 4, '#06B6D4'); setPx(11, 4, '#0891B2'); setPx(12, 4, '#B45309'); setPx(13, 4, '#22D3EE'); setPx(14, 4, '#06B6D4'); setPx(15, 4, '#0891B2'); setPx(16, 4, '#451A03');
        fill(9, 5, 11, 5, '#78350F'); setPx(12, 5, '#451A03'); fill(13, 5, 15, 5, '#78350F');
      } else if (dept === 'perf') {
        fill(8, 5, 17, 5, '#991B1B'); fill(9, 5, 16, 5, '#EF4444');
        setPx(10, 5, '#F87171'); setPx(14, 5, '#F87171');
        setPx(7, 4, '#EF4444'); setPx(6, 3, '#DC2626'); setPx(5, 3, '#F87171');
        setPx(7, 5, '#B91C1C'); setPx(6, 5, '#EF4444'); setPx(4, 4, '#DC2626');
        setPx(14, 0, '#B45309'); setPx(13, 0, '#FEF08A');
        setPx(12, 1, '#FEF08A'); setPx(13, 1, '#FACC15');
        setPx(11, 2, '#FACC15'); setPx(12, 2, '#FEF08A'); setPx(13, 2, '#F59E0B'); setPx(14, 2, '#FACC15');
        setPx(12, 3, '#F59E0B'); setPx(13, 3, '#FACC15');
        setPx(12, 4, '#D97706');
      } else if (dept === 'docs') {
        setPx(12, 1, '#475569'); setPx(13, 1, '#475569');
        setPx(11, 2, '#475569'); setPx(12, 2, '#FFFFFF'); setPx(13, 2, '#E2E8F0'); setPx(14, 2, '#475569');
        setPx(10, 3, '#475569'); fill(11, 3, 12, 3, '#FFFFFF'); fill(13, 3, 14, 3, '#E2E8F0'); setPx(15, 3, '#475569');
        fill(8, 4, 9, 4, '#475569'); fill(10, 4, 12, 4, '#F8FAFC'); fill(13, 4, 15, 4, '#CBD5E1'); fill(16, 4, 17, 4, '#475569');
        setPx(9, 5, '#475569'); fill(10, 5, 12, 5, '#E2E8F0'); fill(13, 5, 15, 5, '#94A3B8'); setPx(16, 5, '#475569');
        setPx(11, 5, '#F43F5E');
      } else {
        // Default 'general' fallback: minimal silver star circlet
        fill(9, 5, 16, 5, '#334155');
        fill(10, 5, 15, 5, '#E2E8F0');
        setPx(11, 4, '#334155'); setPx(12, 4, '#FACC15'); setPx(13, 4, '#FEF08A'); setPx(14, 4, '#334155');
        setPx(12, 5, '#F59E0B'); setPx(13, 5, '#FACC15');
        setPx(12, 3, '#FDE68A');
      }
      if (pal.isWaiting) {
        const c = pal.needsAssist ? '#9333EA' : '#D97706';
        fill(20, 1, 21, 3, c);
        fill(20, 5, 21, 5, c);
      }
    } else if (pal.isRunning) {
      setPx(12, 5, '#38BDF8');
      setPx(12, 4, '#38BDF8');
      animatedMarkup =
        `<g class="whale-f0">${rect(10, 3, 1, 1, '#7DD3FC')}${rect(11, 2, 1, 1, '#E0F2FE')}${rect(13, 2, 1, 1, '#E0F2FE')}${rect(14, 3, 1, 1, '#7DD3FC')}</g>` +
        `<g class="whale-f1">${rect(9, 2, 1, 1, '#E0F2FE')}${rect(11, 1, 1, 1, '#7DD3FC')}${rect(13, 1, 1, 1, '#7DD3FC')}${rect(15, 2, 1, 1, '#E0F2FE')}</g>`;
    } else if (pal.isWaiting) {
      const c = st === 'needs_assistance' ? '#9333EA' : '#D97706';
      for (const [x, y] of [[15, 1], [16, 1], [15, 2], [16, 2], [15, 3], [16, 3], [15, 5], [16, 5]]) setPx(x, y, c);
      for (const [x, y] of [[18, 1], [19, 1], [20, 1], [20, 2], [19, 3], [19, 5]]) setPx(x, y, c);
    } else if (pal.isAsleep) {
      const c = '#8C90A6';
      for (const [x, y] of [[14, 3], [15, 3], [16, 3], [15, 4], [14, 5], [15, 5], [16, 5]]) setPx(x, y, c);
      for (const [x, y] of [[17, 0], [18, 0], [19, 0], [20, 0], [19, 1], [18, 2], [17, 3], [18, 3], [19, 3], [20, 3]]) setPx(x, y, c);
    }

    // Run-length merge consecutive same-color pixels per row
    let inner = '';
    for (let y = 0; y < 18; y++) {
      let x = 0;
      while (x < 22) {
        const color = grid[y][x];
        if (!color) {
          x += 1;
          continue;
        }
        let run = 1;
        while (x + run < 22 && grid[y][x + run] === color) run += 1;
        inner += rect(x, y, run, 1, color);
        x += run;
      }
    }
    return inner + animatedMarkup;
  }

  function renderPixelWhaleSvg(name, kind, status, opts = {}) {
    const o = opts || {};
    const width = Math.max(1, Math.round(Number(o.width) || 34));
    const height = Math.max(1, Math.round(Number(o.height) || 28));
    const pal = whalePalette(name, kind, status);
    const key = `${String(name ?? '')}\0${String(kind ?? '')}\0${pal.visualState}\0${pal.supervisorDept || ''}\0${pal.needsAssist ? '1' : '0'}\0${width}x${height}`;
    let inner = whaleSvgCache.get(key);
    if (!inner) {
      inner = buildPixelWhaleMarkup(name, kind, status);
      whaleSvgCache.set(key, inner);
    }
    if (o.innerOnly) {
      return `<g class="pixel-whale" shape-rendering="crispEdges">${inner}</g>`;
    }
    const cls = o.className || 'whale-svg';
    const deptAttr = pal.supervisorDept ? ` data-supervisor-dept="${esc(pal.supervisorDept)}"` : '';
    return `<svg class="${esc(cls)}" width="${width}" height="${height}" viewBox="0 0 22 18" shape-rendering="crispEdges" aria-hidden="true" focusable="false"${deptAttr}>${inner}</svg>`;
  }

  function pixelWhaleTileHtml(name, kind, status, size = 38) {
    const sz = Math.max(16, Math.round(Number(size) || 38));
    const pal = whalePalette(name, kind, status);
    const dotState = memberDotState(status);
    const ww = Math.round(sz * 0.88);
    const wh = Math.round(sz * 0.72);
    const svg = renderPixelWhaleSvg(name, kind, status, { width: ww, height: wh, className: 'whale-svg' });
    const starSvg = pal.isBoss
      ? '<svg xmlns="http://www.w3.org/2000/svg" width="38" height="38" viewBox="0 0 38 38"><circle cx="8" cy="9" r="1" fill="#FEF08A"/><circle cx="29" cy="7" r="1" fill="#BAE6FD"/><circle cx="26" cy="30" r="1" fill="rgba(255,255,255,0.45)"/><circle cx="11" cy="28" r="1" fill="rgba(255,255,255,0.45)"/></svg>'
      : '';
    const starStyle = starSvg ? `;background-image:url('data:image/svg+xml,${encodeURIComponent(starSvg)}')` : '';
    return `<span class="av-tile${pal.isBoss ? ' av-boss' : ''}${pal.isSupervisor ? ' av-supervisor' : ''}" style="width:${sz}px;height:${sz}px;background:${pal.tileBg}${starStyle}" aria-hidden="true">${svg}${dotState ? `<span class="av-dot ${dotState}"></span>` : ''}</span>`;
  }

  function memberAvatarTileHtml(name, kind, status, size = 32) {
    return pixelWhaleTileHtml(name, kind, status, size);
  }

  function formatDuration(ms) {
    const sec = Math.max(0, Math.round((ms || 0) / 1000));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s === 0 ? `${m}m` : `${m}m ${s}s`;
  }

  function workspaceShort(cwd) {
    const parts = String(cwd || '').replaceAll('\\', '/').split('/').filter(Boolean);
    return parts[parts.length - 1] || cwd || '';
  }

  function formatFilePathParts(filePath, cwd) {
    const raw = String(filePath || '');
    const normFile = raw.replaceAll('\\', '/');
    const segments = normFile.split('/').filter(Boolean);
    const baseName = segments[segments.length - 1] || raw;
    let relPath = raw;
    if (cwd) {
      const normCwd = String(cwd).replaceAll('\\', '/').replace(/\/+$/, '');
      if (normFile.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
        relPath = normFile.slice(normCwd.length + 1);
      }
    }
    return { baseName, relPath };
  }

  const FILE_TS_D = 'M3.2 9.1V7.3H11.6V9.1H8.5V17.5H6.4V9.1H3.2ZM18.5 10.2C18.5 9.8 18.3 9.5 18 9.3C17.7 9.1 17.3 9 16.8 9C16.4 9 16.1 9 15.9 9.1C15.6 9.2 15.4 9.4 15.3 9.5C15.2 9.7 15.1 9.9 15.1 10.1C15.1 10.3 15.2 10.5 15.2 10.6C15.3 10.7 15.4 10.8 15.6 10.9C15.7 11 15.9 11.1 16.1 11.2C16.3 11.3 16.5 11.3 16.7 11.4L17.6 11.6C18.1 11.7 18.5 11.8 18.9 12C19.2 12.2 19.6 12.4 19.8 12.6C20.1 12.8 20.3 13.1 20.5 13.5C20.6 13.8 20.7 14.2 20.7 14.6C20.7 15.2 20.5 15.8 20.2 16.2C19.9 16.7 19.5 17 18.9 17.3C18.3 17.5 17.6 17.6 16.7 17.6C15.9 17.6 15.2 17.5 14.6 17.3C14 17 13.5 16.6 13.2 16.1C12.8 15.7 12.7 15 12.6 14.3H14.7C14.8 14.6 14.8 14.9 15 15.2C15.2 15.4 15.4 15.6 15.7 15.7C16 15.8 16.4 15.8 16.7 15.8C17.1 15.8 17.4 15.8 17.7 15.7C17.9 15.6 18.2 15.4 18.3 15.2C18.5 15 18.5 14.8 18.5 14.6C18.5 14.4 18.5 14.2 18.3 14C18.2 13.9 18 13.7 17.7 13.6C17.5 13.5 17.2 13.4 16.8 13.3L15.7 13C14.8 12.8 14.2 12.5 13.7 12.1C13.2 11.6 12.9 11 12.9 10.3C12.9 9.6 13.1 9.1 13.4 8.6C13.7 8.2 14.2 7.8 14.8 7.6C15.4 7.3 16 7.2 16.8 7.2C17.5 7.2 18.2 7.3 18.8 7.6C19.3 7.8 19.8 8.2 20.1 8.6C20.4 9.1 20.6 9.6 20.6 10.2H18.5Z';
  const FILE_JS_D = 'M8.4 7.3H10.5V14.4C10.5 15.1 10.4 15.6 10.1 16.1C9.8 16.6 9.4 17 8.8 17.2C8.3 17.5 7.7 17.6 7 17.6C6.4 17.6 5.9 17.5 5.4 17.3C4.9 17.1 4.5 16.8 4.2 16.3C3.9 15.9 3.7 15.3 3.7 14.6H5.9C5.9 14.9 6 15.1 6.1 15.3C6.2 15.5 6.3 15.7 6.5 15.8C6.7 15.9 6.9 15.9 7.1 15.9C7.4 15.9 7.6 15.9 7.8 15.7C8 15.6 8.1 15.5 8.2 15.2C8.3 15 8.4 14.7 8.4 14.4V7.3ZM17.8 10.2C17.8 9.8 17.6 9.5 17.3 9.3C17 9.1 16.6 9 16.1 9C15.7 9 15.4 9 15.2 9.1C14.9 9.2 14.8 9.4 14.6 9.5C14.5 9.7 14.4 9.9 14.4 10.1C14.4 10.3 14.5 10.5 14.6 10.6C14.6 10.7 14.8 10.8 14.9 10.9C15.1 11 15.2 11.1 15.4 11.2C15.6 11.3 15.8 11.3 16 11.4L17 11.6C17.4 11.7 17.8 11.8 18.2 12C18.6 12.2 18.9 12.4 19.2 12.6C19.4 12.8 19.6 13.1 19.8 13.5C19.9 13.8 20 14.2 20 14.6C20 15.2 19.9 15.8 19.5 16.2C19.2 16.7 18.8 17 18.2 17.3C17.6 17.5 16.9 17.6 16.1 17.6C15.2 17.6 14.5 17.5 13.9 17.3C13.3 17 12.8 16.6 12.5 16.1C12.2 15.7 12 15 12 14.3H14C14.1 14.6 14.2 14.9 14.3 15.2C14.5 15.4 14.7 15.6 15 15.7C15.3 15.8 15.7 15.8 16 15.8C16.4 15.8 16.7 15.8 17 15.7C17.3 15.6 17.5 15.4 17.6 15.2C17.8 15 17.8 14.8 17.8 14.6C17.8 14.4 17.8 14.2 17.6 14C17.5 13.9 17.3 13.7 17.1 13.6C16.8 13.5 16.5 13.4 16.1 13.3L15 13C14.1 12.8 13.5 12.5 13 12.1C12.5 11.6 12.2 11 12.2 10.3C12.2 9.6 12.4 9.1 12.7 8.6C13.1 8.2 13.5 7.8 14.1 7.6C14.7 7.3 15.3 7.2 16.1 7.2C16.8 7.2 17.5 7.3 18.1 7.6C18.6 7.8 19.1 8.2 19.4 8.6C19.7 9.1 19.9 9.6 19.9 10.2H17.8Z';
  const FILE_BRACKETS_D = 'M4.8 6.7C4.8 5.2 6 4 7.4 4C7.9 4 8.3 4.4 8.3 4.9C8.3 5.4 7.9 5.8 7.4 5.8C7 5.8 6.6 6.2 6.6 6.7V10.2C6.6 10.9 6.3 11.5 5.8 12C6.3 12.5 6.6 13.1 6.6 13.8V17.3C6.6 17.8 7 18.2 7.4 18.2C7.9 18.2 8.3 18.6 8.3 19.1C8.3 19.6 7.9 20 7.4 20C6 20 4.8 18.8 4.8 17.3V13.8C4.8 13.4 4.5 13.1 4.1 13L3.7 12.9C3.3 12.8 3 12.4 3 12C3 11.6 3.3 11.2 3.7 11.1L4.1 11C4.5 10.9 4.8 10.6 4.8 10.2V6.7ZM19 6.7C19 5.2 17.8 4 16.3 4C15.8 4 15.4 4.4 15.4 4.9C15.4 5.4 15.8 5.8 16.3 5.8C16.8 5.8 17.2 6.2 17.2 6.7V10.2C17.2 10.9 17.5 11.5 18 12C17.5 12.5 17.2 13.1 17.2 13.8V17.3C17.2 17.8 16.8 18.2 16.3 18.2C15.8 18.2 15.4 18.6 15.4 19.1C15.4 19.6 15.8 20 16.3 20C17.8 20 19 18.8 19 17.3V13.8C19 13.4 19.3 13.1 19.7 13L20.1 12.9C20.5 12.8 20.8 12.4 20.8 12C20.8 11.6 20.5 11.2 20.1 11.1L19.7 11C19.3 10.9 19 10.6 19 10.2V6.7Z';
  const reactSvg = (c) => `<path d="M12 13.7C12.9 13.7 13.7 12.9 13.7 12C13.7 11.1 12.9 10.3 12 10.3C11.1 10.3 10.3 11.1 10.3 12C10.3 12.9 11.1 13.7 12 13.7Z" fill="${c}"/><path d="M12 15.4C17 15.4 21 13.9 21 12C21 10.1 17 8.6 12 8.6C7 8.6 3 10.1 3 12C3 13.9 7 15.4 12 15.4Z" stroke="${c}"/><path d="M9 13.7C11.5 18 14.9 20.7 16.5 19.8C18.1 18.8 17.5 14.6 15 10.3C12.5 6 9.1 3.3 7.5 4.2C5.9 5.2 6.5 9.4 9 13.7Z" stroke="${c}"/><path d="M9 10.3C6.5 14.6 5.9 18.8 7.5 19.8C9.1 20.7 12.5 18 15 13.7C17.5 9.4 18.1 5.2 16.5 4.2C14.9 3.3 11.5 6 9 10.3Z" stroke="${c}"/>`;
  const AGY_FILE_ICONS = {
    ts: { body: `<path d="${FILE_TS_D}" fill="#2563EB"/>` },
    'ts-test': { body: `<path d="${FILE_TS_D}" fill="#EA580C"/>` },
    js: { body: `<path d="${FILE_JS_D}" fill="#F59E0B"/>` },
    'js-test': { body: `<path d="${FILE_JS_D}" fill="#EA580C"/>` },
    'react-ts': { body: reactSvg('#2563EB') },
    react: { body: reactSvg('#38BDF8') },
    'brackets-yellow': { body: `<path d="${FILE_BRACKETS_D}" fill="#F59E0B"/>` },
    'brackets-sky': { body: `<path d="${FILE_BRACKETS_D}" fill="#0EA5E9"/>` },
    'code-orange': { body: '<path d="M6.8 8.5L3 12.3L6.8 16.1" stroke="#EA580C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M17.2 8.5L21 12.3L17.2 16.1" stroke="#EA580C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M9.3 18.6L14.7 6" stroke="#EA580C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' },
    markdown: { body: '<path d="M3 15.7V8H5.3L7.6 10.8L10 8H12.3V15.7H10V11.3L7.6 14.1L5.3 11.3V15.7H3ZM17.5 15.7L14 12H16.4V8H18.7V12H21L17.5 15.7Z" fill="#60A5FA"/>' },
    node: { body: '<path fill-rule="evenodd" clip-rule="evenodd" d="M11.2 21.8C11.5 21.9 11.7 22 12 22C12.3 22 12.5 21.9 12.8 21.8L20.1 17.6C20.6 17.3 20.9 16.8 20.9 16.2V7.8C20.9 7.5 20.8 7.2 20.7 7C20.5 6.8 20.3 6.6 20.1 6.4L12.8 2.2C12.3 1.9 11.7 1.9 11.2 2.2L3.9 6.4C3.4 6.7 3.1 7.2 3.1 7.8V16.2C3.1 16.5 3.2 16.8 3.3 17C3.5 17.2 3.7 17.4 3.9 17.6L5.8 18.7C6.8 19.1 7.1 19.1 7.5 19.1C8.9 19.1 9.7 18.3 9.7 16.8V8.5C9.7 8.4 9.6 8.3 9.5 8.3H8.5C8.4 8.3 8.3 8.4 8.3 8.5V16.8C8.3 17.5 7.7 18.1 6.6 17.6L4.6 16.4C4.5 16.4 4.5 16.3 4.5 16.2V7.8C4.5 7.7 4.5 7.6 4.6 7.6L11.9 3.3C12 3.3 12.1 3.3 12.1 3.3L19.4 7.6C19.5 7.6 19.6 7.7 19.6 7.8V16.2C19.6 16.3 19.5 16.4 19.4 16.4L12.1 20.7C12.1 20.7 12 20.7 11.9 20.7L10 19.5C10 19.5 9.9 19.5 9.8 19.5C9.3 19.8 9.2 19.9 8.7 20C8.6 20.1 8.4 20.1 8.8 20.3L11.2 21.8ZM10.4 13.5C10.4 14.7 11.1 16.2 14.3 16.2C16.6 16.2 17.9 15.3 17.9 13.7C17.9 12.1 16.8 11.7 14.6 11.4C12.3 11.1 12.1 10.9 12.1 10.4C12.1 9.9 12.3 9.3 14 9.3C15.5 9.3 16 9.7 16.3 10.7C16.3 10.8 16.4 10.9 16.5 10.9H17.4C17.5 10.9 17.6 10.8 17.6 10.6C17.5 8.9 16.3 8.1 14 8.1C11.9 8.1 10.6 8.9 10.6 10.4C10.6 12 11.9 12.5 13.9 12.7C16.3 12.9 16.5 13.2 16.5 13.7C16.5 14.5 15.8 14.9 14.3 14.9C12.3 14.9 11.9 14.4 11.8 13.4C11.7 13.3 11.7 13.3 11.5 13.3H10.6C10.5 13.3 10.4 13.3 10.4 13.5Z" fill="#2DD4BF"/>' },
    python: { body: '<path fill-rule="evenodd" clip-rule="evenodd" d="M14.6 21.3C14 21.4 13.3 21.5 12.6 21.5C11.9 21.5 11.2 21.4 10.4 21.3C9.3 21.1 8.4 20.2 8.4 19.1V14.9C8.4 13.7 9.3 12.7 10.4 12.7H14.6C16 12.7 17.2 11.4 17.2 10V8H18.7C19.9 8 20.6 8.9 20.9 10.2C21.3 11.9 21.3 13 20.9 14.6C20.6 16.1 19.5 16.8 18.3 16.8H12.5V17.4H16.7V19.1C16.7 20.3 16.4 21 14.6 21.3ZM14.4 18.5C13.9 18.5 13.5 18.9 13.5 19.5C13.5 20 13.9 20.5 14.4 20.5C15 20.5 15.4 20 15.4 19.5C15.4 18.9 15 18.5 14.4 18.5Z" fill="#14B8A6"/><path fill-rule="evenodd" clip-rule="evenodd" d="M9.4 2.7C10 2.6 10.7 2.5 11.4 2.5C12.1 2.5 12.8 2.6 13.6 2.7C14.7 2.9 15.6 3.8 15.6 4.9V9.1C15.6 10.3 14.7 11.3 13.6 11.3H9.4C8 11.3 6.8 12.6 6.8 14V16H5.3C4.1 16 3.4 15.1 3.1 13.8C2.7 12.1 2.7 11 3.1 9.4C3.4 7.9 4.5 7.2 5.7 7.2H11.5V6.6H7.3V4.9C7.3 3.7 7.6 3 9.4 2.7ZM9.6 5.5C10.1 5.5 10.5 5.1 10.5 4.5C10.5 4 10.1 3.5 9.6 3.5C9 3.5 8.6 4 8.6 4.5C8.6 5.1 9 5.5 9.6 5.5Z" fill="#14B8A6"/>' },
    yaml: { body: '<path d="M6.5 5.9H9.3L11.9 10.9H12.1L14.7 5.9H17.5L13.2 13.4V17.5H10.8V13.4L6.5 5.9Z" fill="#A78BFA"/>' },
    shell: { vb: '0 0 25 24', body: '<path d="M4.3 17L10.3 11L4.3 5" stroke="#14B8A6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M12.3 19H20.3" stroke="#14B8A6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' },
    git: { body: '<path d="M20.7 11.2L12.8 3.3C12.3 2.9 11.6 2.9 11.2 3.3L9.5 5L11.6 7C12.1 6.9 12.6 7 13 7.4C13.4 7.8 13.5 8.3 13.3 8.8L15.3 10.8C15.8 10.6 16.4 10.7 16.8 11.1C17.3 11.7 17.3 12.5 16.8 13.1C16.2 13.6 15.4 13.6 14.8 13.1C14.4 12.7 14.3 12.1 14.5 11.6L12.7 9.7V14.6C12.8 14.7 12.9 14.8 13 14.9C13.6 15.4 13.6 16.3 13 16.8C12.5 17.4 11.6 17.4 11.1 16.8C10.5 16.3 10.5 15.4 11.1 14.9C11.2 14.7 11.4 14.6 11.5 14.6V9.6C11.4 9.6 11.2 9.5 11.1 9.3C10.7 8.9 10.6 8.3 10.8 7.8L8.7 5.8L3.3 11.2C2.9 11.6 2.9 12.3 3.3 12.8L11.2 20.7C11.7 21.1 12.4 21.1 12.8 20.7L20.7 12.8C21.1 12.4 21.1 11.7 20.7 11.2" fill="#F87171"/>' },
    svg: { body: '<rect x="5" y="5" width="14" height="14" stroke="#52525B" stroke-width="1.5"/><rect x="3" y="3" width="4" height="4" rx="1" fill="#F472B6"/><rect x="17" y="3" width="4" height="4" rx="1" fill="#F472B6"/><rect x="17" y="17" width="4" height="4" rx="1" fill="#F472B6"/><rect x="3" y="17" width="4" height="4" rx="1" fill="#F472B6"/>' },
    lock: { body: '<path fill-rule="evenodd" clip-rule="evenodd" d="M7 10H17C18.7 10 20 11.3 20 13V18C20 19.7 18.7 21 17 21H7C5.3 21 4 19.7 4 18V13C4 11.3 5.3 10 7 10ZM7 12C6.4 12 6 12.4 6 13V18C6 18.6 6.4 19 7 19H17C17.6 19 18 18.6 18 18V13C18 12.4 17.6 12 17 12H7Z" fill="#64748B"/><path fill-rule="evenodd" clip-rule="evenodd" d="M16.3 4.9C15.4 3.6 13.7 3.1 12.4 3C11 2.9 9.2 3.3 8 4.8C7.5 5.5 7.3 6.2 7.2 6.8C7.1 7.5 7 8.1 7 8.8C7 9.5 7 10.3 7.1 11H9.1C8.9 9 8.9 6.9 9.6 6.1C10.8 4.4 13.8 4.9 14.6 6.1C15 6.7 15 8.9 14.9 11H16.9C17 10.2 17 9.4 17 8.6C17 8 17 7.3 16.9 6.8C16.8 6.3 16.7 5.6 16.3 4.9Z" fill="#64748B"/>' },
    gear: { body: '<path d="M5.9 5.4C6.5 7.4 5.3 9.6 3.2 10.1L2.1 10.3C2 10.9 2 11.4 2 12C2 12.6 2 13.2 2.1 13.7L3.2 14C5.2 14.5 6.5 16.6 5.9 18.7L5.5 19.9C6.4 20.6 7.3 21.2 8.3 21.6L9.3 20.7C10.7 19.1 13.2 19.1 14.7 20.7L15.6 21.6C16.7 21.2 17.6 20.6 18.4 19.9L18.1 18.6C17.5 16.6 18.7 14.4 20.8 13.9L21.9 13.7C22 13.1 22 12.6 22 12C22 11.4 22 10.8 21.9 10.3L20.8 10C18.8 9.5 17.5 7.4 18.1 5.3L18.5 4.1C17.6 3.4 16.7 2.8 15.7 2.4L14.7 3.3C13.3 4.9 10.8 4.9 9.3 3.3L8.4 2.4C7.3 2.8 6.4 3.4 5.6 4.1L5.9 5.4ZM12 14.8C10.5 14.8 9.3 13.6 9.3 12C9.3 10.4 10.5 9.2 12 9.2C13.5 9.2 14.7 10.4 14.7 12C14.7 13.6 13.5 14.8 12 14.8Z" fill="#64748B"/>' },
    vite: { vb: '0 0 25 24', body: '<path d="M20.9 5.7L12.5 20.8C12.3 21.1 11.9 21.1 11.7 20.8L3.1 5.7C2.9 5.3 3.2 4.9 3.5 5L12 6.5L20.5 5C20.8 4.9 21.1 5.3 20.9 5.7Z" fill="#A855F7"/><path d="M16 3L9.8 4.2C9.7 4.3 9.6 4.3 9.6 4.4L9.2 10.9C9.2 11.1 9.3 11.2 9.5 11.2L11.2 10.8C11.4 10.7 11.5 10.9 11.5 11L11 13.6C11 13.8 11.1 13.9 11.3 13.8L12.4 13.5C12.5 13.5 12.7 13.6 12.7 13.8L11.8 17.8C11.8 18 12.1 18.2 12.2 17.9L17.4 7.6C17.5 7.5 17.4 7.3 17.2 7.3L15.4 7.6C15.2 7.7 15.1 7.5 15.1 7.4L16.3 3.3C16.4 3.1 16.2 3 16 3Z" fill="#FBBF24"/>' },
    pnpm: { body: '<path d="M20 7.8C20 8.3 19.6 8.8 19 8.8H16.2C15.7 8.8 15.2 8.3 15.2 7.8V5C15.2 4.4 15.7 4 16.2 4H19C19.6 4 20 4.4 20 5V7.8ZM14.4 7.8C14.4 8.3 13.9 8.8 13.4 8.8H10.6C10.1 8.8 9.6 8.3 9.6 7.8V5C9.6 4.4 10.1 4 10.6 4H13.4C13.9 4 14.4 4.4 14.4 5V7.8ZM8.8 7.8C8.8 8.3 8.3 8.8 7.8 8.8H5C4.4 8.8 4 8.3 4 7.8V5C4 4.4 4.4 4 5 4H7.8C8.3 4 8.8 4.4 8.8 5V7.8ZM20 13.4C20 13.9 19.6 14.4 19 14.4H16.2C15.7 14.4 15.2 13.9 15.2 13.4V10.6C15.2 10.1 15.7 9.6 16.2 9.6H19C19.6 9.6 20 10.1 20 10.6V13.4Z" fill="#F59E0B"/><path d="M14.4 13.4C14.4 13.9 13.9 14.4 13.4 14.4H10.6C10.1 14.4 9.6 13.9 9.6 13.4V10.6C9.6 10.1 10.1 9.6 10.6 9.6H13.4C13.9 9.6 14.4 10.1 14.4 10.6V13.4ZM14.4 19C14.4 19.6 13.9 20 13.4 20H10.6C10.1 20 9.6 19.6 9.6 19V16.2C9.6 15.7 10.1 15.2 10.6 15.2H13.4C13.9 15.2 14.4 15.7 14.4 16.2V19ZM20 19C20 19.6 19.6 20 19 20H16.2C15.7 20 15.2 19.6 15.2 19V16.2C15.2 15.7 15.7 15.2 16.2 15.2H19C19.6 15.2 20 15.7 20 16.2V19ZM8.8 19C8.8 19.6 8.3 20 7.8 20H5C4.4 20 4 19.6 4 19V16.2C4 15.7 4.4 15.2 5 15.2H7.8C8.3 15.2 8.8 15.7 8.8 16.2V19Z" fill="#71717A"/>' },
    proto: { body: '<path fill-rule="evenodd" clip-rule="evenodd" d="M10.4 7.7C10.8 8.5 10.6 9.4 9.9 9.8L3.8 13.3C3.1 13.7 2.2 13.5 1.7 12.7C1.3 12 1.6 11.1 2.3 10.7L8.4 7.2C9.1 6.8 10 7 10.4 7.7Z" fill="#F87171"/><path fill-rule="evenodd" clip-rule="evenodd" d="M1.7 11.3C2.2 10.5 3.1 10.3 3.8 10.7L9.9 14.2C10.6 14.6 10.8 15.5 10.4 16.3C10 17 9.1 17.2 8.4 16.8L2.3 13.3C1.6 12.9 1.3 12 1.7 11.3Z" fill="#2563EB"/><path fill-rule="evenodd" clip-rule="evenodd" d="M22.3 11.3C21.8 10.5 20.9 10.3 20.2 10.7L14.1 14.2C13.4 14.6 13.2 15.5 13.6 16.3C14 17 14.9 17.2 15.6 16.8L21.7 13.3C22.4 12.9 22.7 12 22.3 11.3Z" fill="#F59E0B"/><path fill-rule="evenodd" clip-rule="evenodd" d="M13.6 7.7C13.2 8.5 13.4 9.4 14.1 9.8L20.2 13.3C20.9 13.7 21.8 13.5 22.3 12.7C22.7 12 22.4 11.1 21.7 10.7L15.6 7.2C14.9 6.8 14 7 13.6 7.7Z" fill="#2DD4BF"/>' },
    license: { body: '<path d="M13.8 10.2L15.5 8.5C13.6 6.5 10.4 6.5 8.5 8.5C6.5 10.4 6.5 13.6 8.5 15.5C10.4 17.5 13.6 17.5 15.5 15.5L13.8 13.8C12.8 14.7 11.2 14.7 10.2 13.8C9.3 12.8 9.3 11.2 10.2 10.2C11.2 9.3 12.8 9.3 13.8 10.2Z" fill="#64748B"/><path d="M12 2C6.5 2 2 6.5 2 12C2 17.5 6.5 22 12 22C17.5 22 22 17.5 22 12C22 6.5 17.5 2 12 2ZM12 19.5C7.9 19.5 4.5 16.1 4.5 12C4.5 7.9 7.9 4.5 12 4.5C16.1 4.5 19.5 7.9 19.5 12C19.5 16.1 16.1 19.5 12 19.5Z" fill="#64748B"/>' },
    document: { body: '<path d="M6 3C5.4 3 5 3.4 5 4V20C5 20.6 5.4 21 6 21H18C18.6 21 19 20.6 19 20V8C19 7.7 18.9 7.4 18.6 7.2L13.6 3.2C13.4 3.1 13.2 3 13 3H6Z" stroke="#64748B" stroke-width="2" stroke-linejoin="round"/><path d="M12 4V9H18" stroke="#64748B" stroke-width="2" stroke-linejoin="round"/>' },
  };

  function resolveFileIconKey(filePath) {
    const name = formatFilePathParts(filePath).baseName.toLowerCase();
    if (name === 'package.json' || name === 'package-lock.json' || name === '.nvmrc' || name === '.node-version') return 'node';
    if (name === 'pnpm-lock.yaml' || name === 'pnpm-workspace.yaml') return 'pnpm';
    if (/^(?:vite|vitest)\.config\.[cm]?[jt]s$/.test(name)) return 'vite';
    if (/^tsconfig(?:\.[^.]+)?\.json$/.test(name)) return 'ts';
    if (name === '.gitignore' || name === '.gitattributes' || name === '.gitmodules') return 'git';
    if (name === 'license' || name.startsWith('license.')) return 'license';
    if (name === 'makefile' || name.startsWith('.env')) return 'gear';
    if (/\.(?:test|spec)\.[cm]?tsx?$/.test(name)) return 'ts-test';
    if (/\.(?:test|spec)\.[cm]?jsx?$/.test(name)) return 'js-test';
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot + 1) : '';
    switch (ext) {
      case 'ts': case 'mts': case 'cts': return 'ts';
      case 'tsx': return 'react-ts';
      case 'jsx': return 'react';
      case 'js': case 'mjs': case 'cjs': return 'js';
      case 'json': case 'jsonc': return 'brackets-yellow';
      case 'css': case 'scss': case 'less': case 'go': return 'brackets-sky';
      case 'html': case 'htm': case 'xml': case 'rs': return 'code-orange';
      case 'md': case 'mdx': return 'markdown';
      case 'py': return 'python';
      case 'yml': case 'yaml': case 'toml': return 'yaml';
      case 'sh': case 'bash': case 'zsh': case 'ps1': case 'bat': case 'cmd': return 'shell';
      case 'svg': return 'svg';
      case 'proto': case 'pbtxt': return 'proto';
      case 'lock': return 'lock';
      case 'ini': case 'cfg': case 'conf': return 'gear';
      default: return 'document';
    }
  }

  function renderFileBadge(filePath) {
    const spec = AGY_FILE_ICONS[resolveFileIconKey(filePath)] || AGY_FILE_ICONS.document;
    const vb = spec.vb || '0 0 24 24';
    return `<span class="file-icon" aria-hidden="true"><svg width="15" height="15" viewBox="${vb}" fill="none" xmlns="http://www.w3.org/2000/svg">${spec.body}</svg></span>`;
  }

  const MD_PH_PREFIX = '\u0000M';
  const MD_PH_SUFFIX = '\u0000';

  const ML_GREEK_LOWER = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  };
  const ML_GREEK_UPPER = {
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  };
  const ML_NAMED_FUNCS = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
    'sinh', 'cosh', 'tanh', 'coth', 'log', 'ln', 'lg', 'exp',
    'lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf',
    'arg', 'det', 'dim', 'gcd', 'deg', 'Pr', 'ker', 'hom', 'mod', 'bmod', 'pmod',
  ]);
  const ML_BIG_OPS = {
    sum: '∑', prod: '∏', coprod: '∐',
    int: '∫', iint: '∬', iiint: '∭', oint: '∮',
    bigcup: '⋃', bigcap: '⋂', bigoplus: '⨁', bigotimes: '⨂',
  };
  const ML_UNDEROVER_FUNCS = new Set(['lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf']);
  const ML_SYMBOLS = {
    pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', ast: '∗', star: '⋆',
    circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗', odot: '⊙',
    cdotp: '·', cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
    leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
    approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
    ll: '≪', gg: '≫', prec: '≺', succ: '≻', preceq: '⪯', succeq: '⪰',
    perp: '⊥', parallel: '∥', mid: '∣', nmid: '∤',
    in: '∈', notin: '∉', ni: '∋', subset: '⊂', supset: '⊃',
    subseteq: '⊆', supseteq: '⊇', cup: '∪', cap: '∩', setminus: '∖',
    emptyset: '∅', varnothing: '∅',
    forall: '∀', exists: '∃', nexists: '∄', neg: '¬', lnot: '¬',
    land: '∧', wedge: '∧', lor: '∨', vee: '∨', top: '⊤', bot: '⊥',
    to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⇔',
    mapsto: '↦', longrightarrow: '⟶', longleftarrow: '⟵', longleftrightarrow: '⟷',
    uparrow: '↑', downarrow: '↓', Uparrow: '⇑', Downarrow: '⇓',
    infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ',
    Re: 'ℜ', Im: 'ℑ', angle: '∠', triangle: '△', square: '□',
    degree: '°', prime: '′', checkmark: '✓', because: '∵', therefore: '∴',
    langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
    backslash: '\\', Vert: '∥',
  };
  const ML_ESCAPED_CHARS = { '{': '{', '}': '}', '|': '∥', '%': '%', $: '$', _: '_', '&': '&', '#': '#' };
  const ML_SPACES = { quad: '1em', qquad: '2em', ',': '0.167em', ':': '0.222em', '>': '0.222em', ';': '0.278em', '!': '-0.167em', ' ': '0.25em' };
  const ML_ACCENTS = {
    hat: { sym: '^' }, widehat: { sym: '^' },
    bar: { sym: '¯' }, overline: { sym: '¯' },
    tilde: { sym: '˜' }, widetilde: { sym: '˜' },
    vec: { sym: '→' }, dot: { sym: '˙' }, ddot: { sym: '¨' },
    acute: { sym: '´' }, grave: { sym: '`' }, check: { sym: 'ˇ' }, breve: { sym: '˘' },
    overbrace: { sym: '⏞' },
    underline: { sym: '_', under: true }, underbrace: { sym: '⏟', under: true },
  };
  const ML_SIZE_DELIMS = {
    big: '1.2em', bigl: '1.2em', bigr: '1.2em', bigm: '1.2em',
    Big: '1.5em', Bigl: '1.5em', Bigr: '1.5em', Bigm: '1.5em',
    bigg: '1.9em', biggl: '1.9em', biggr: '1.9em', biggm: '1.9em',
    Bigg: '2.3em', Biggl: '2.3em', Biggr: '2.3em', Biggm: '2.3em',
  };
  const ML_BLACKBOARD = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', E: '𝔼', P: 'ℙ', H: 'ℍ', F: '𝔽' };
  const ML_TEXT_FONTS = {
    mathrm: 'ml-rm', operatorname: 'ml-rm', rm: 'ml-rm',
    mathbf: 'ml-bf', boldsymbol: 'ml-bf', bm: 'ml-bf', bf: 'ml-bf',
    mathit: 'ml-it', it: 'ml-it',
    mathcal: 'ml-cal', mathscr: 'ml-cal',
    mathsf: 'ml-sf', mathtt: 'ml-tt',
  };
  const ML_NOOP_CMDS = new Set(['displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle', 'nonumber', 'notag']);
  const ML_ENV_DELIMS = {
    pmatrix: ['(', ')'],
    bmatrix: ['[', ']'],
    Bmatrix: ['{', '}'],
    vmatrix: ['|', '|'],
    Vmatrix: ['∥', '∥'],
    cases: ['{', ''],
  };

  function splitTopLevelTexRows(src) {
    const rows = [];
    let start = 0;
    let brace = 0;
    let envDepth = 0;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c === '\\') {
        if (src.startsWith('\\begin{', i)) { envDepth++; i += 6; continue; }
        if (src.startsWith('\\end{', i)) { envDepth = Math.max(0, envDepth - 1); i += 4; continue; }
        if (src[i + 1] === '\\' && brace === 0 && envDepth === 0) {
          rows.push(src.slice(start, i));
          i++;
          start = i + 1;
          continue;
        }
        if (i + 1 < src.length) i++;
        continue;
      }
      if (c === '{') brace++;
      else if (c === '}') brace = Math.max(0, brace - 1);
    }
    if (rows.length === 0) return [src];
    rows.push(src.slice(start));
    return rows.filter((r, idx) => r.trim().length > 0 || idx < rows.length - 1);
  }

  function compileTexBody(tex, displayMode) {
    const full = renderLatexToMathMl(tex, displayMode);
    const openEnd = full.indexOf('>');
    const closeStart = full.lastIndexOf('</math>');
    if (openEnd === -1 || closeStart <= openEnd) return '<mrow></mrow>';
    return full.slice(openEnd + 1, closeStart);
  }

  function renderLatexToMathMl(tex, displayMode = false) {
    const src = String(tex ?? '').trim();
    if (!src) return '';
    let pos = 0;
    const len = src.length;
    let depth = 0;

    function skipWs() {
      while (pos < len && /\s/.test(src[pos])) pos++;
    }

    function readCommand() {
      pos++;
      if (pos >= len) return '';
      const ch = src[pos];
      if (ch === '\\') { pos++; return '\\'; }
      if (!/[A-Za-z]/.test(ch)) { pos++; return ch; }
      const start = pos;
      while (pos < len && /[A-Za-z]/.test(src[pos])) pos++;
      return src.slice(start, pos);
    }

    function peekCommand() {
      let i = pos;
      while (i < len && /\s/.test(src[i])) i++;
      if (i >= len || src[i] !== '\\') return null;
      i++;
      if (i >= len) return '';
      if (src[i] === '\\') return '\\';
      if (!/[A-Za-z]/.test(src[i])) return src[i];
      const start = i;
      while (i < len && /[A-Za-z]/.test(src[i])) i++;
      return src.slice(start, i);
    }

    function readRawBraceArg() {
      skipWs();
      if (pos >= len) return '';
      if (src[pos] !== '{') { const ch = src[pos]; pos++; return ch; }
      pos++;
      const start = pos;
      let level = 1;
      while (pos < len && level > 0) {
        const c = src[pos];
        if (c === '\\' && pos + 1 < len) { pos += 2; continue; }
        if (c === '{') level++;
        else if (c === '}') {
          level--;
          if (level === 0) { const inner = src.slice(start, pos); pos++; return inner; }
        }
        pos++;
      }
      return src.slice(start, pos);
    }

    function readOptionalBracket() {
      skipWs();
      if (src[pos] !== '[') return null;
      pos++;
      const start = pos;
      let level = 1;
      while (pos < len && level > 0) {
        const c = src[pos];
        if (c === '\\' && pos + 1 < len) { pos += 2; continue; }
        if (c === '[') level++;
        else if (c === ']') {
          level--;
          if (level === 0) { const inner = src.slice(start, pos); pos++; return inner; }
        }
        pos++;
      }
      return src.slice(start, pos);
    }

    function readDelimiter() {
      skipWs();
      if (pos >= len) return '';
      const c = src[pos];
      if (c === '.') { pos++; return ''; }
      if (c === '\\') {
        const cmd = readCommand();
        if (Object.prototype.hasOwnProperty.call(ML_ESCAPED_CHARS, cmd)) return ML_ESCAPED_CHARS[cmd];
        if (Object.prototype.hasOwnProperty.call(ML_SYMBOLS, cmd)) return ML_SYMBOLS[cmd];
        return cmd;
      }
      pos++;
      return c;
    }

    function readGroup() {
      if (depth > 64) return '<mrow></mrow>';
      skipWs();
      if (pos >= len) return '<mrow></mrow>';
      if (src[pos] === '{') {
        pos++;
        depth++;
        const inner = parseSequence(() => src[pos] === '}');
        depth--;
        if (src[pos] === '}') pos++;
        return inner ? `<mrow>${inner}</mrow>` : '<mrow></mrow>';
      }
      const atom = parseAtom();
      return atom.ml || '<mrow></mrow>';
    }

    function parseEnvBody(envName) {
      const endMarker = `\\end{${envName}}`;
      const start = pos;
      let nested = 1;
      while (pos < len && nested > 0) {
        if (src.startsWith(`\\begin{${envName}}`, pos)) {
          nested++;
          pos += `\\begin{${envName}}`.length;
          continue;
        }
        if (src.startsWith(endMarker, pos)) {
          nested--;
          if (nested === 0) {
            const body = src.slice(start, pos);
            pos += endMarker.length;
            return body;
          }
          pos += endMarker.length;
          continue;
        }
        pos++;
      }
      return src.slice(start, pos);
    }

    function splitEnvRows(rawBody) {
      const rows = [];
      let currentRow = [];
      let cellStart = 0;
      let brace = 0;
      for (let i = 0; i < rawBody.length; i++) {
        const c = rawBody[i];
        if (c === '\\') {
          if (rawBody[i + 1] === '\\' && brace === 0) {
            currentRow.push(rawBody.slice(cellStart, i));
            rows.push(currentRow);
            currentRow = [];
            i++;
            cellStart = i + 1;
            continue;
          }
          if (i + 1 < rawBody.length) i++;
          continue;
        }
        if (c === '{') brace++;
        else if (c === '}') brace = Math.max(0, brace - 1);
        else if (c === '&' && brace === 0) {
          currentRow.push(rawBody.slice(cellStart, i));
          cellStart = i + 1;
        }
      }
      currentRow.push(rawBody.slice(cellStart));
      if (currentRow.some((c) => c.trim().length > 0) || rows.length === 0) rows.push(currentRow);
      return rows;
    }

    function renderInnerMathMl(subTex) {
      const savedSrc = String(subTex || '').trim();
      if (!savedSrc) return '<mrow></mrow>';
      return `<mrow>${compileTexBody(savedSrc, false)}</mrow>`;
    }

    function parseAtom() {
      skipWs();
      if (pos >= len) return { ml: '' };
      const ch = src[pos];

      if (ch === '{') {
        pos++;
        if (depth > 64) return { ml: '<mrow></mrow>' };
        depth++;
        const inner = parseSequence(() => src[pos] === '}');
        depth--;
        if (src[pos] === '}') pos++;
        return { ml: inner ? `<mrow>${inner}</mrow>` : '<mrow></mrow>' };
      }

      if (ch === '}') { pos++; return { ml: '' }; }
      if (ch === '~') { pos++; return { ml: '<mspace width="0.25em"/>' }; }

      if (/[0-9]/.test(ch)) {
        const m = src.slice(pos).match(/^\d+(?:\.\d+)?/);
        const num = m ? m[0] : ch;
        pos += num.length;
        return { ml: `<mn>${esc(num)}</mn>` };
      }

      if (/[A-Za-z]/.test(ch)) {
        pos++;
        return { ml: `<mi>${esc(ch)}</mi>` };
      }

      if (ch === '\\') {
        const cmd = readCommand();
        if (!cmd) return { ml: '' };
        if (cmd === '\\') return { ml: '<mspace linebreak="newline"/>' };
        if (ML_NOOP_CMDS.has(cmd)) return { ml: '' };

        if (cmd === 'right') {
          const d = readDelimiter();
          return { ml: d ? `<mo stretchy="true">${esc(d)}</mo>` : '', isRightDelim: true };
        }

        if (cmd === 'left') {
          const leftD = readDelimiter();
          if (depth > 64) return { ml: '<mrow></mrow>' };
          depth++;
          let rightD = '';
          const parts = [];
          while (pos < len) {
            skipWs();
            if (pos >= len) break;
            if (peekCommand() === 'right') {
              readCommand();
              rightD = readDelimiter();
              break;
            }
            const prev = pos;
            const item = parseScriptedAtom();
            if (item.ml) parts.push(item.ml);
            if (pos === prev) pos++;
          }
          depth--;
          const lTag = leftD ? `<mo stretchy="true">${esc(leftD)}</mo>` : '';
          const rTag = rightD ? `<mo stretchy="true">${esc(rightD)}</mo>` : '';
          return { ml: `<mrow>${lTag}${parts.join('')}${rTag}</mrow>` };
        }

        if (Object.prototype.hasOwnProperty.call(ML_SIZE_DELIMS, cmd)) {
          const sz = ML_SIZE_DELIMS[cmd];
          const d = readDelimiter();
          return { ml: d ? `<mo stretchy="true" minsize="${sz}" maxsize="${sz}">${esc(d)}</mo>` : '' };
        }

        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
          const num = readGroup();
          const den = readGroup();
          return { ml: `<mfrac>${num}${den}</mfrac>` };
        }

        if (cmd === 'binom') {
          const n = readGroup();
          const k = readGroup();
          return { ml: `<mrow><mo>(</mo><mfrac linethickness="0">${n}${k}</mfrac><mo>)</mo></mrow>` };
        }

        if (cmd === 'sqrt') {
          const rootIdx = readOptionalBracket();
          const body = readGroup();
          if (rootIdx !== null) return { ml: `<mroot>${body}${renderInnerMathMl(rootIdx)}</mroot>` };
          return { ml: `<msqrt>${body}</msqrt>` };
        }

        if (cmd === 'text' || cmd === 'textrm' || cmd === 'mbox') {
          return { ml: `<mtext>${esc(readRawBraceArg())}</mtext>` };
        }

        if (cmd === 'hspace' || cmd === 'vspace') {
          readRawBraceArg();
          return { ml: '<mspace width="0.5em"/>' };
        }

        if (cmd === 'phantom') return { ml: `<mphantom>${readGroup()}</mphantom>` };

        if (cmd === 'mathbb') {
          const raw = readRawBraceArg();
          if (raw.length === 1 && Object.prototype.hasOwnProperty.call(ML_BLACKBOARD, raw)) {
            return { ml: `<mi>${ML_BLACKBOARD[raw]}</mi>` };
          }
          return { ml: `<mrow class="ml-bf">${renderInnerMathMl(raw)}</mrow>` };
        }

        if (Object.prototype.hasOwnProperty.call(ML_TEXT_FONTS, cmd)) {
          return { ml: `<mrow class="${ML_TEXT_FONTS[cmd]}">${readGroup()}</mrow>` };
        }

        if (Object.prototype.hasOwnProperty.call(ML_ACCENTS, cmd)) {
          const spec = ML_ACCENTS[cmd];
          const body = readGroup();
          return spec.under
            ? { ml: `<munder>${body}<mo>${esc(spec.sym)}</mo></munder>` }
            : { ml: `<mover accent="true">${body}<mo>${esc(spec.sym)}</mo></mover>` };
        }

        if (cmd === 'overset' || cmd === 'stackrel') {
          const top = readGroup();
          const base = readGroup();
          return { ml: `<mover>${base}${top}</mover>` };
        }

        if (cmd === 'underset') {
          const bot = readGroup();
          const base = readGroup();
          return { ml: `<munder>${base}${bot}</munder>` };
        }

        if (cmd === 'begin') {
          const envName = readRawBraceArg().trim();
          if (envName === 'array') readRawBraceArg();
          const rows = splitEnvRows(parseEnvBody(envName));
          const alignAttr = envName === 'cases' ? ' columnalign="left"' : '';
          const trs = rows
            .map((cells) => `<mtr>${cells.map((c) => `<mtd>${renderInnerMathMl(c)}</mtd>`).join('')}</mtr>`)
            .join('');
          const table = `<mtable${alignAttr}>${trs}</mtable>`;
          const delims = ML_ENV_DELIMS[envName];
          if (delims) {
            return {
              ml: `<mrow>${delims[0] ? `<mo stretchy="true">${esc(delims[0])}</mo>` : ''}${table}${delims[1] ? `<mo stretchy="true">${esc(delims[1])}</mo>` : ''}</mrow>`,
            };
          }
          return { ml: table };
        }

        if (Object.prototype.hasOwnProperty.call(ML_SPACES, cmd)) return { ml: `<mspace width="${ML_SPACES[cmd]}"/>` };
        if (Object.prototype.hasOwnProperty.call(ML_ESCAPED_CHARS, cmd)) return { ml: `<mo>${esc(ML_ESCAPED_CHARS[cmd])}</mo>` };
        if (Object.prototype.hasOwnProperty.call(ML_BIG_OPS, cmd)) return { ml: `<mo>${ML_BIG_OPS[cmd]}</mo>`, isBigOp: true };
        if (ML_NAMED_FUNCS.has(cmd)) return { ml: `<mi class="ml-rm">${esc(cmd)}</mi>`, isBigOp: ML_UNDEROVER_FUNCS.has(cmd) };
        if (Object.prototype.hasOwnProperty.call(ML_GREEK_LOWER, cmd)) return { ml: `<mi>${ML_GREEK_LOWER[cmd]}</mi>` };
        if (Object.prototype.hasOwnProperty.call(ML_GREEK_UPPER, cmd)) return { ml: `<mi>${ML_GREEK_UPPER[cmd]}</mi>` };
        if (Object.prototype.hasOwnProperty.call(ML_SYMBOLS, cmd)) return { ml: `<mo>${esc(ML_SYMBOLS[cmd])}</mo>` };

        return { ml: `<mtext>${esc('\\' + cmd)}</mtext>` };
      }

      if (ch === '-' || ch === '−') { pos++; return { ml: '<mo>−</mo>' }; }
      if ('+=<>*()[]|,;:!?/.'.includes(ch) || ch === '%') { pos++; return { ml: `<mo>${esc(ch)}</mo>` }; }
      if (ch === '_' || ch === '^') return { ml: '<mrow></mrow>' };

      pos++;
      if (/[\u0370-\u03FF]/.test(ch)) return { ml: `<mi>${esc(ch)}</mi>` };
      return { ml: `<mtext>${esc(ch)}</mtext>` };
    }

    function parseScriptedAtom() {
      const base = parseAtom();
      let baseMl = base.ml;
      let subMl = null;
      let supMl = null;
      let forceLimits = null;
      let primeCount = 0;

      while (pos < len) {
        skipWs();
        if (pos >= len) break;
        const c = src[pos];
        if (c === "'") {
          while (pos < len && src[pos] === "'") { primeCount++; pos++; }
          continue;
        }
        if (c === '_' && subMl === null) { pos++; subMl = readGroup(); continue; }
        if (c === '^' && supMl === null) { pos++; supMl = readGroup(); continue; }
        const nextCmd = peekCommand();
        if (nextCmd === 'limits') { readCommand(); forceLimits = true; continue; }
        if (nextCmd === 'nolimits') { readCommand(); forceLimits = false; continue; }
        break;
      }

      if (primeCount > 0) {
        const primeTag = `<mo>${'′'.repeat(primeCount)}</mo>`;
        supMl = supMl ? `<mrow>${primeTag}${supMl}</mrow>` : primeTag;
      }
      if (!subMl && !supMl) return base;
      if (!baseMl) baseMl = '<mrow></mrow>';

      const useUnderOver = Boolean(base.isBigOp && (forceLimits === true || (forceLimits !== false && displayMode)));
      if (subMl && supMl) {
        return { ml: useUnderOver ? `<munderover>${baseMl}${subMl}${supMl}</munderover>` : `<msubsup>${baseMl}${subMl}${supMl}</msubsup>` };
      }
      if (subMl) {
        return { ml: useUnderOver ? `<munder>${baseMl}${subMl}</munder>` : `<msub>${baseMl}${subMl}</msub>` };
      }
      return { ml: useUnderOver ? `<mover>${baseMl}${supMl}</mover>` : `<msup>${baseMl}${supMl}</msup>` };
    }

    function parseSequence(stopCheck) {
      const parts = [];
      while (pos < len) {
        skipWs();
        if (pos >= len || stopCheck()) break;
        const prev = pos;
        const item = parseScriptedAtom();
        if (item.ml) parts.push(item.ml);
        if (pos === prev) pos++;
      }
      return parts.join('');
    }

    const topRows = splitTopLevelTexRows(src);
    const bodyMl = topRows.length > 1
      ? `<mtable>${topRows.map((r) => `<mtr><mtd>${compileTexBody(r, displayMode)}</mtd></mtr>`).join('')}</mtable>`
      : parseSequence(() => false);

    return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${displayMode ? 'block' : 'inline'}">${bodyMl || '<mrow></mrow>'}</math>`;
  }

  function isSafeMdUrl(url) {
    return /^(?:https?:\/\/|mailto:)/i.test(String(url || '').trim());
  }

  function scanInlineDollarMath(input, stash) {
    let out = '';
    let i = 0;
    const n = input.length;
    while (i < n) {
      const c = input[i];
      if (c !== '$') { out += c; i++; continue; }
      const prev = i > 0 ? input[i - 1] : '';
      const next = i + 1 < n ? input[i + 1] : '';
      if (prev === '\\' || next === '$' || !next || /\s/.test(next)) { out += c; i++; continue; }
      let j = i + 1;
      let found = -1;
      while (j < n) {
        const ch = input[j];
        if (ch === '\n' || ch === '\r') break;
        if (ch === '\\' && j + 1 < n) { j += 2; continue; }
        if (ch === '$') {
          const beforeClose = input[j - 1];
          const afterClose = j + 1 < n ? input[j + 1] : '';
          if (!/\s/.test(beforeClose) && !/[0-9]/.test(afterClose) && afterClose !== '$') {
            found = j;
            break;
          }
        }
        j++;
      }
      if (found !== -1) {
        out += stash(`<span class="md-math-inline">${renderLatexToMathMl(input.slice(i + 1, found), false)}</span>`);
        i = found + 1;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }

  function applyInlineEmphasis(escaped) {
    return escaped
      .replace(/\*\*\*(?!\s)([^\n]+?)(?<!\s)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*(?!\s)([^\n]+?)(?<!\s)\*\*/g, '<strong>$1</strong>')
      .replace(/~~(?!\s)([^\n]+?)(?<!\s)~~/g, '<del>$1</del>')
      .replace(/(^|[^\*])\*(?!\s|\*)([^\*\n]+?)(?<!\s)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu, '$1<em>$2</em>');
  }

  function renderInlineMarkdown(raw, opts) {
    if (!raw) return '';
    const cleaned = String(raw).replace(/\u0000/g, '');
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `${MD_PH_PREFIX}${idx}${MD_PH_SUFFIX}`;
    };

    let s = cleaned.replace(/``([\s\S]+?)``|`([^`\n]+?)`/g, (_m, dbl, sgl) =>
      stash(`<code>${esc((dbl ?? sgl ?? '').trim())}</code>`),
    );
    s = s.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_m, a, b) =>
      stash(`<span class="md-math-block">${renderLatexToMathMl(a ?? b ?? '', true)}</span>`),
    );
    s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_m, tex) =>
      stash(`<span class="md-math-inline">${renderLatexToMathMl(tex, false)}</span>`),
    );
    s = scanInlineDollarMath(s, stash);
    s = s.replace(
      /\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\((?:<([^>\n]+)>|([^)\n]+(?:\([^)\n]*\)[^)\n]*)*))\)/g,
      (full, label, angleUrl, parenUrl) => {
        const targetUrl = angleUrl !== undefined ? `<${angleUrl}>` : (parenUrl ?? '');
        const link = DshDetailLogic.classifyMdLink(targetUrl);
        if (!link) return full;
        const renderedLabel = applyInlineEmphasis(esc(label)).replace(/\\\$/g, '$');
        if (link.kind === 'external') {
          const titleAttr = link.title ? ` title="${esc(link.title)}"` : '';
          return stash(`<a href="${esc(link.href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`);
        }
        return stash(`<a href="#" class="md-file-link" data-open-file="${esc(link.filePath)}" title="${esc(link.displayTarget)}">${renderedLabel}</a>`);
      },
    );
    s = esc(s).replace(/\\\$/g, '$');
    s = applyInlineEmphasis(s);
    if (opts && opts.boardTokens) {
      s = s.replace(/(^|[\s,;(])(@(?:#?[A-Za-z0-9][A-Za-z0-9._-]{0,63}))/g, '$1<span class="board-mention">$2</span>');
      s = s.replace(
        /(^|[\s(\[{;,.:!?])(#(\d+))(?=$|[\s)\]}.,;:!?])/g,
        (_m, pre, _token, num) => `${pre}<button type="button" class="seq-ref" data-jump-seq="${num}">#${num}</button>`,
      );
    }
    s = s.replace(/\n/g, '<br>');
    for (let pass = 0; pass < 4 && s.includes(MD_PH_PREFIX); pass++) {
      s = s.replace(/\u0000M(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? '');
    }
    return s;
  }

  function isMdBlank(line) {
    return line.trim().length === 0;
  }

  function isMdHr(line) {
    return /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
  }

  function matchMdHeading(line) {
    const m = line.match(/^\s{0,3}(#{1,6})(?:\s+(.*))?$/);
    if (!m) return null;
    const content = (m[2] ?? '').replace(/\s+#+\s*$/, '').trim();
    if (!content && !m[2]) return null;
    return { level: m[1].length, content };
  }

  function matchMdFence(line) {
    const m = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (!m) return null;
    const marker = m[1];
    const char = marker[0];
    if (char === '`' && (m[2] ?? '').includes('`')) return null;
    return { char, minLen: marker.length, lang: (m[2] ?? '').trim().split(/\s+/)[0] ?? '' };
  }

  function splitMdTableRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !(s.length >= 2 && s[s.length - 2] === '\\')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    let inCode = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length && s[i + 1] === '|' && !inCode) { cur += '|'; i++; continue; }
      if (c === '`') { inCode = !inCode; cur += c; continue; }
      if (c === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseMdTableAligns(sepLine) {
    if (!sepLine.includes('|')) return null;
    const cells = splitMdTableRow(sepLine);
    if (cells.length === 0) return null;
    const aligns = [];
    for (const c of cells) {
      if (!/^:?-+:?$/.test(c)) return null;
      if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
      else if (c.endsWith(':')) aligns.push('right');
      else if (c.startsWith(':')) aligns.push('left');
      else aligns.push('');
    }
    return aligns;
  }

  function isMdTableStart(lines, idx) {
    if (idx + 1 >= lines.length) return false;
    if (!lines[idx].includes('|')) return false;
    const aligns = parseMdTableAligns(lines[idx + 1]);
    return aligns !== null && aligns.length > 0;
  }

  function findMdDisplayMathClose(lines, startIdx, kind) {
    const line0 = lines[startIdx].trim();
    if (kind === 'dollar') {
      if (line0.length >= 4 && line0.startsWith('$$') && line0.endsWith('$$')) return startIdx;
      for (let j = startIdx + 1; j < lines.length; j++) {
        if (lines[j].trim().endsWith('$$')) return j;
      }
      return -1;
    }
    if (line0.startsWith('\\[') && line0.endsWith('\\]') && line0.length >= 4) return startIdx;
    for (let j = startIdx + 1; j < lines.length; j++) {
      if (lines[j].trim().endsWith('\\]')) return j;
    }
    return -1;
  }

  function matchMdListItem(line) {
    const ul = line.match(/^(\s*)([-*+])\s+(.*)$/);
    if (ul) return { indent: ul[1].length, ordered: false, startNum: 1, text: ul[3] };
    const ol = line.match(/^(\s*)(\d{1,9})[.)]\s+(.*)$/);
    if (ol) return { indent: ol[1].length, ordered: true, startNum: Number(ol[2]), text: ol[3] };
    return null;
  }

  function renderMdLines(lines) {
    const out = [];
    let i = 0;

    const isStarter = (idx) => {
      const ln = lines[idx];
      if (isMdBlank(ln) || matchMdFence(ln) || matchMdHeading(ln) || isMdHr(ln)) return true;
      const t = ln.trim();
      if (t.startsWith('$$') && findMdDisplayMathClose(lines, idx, 'dollar') !== -1) return true;
      if (t.startsWith('\\[') && findMdDisplayMathClose(lines, idx, 'bracket') !== -1) return true;
      if (/^\s{0,3}>\s?/.test(ln) || matchMdListItem(ln) || isMdTableStart(lines, idx)) return true;
      return false;
    };

    while (i < lines.length) {
      const line = lines[i];
      if (isMdBlank(line)) { i++; continue; }

      const fence = matchMdFence(line);
      if (fence) {
        const codeLines = [];
        i++;
        const closeRe = new RegExp(`^\\s{0,3}${fence.char}{${fence.minLen},}\\s*$`);
        while (i < lines.length) {
          if (closeRe.test(lines[i])) { i++; break; }
          codeLines.push(lines[i]);
          i++;
        }
        const cls = fence.lang ? ` class="lang-${esc(fence.lang)}"` : '';
        out.push(`<pre><code${cls}>${esc(codeLines.join('\n'))}</code></pre>`);
        continue;
      }

      const trimmed = line.trim();
      if (trimmed.startsWith('$$')) {
        const endIdx = findMdDisplayMathClose(lines, i, 'dollar');
        if (endIdx !== -1) {
          const tex = endIdx === i
            ? trimmed.slice(2, -2)
            : [trimmed.slice(2), ...lines.slice(i + 1, endIdx), lines[endIdx].trim().slice(0, -2)].join('\n');
          out.push(`<div class="md-math-block">${renderLatexToMathMl(tex, true)}</div>`);
          i = endIdx + 1;
          continue;
        }
      }
      if (trimmed.startsWith('\\[')) {
        const endIdx = findMdDisplayMathClose(lines, i, 'bracket');
        if (endIdx !== -1) {
          const tex = endIdx === i
            ? trimmed.slice(2, -2)
            : [trimmed.slice(2), ...lines.slice(i + 1, endIdx), lines[endIdx].trim().slice(0, -2)].join('\n');
          out.push(`<div class="md-math-block">${renderLatexToMathMl(tex, true)}</div>`);
          i = endIdx + 1;
          continue;
        }
      }

      const heading = matchMdHeading(line);
      if (heading) {
        out.push(`<h${heading.level}>${renderInlineMarkdown(heading.content)}</h${heading.level}>`);
        i++;
        continue;
      }

      if (isMdHr(line)) { out.push('<hr>'); i++; continue; }

      if (isMdTableStart(lines, i)) {
        const headers = splitMdTableRow(lines[i]);
        const aligns = parseMdTableAligns(lines[i + 1]);
        const colCount = headers.length;
        i += 2;
        const bodyRows = [];
        while (i < lines.length) {
          const rowLine = lines[i];
          if (isMdBlank(rowLine) || matchMdFence(rowLine) || matchMdHeading(rowLine) || isMdHr(rowLine) || /^\s{0,3}>\s?/.test(rowLine)) break;
          if (!rowLine.includes('|')) break;
          bodyRows.push(splitMdTableRow(rowLine));
          i++;
        }
        const thHtml = headers
          .map((cell, cIdx) => `<th${aligns[cIdx] ? ` style="text-align:${aligns[cIdx]}"` : ''}>${renderInlineMarkdown(cell)}</th>`)
          .join('');
        const trsHtml = bodyRows
          .map((row) => {
            const tds = [];
            for (let c = 0; c < colCount; c++) {
              tds.push(`<td${aligns[c] ? ` style="text-align:${aligns[c]}"` : ''}>${renderInlineMarkdown(row[c] ?? '')}</td>`);
            }
            return `<tr>${tds.join('')}</tr>`;
          })
          .join('');
        out.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead>${bodyRows.length > 0 ? `<tbody>${trsHtml}</tbody>` : ''}</table></div>`);
        continue;
      }

      if (/^\s{0,3}>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length) {
          const q = lines[i];
          if (/^\s{0,3}>\s?/.test(q)) { quoteLines.push(q.replace(/^\s{0,3}>\s?/, '')); i++; continue; }
          if (!isMdBlank(q) && !isStarter(i) && quoteLines.length > 0 && !isMdBlank(quoteLines[quoteLines.length - 1])) {
            quoteLines.push(q);
            i++;
            continue;
          }
          break;
        }
        out.push(`<blockquote>${renderMdLines(quoteLines)}</blockquote>`);
        continue;
      }

      const firstList = matchMdListItem(line);
      if (firstList) {
        const parseListAt = (baseIndent, ordered) => {
          const tag = ordered ? 'ol' : 'ul';
          const itemsHtml = [];
          let startAttr = '';
          let first = true;
          while (i < lines.length) {
            const cur = lines[i];
            if (isMdBlank(cur)) {
              let peek = i + 1;
              while (peek < lines.length && isMdBlank(lines[peek])) peek++;
              if (peek >= lines.length) break;
              const nextM = matchMdListItem(lines[peek]);
              if (!nextM || nextM.indent < baseIndent || (nextM.indent === baseIndent && nextM.ordered !== ordered)) break;
              i = peek;
              continue;
            }
            const m = matchMdListItem(cur);
            if (!m || m.indent < baseIndent || (m.indent === baseIndent && m.ordered !== ordered)) break;
            if (first) {
              first = false;
              if (ordered && m.startNum !== 1) startAttr = ` start="${m.startNum}"`;
            }
            let itemText = m.text;
            let taskPrefix = '';
            if (!ordered) {
              const tm = itemText.match(/^\[(x|X| )\]\s+(.*)$/);
              if (tm) {
                const checked = tm[1].toLowerCase() === 'x';
                taskPrefix = `<input type="checkbox" class="md-task-check" disabled${checked ? ' checked' : ''} aria-label="${checked ? 'completed task' : 'incomplete task'}">`;
                itemText = tm[2];
              }
            }
            const contLines = [itemText];
            i++;
            let subHtml = '';
            while (i < lines.length) {
              const nextLn = lines[i];
              if (isMdBlank(nextLn)) break;
              const subM = matchMdListItem(nextLn);
              if (subM) {
                if (subM.indent > m.indent) { subHtml += parseListAt(subM.indent, subM.ordered); continue; }
                break;
              }
              if (matchMdHeading(nextLn) || isMdHr(nextLn) || matchMdFence(nextLn) || isMdTableStart(lines, i)) break;
              if (/^\s{2,}/.test(nextLn)) { contLines.push(nextLn.trim()); i++; continue; }
              break;
            }
            itemsHtml.push(`<li>${taskPrefix}${renderInlineMarkdown(contLines.join('\n'))}${subHtml}</li>`);
          }
          return `<${tag}${startAttr}>${itemsHtml.join('')}</${tag}>`;
        };
        out.push(parseListAt(firstList.indent, firstList.ordered));
        continue;
      }

      const paraLines = [line];
      i++;
      while (i < lines.length && !isStarter(i)) {
        paraLines.push(lines[i]);
        i++;
      }
      out.push(`<p>${renderInlineMarkdown(paraLines.join('\n'))}</p>`);
    }
    return out.join('');
  }

  function renderMarkdownProse(rawText) {
    const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n').trim();
    if (!normalized) return '';
    return renderMdLines(normalized.split('\n'));
  }

  function toFileUri(inputPath) {
    const normalized = String(inputPath || '').replaceAll('\\', '/');
    if (/^[A-Za-z]:\//.test(normalized)) {
      const drive = normalized.slice(0, 2);
      const rest = normalized.slice(2).split('/').map((s) => encodeURIComponent(s)).join('/');
      return `file:///${drive}${rest}`;
    }
    if (normalized.startsWith('/')) {
      return `file://${normalized.split('/').map((s) => encodeURIComponent(s)).join('/')}`;
    }
    return `file:///${normalized.split('/').map((s) => encodeURIComponent(s)).join('/')}`;
  }

  function resolveWorkspaceFile(cwd, filePath) {
    if (/^[A-Za-z]:[/\\]/.test(filePath) || filePath.startsWith('\\\\') || filePath.startsWith('/')) {
      return filePath;
    }
    if (!cwd) return filePath;
    const sep = /^[A-Za-z]:[/\\]/.test(cwd) || cwd.includes('\\') ? '\\' : '/';
    return `${cwd.replace(/[/\\]+$/, '')}${sep}${filePath.replace(/^(?:\.?[/\\])+/, '')}`;
  }

  function openWorkspaceFile(filePath, uriOverride) {
    const target = uriOverride || toFileUri(resolveWorkspaceFile(state.run?.cwd, filePath));
    if (window.sidecar?.ui?.toggleAuxPane) {
      window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: target });
      return;
    }
    showToast(`File: ${target}`);
  }

  function setView(view) {
    state.view = view;
    $('loading').classList.toggle('hidden', view !== 'loading');
    $('board').classList.toggle('hidden', view !== 'board');
    $('empty').classList.toggle('hidden', view !== 'empty');
    if (view === 'empty') {
      const titleEl = $('empty-title');
      const bodyEl = $('empty-body');
      const footEl = $('empty-footnote');
      if (state.scope === 'session') {
        titleEl.textContent = 'No DSH Collab runs in this session';
        bodyEl.innerHTML = 'Delegate a task or team to local <code>dsh</code> in this conversation to inspect runs, members, and diffs here.';
        if (state.totalGlobalRuns > 0) {
          footEl.textContent = `${state.totalGlobalRuns} run${state.totalGlobalRuns === 1 ? '' : 's'} in other conversations — open DSH Collab from the left sidebar for the global dashboard.`;
          footEl.classList.remove('hidden');
        } else {
          footEl.classList.add('hidden');
        }
      } else {
        titleEl.textContent = 'No collaborative DSH runs yet';
        bodyEl.innerHTML = 'Delegate a task or team to local <code>dsh</code> from chat to inspect live members, tasks, and diffs here.';
        footEl.classList.add('hidden');
      }
    }
    if (view === 'board') syncHeaderHeight();
  }

  function syncHeaderHeight() {
    const h = $('header')?.getBoundingClientRect().height;
    if (h) document.documentElement.style.setProperty('--header-h', `${Math.ceil(h)}px`);
  }

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(syncHeaderHeight);
    if ($('header')) ro.observe($('header'));
  }

  function renderEventIcon(kind) {
    const p = 'class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"';
    switch (kind) {
      case 'thought':
        return `<svg ${p}><path d="M8 2.5a4.5 4.5 0 0 0-2.8 8c.4.3.6.8.6 1.3V12h4.4v-.2c0-.5.2-1 .6-1.3A4.5 4.5 0 0 0 8 2.5Z"/><path d="M6.4 13.8h3.2"/></svg>`;
      case 'ran':
        return `<svg ${p}><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M5 6.5l2 1.8-2 1.7"/><path d="M8.5 10H11"/></svg>`;
      case 'edited':
        return `<svg ${p}><path d="M11.3 2.7a1.4 1.4 0 0 1 2 2L5.6 12.4 3 13l.6-2.6 7.7-7.7Z"/></svg>`;
      case 'team':
        return `<svg ${p}><circle cx="6" cy="5.5" r="2"/><path d="M2.5 12.5a3.5 3.5 0 0 1 7 0"/><circle cx="11.2" cy="6.2" r="1.5"/><path d="M10.5 9.8a2.8 2.8 0 0 1 3 2.7"/></svg>`;
      case 'approval':
        return `<svg ${p}><path d="M8 2.2 3.2 4.2v3.6c0 3 2 5 4.8 6 2.8-1 4.8-3 4.8-6V4.2L8 2.2Z"/></svg>`;
      case 'question':
        return `<svg ${p}><circle cx="8" cy="8" r="5.5"/><path d="M6.4 6.2a1.7 1.7 0 0 1 3.2.8c0 1.2-1.6 1.5-1.6 2.5"/></svg>`;
      case 'error':
        return `<svg ${p}><path d="M8 2.4 2.2 13h11.6L8 2.4Z"/><path d="M8 6.5v3"/></svg>`;
      case 'status':
        return `<svg ${p}><circle cx="8" cy="8" r="5.2"/><path d="M8 5.2v3.2"/><circle cx="8" cy="11" r="0.6" fill="currentColor"/></svg>`;
      default:
        return `<svg ${p}><path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2Z"/><path d="M9.5 2v3.5H13"/></svg>`;
    }
  }

  function parseUnifiedDiff(diffText) {
    if (!diffText) return [];
    return diffText.split(/\r?\n/).map((line) => {
      if (
        line.startsWith('diff --git') ||
        line.startsWith('index ') ||
        line.startsWith('new file mode') ||
        line.startsWith('deleted file mode') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ')
      ) return { type: 'meta', text: line };
      if (line.startsWith('@@')) return { type: 'hunk', text: line };
      if (line.startsWith('+')) return { type: 'add', text: line };
      if (line.startsWith('-')) return { type: 'del', text: line };
      return { type: 'context', text: line };
    });
  }

  function filteredRuns() {
    const q = state.search.trim().toLowerCase();
    return state.runs.filter((r) => {
      if (state.statusFilter === 'ACTIVE' && !isActiveStatus(r.status)) return false;
      if (state.statusFilter === 'COMPLETED' && r.status !== 'COMPLETED') return false;
      if (state.statusFilter === 'FAILED' && r.status !== 'FAILED' && r.status !== 'CANCELLED' && r.status !== 'INTERRUPTED') return false;
      if (q) {
        const hay = `${r.title || ''} ${r.memberName || ''} ${r.role || ''} ${r.cwd || ''} ${r.provider || ''} ${r.model || ''} ${r.permissionMode || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderSelectBar() {
    const bar = $('select-bar');
    if (!bar) return;
    const show = state.mode === 'list' && state.activeTab === 'runs' && state.selectMode && state.runs.length > 0;
    bar.classList.toggle('hidden', !show);
    if (!show) return;

    const visibleDeletable = filteredRuns().filter((r) => !isActiveStatus(r.status));
    const allDeletable = state.runs.filter((r) => !isActiveStatus(r.status));
    const selectedVisibleCount = visibleDeletable.filter((r) => state.selectedTaskIds.has(r.taskId)).length;
    const selectedTotal = state.selectedTaskIds.size;

    const allCheck = $('select-all-check');
    if (allCheck) {
      allCheck.disabled = visibleDeletable.length === 0;
      allCheck.checked = visibleDeletable.length > 0 && selectedVisibleCount === visibleDeletable.length;
      allCheck.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleDeletable.length;
    }

    $('select-count-label').textContent = `${selectedTotal} selected`;
    const isConfirming = state.confirmKind === 'selected' || state.confirmKind === 'completed';
    $('select-actions-default').classList.toggle('hidden', isConfirming);
    $('select-confirm').classList.toggle('hidden', !isConfirming);

    const delSelBtn = $('btn-delete-selected');
    delSelBtn.textContent = `Delete selected (${selectedTotal})`;
    delSelBtn.disabled = selectedTotal === 0;

    $('btn-clean-completed').classList.toggle('hidden', allDeletable.length === 0);

    if (state.confirmKind === 'selected') {
      $('select-confirm-label').textContent = `Delete ${selectedTotal} run${selectedTotal === 1 ? '' : 's'}?`;
    } else if (state.confirmKind === 'completed') {
      $('select-confirm-label').textContent = `Clean ${allDeletable.length} completed?`;
    }
  }

  function renderHeaderAndTabs() {
    const isDetail = state.mode === 'detail';
    const hasTasks = state.teamTasks.length > 0;
    const hasBoards = state.boards.length > 0;
    const needsYou = needsYouRuns();
    const hasNeedsYou = needsYou.length > 0;
    const hasOverview =
      Boolean(state.sessionPlan) ||
      state.runs.length >= 2 ||
      state.teamTasks.length > 0 ||
      state.boards.length > 0 ||
      hasNeedsYou;
    const hasGraph = state.runs.length > 0 || state.boards.length > 0;
    if (state.activeTab === 'overview' && !hasOverview) {
      state.activeTab = 'runs';
    }
    if (state.activeTab === 'graph' && !hasGraph) {
      state.activeTab = 'runs';
    }
    if (state.activeTab === 'tasks' && !hasTasks) {
      state.activeTab = 'runs';
    }
    if (state.activeTab === 'board' && !hasBoards) {
      state.activeTab = 'runs';
    }

    $('header-list').classList.toggle('hidden', isDetail);
    $('header-detail').classList.toggle('hidden', !isDetail);
    $('tabs').classList.toggle('hidden', isDetail);

    const scopeEl = $('board-scope');
    if (scopeEl) {
      if (state.scope === 'session') {
        scopeEl.textContent = state.conversationTitle || 'This conversation';
        scopeEl.classList.remove('hidden');
      } else {
        scopeEl.textContent = '';
        scopeEl.classList.add('hidden');
      }
    }

    $('tabbtn-overview').classList.toggle('hidden', !hasOverview);
    $('tabbtn-graph').classList.toggle('hidden', !hasGraph);
    $('tabbtn-tasks').classList.toggle('hidden', !hasTasks);
    $('tabbtn-board').classList.toggle('hidden', !hasBoards);

    const overviewBadge = $('tab-badge-overview');
    if (overviewBadge) {
      overviewBadge.textContent = hasNeedsYou ? String(needsYou.length) : '';
      overviewBadge.classList.toggle('hidden', !hasNeedsYou);
    }

    $('tab-overview')?.classList.toggle('hidden', isDetail || state.activeTab !== 'overview' || !hasOverview);
    $('tab-overview')?.classList.toggle('active', !isDetail && state.activeTab === 'overview' && hasOverview);
    $('tab-runs').classList.toggle('hidden', isDetail || state.activeTab !== 'runs');
    $('tab-runs').classList.toggle('active', !isDetail && state.activeTab === 'runs');
    $('tab-members').classList.toggle('hidden', isDetail || state.activeTab !== 'members');
    $('tab-members').classList.toggle('active', !isDetail && state.activeTab === 'members');
    $('tab-graph')?.classList.toggle('hidden', isDetail || state.activeTab !== 'graph' || !hasGraph);
    $('tab-graph')?.classList.toggle('active', !isDetail && state.activeTab === 'graph' && hasGraph);
    $('tab-models')?.classList.toggle('hidden', isDetail || state.activeTab !== 'models');
    $('tab-models')?.classList.toggle('active', !isDetail && state.activeTab === 'models');
    $('tab-tasks').classList.toggle('hidden', isDetail || state.activeTab !== 'tasks' || !hasTasks);
    $('tab-tasks').classList.toggle('active', !isDetail && state.activeTab === 'tasks' && hasTasks);
    $('tab-board').classList.toggle('hidden', isDetail || state.activeTab !== 'board' || !hasBoards);
    $('tab-board').classList.toggle('active', !isDetail && state.activeTab === 'board' && hasBoards);

    $('view-detail').classList.toggle('hidden', !isDetail);
    $('view-detail').classList.toggle('active', isDetail);

    const hasCompleted = state.runs.some((r) => !isActiveStatus(r.status));
    $('clean-wrap').classList.toggle('hidden', isDetail || !hasCompleted);
    const selBtn = $('btn-select');
    if (selBtn) {
      selBtn.classList.toggle('active', state.selectMode);
      selBtn.setAttribute('aria-pressed', state.selectMode ? 'true' : 'false');
    }

    $('tab-count-runs').textContent = state.runs.length ? String(state.runs.length) : '';
    const aggMemberCount = aggregateMembers().length;
    $('tab-count-members').textContent = aggMemberCount ? String(aggMemberCount) : '';
    const enabledModelCount = state.sessionModels?.policy?.models?.length || 0;
    if ($('tab-count-models')) {
      $('tab-count-models').textContent = enabledModelCount ? String(enabledModelCount) : '';
    }
    $('tab-count-tasks').textContent = state.teamTasks.length ? String(state.teamTasks.length) : '';
    const totalBoardMsgs = state.boards.reduce((acc, b) => acc + (b.messageCount || 0), 0);
    $('tab-count-board').textContent = hasBoards ? String(totalBoardMsgs || state.boards.length) : '';

    document.querySelectorAll('#tabs .tab').forEach((btn) => {
      const on = btn.dataset.tab === state.activeTab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });

    if (isDetail && state.run) {
      const run = state.run;
      const avatarEl = $('detail-avatar');
      if (avatarEl) {
        const detailRole = DshWhaleLogic.resolveWhaleRole({
          name: run.memberName || 'dsh',
          role: run.role,
          kind: 'executor',
          lineageRole: run.lineageRole,
        });
        avatarEl.innerHTML = pixelWhaleTileHtml(
          run.memberName || 'dsh',
          detailRole.whaleKind,
          run.status,
          36,
        );
      }
      const titleEl = $('detail-title');
      if (titleEl) {
        const cleanTitle = run.title ? cleanRunTitle(run) : 'DSH Run';
        titleEl.textContent = cleanTitle;
        titleEl.title = run.title || cleanTitle || '';
      }
      const subEl = $('detail-sub');
      if (subEl) {
        const subParts = [];
        if (run.memberName) subParts.push(`<span class="detail-mention">@${esc(run.memberName)}</span>`);
        subParts.push(`<span class="${statusTagClass(run.status)}">${esc(formatStatusLabel(run.status))}</span>`);
        const permHtml = permissionBadgeHtml(run.permissionMode);
        if (permHtml) subParts.push(permHtml);
        const lineageHtml = lineageTagHtml(run);
        if (lineageHtml) subParts.push(lineageHtml);
        const worktreeHtml = worktreeTagHtml(run);
        if (worktreeHtml) subParts.push(worktreeHtml);
        const modelHtml = modelTagHtml(run.provider || '', run.model, run.reasoningEffort);
        if (modelHtml) subParts.push(modelHtml);
        const durationLabel = formatDuration(run.durationMs);
        const durPrefix = isActiveStatus(run.status) ? 'Working for' : 'Worked for';
        subParts.push(
          `<span class="detail-duration tabular-nums" title="${esc(durPrefix)} ${esc(durationLabel)}">${esc(durationLabel)}</span>`,
        );
        subEl.innerHTML = subParts.join('<span class="detail-sub-sep" aria-hidden="true">·</span>');
      }

      const canDelete = !isActiveStatus(state.run.status);
      $('delete-wrap').classList.toggle('hidden', !canDelete);
      $('btn-delete').classList.toggle('hidden', state.confirmKind === 'delete');
      $('delete-confirm').classList.toggle('hidden', state.confirmKind !== 'delete');
    }

    renderSelectBar();
    renderModelConfig();
    updateBoardFollowUi();
    syncHeaderHeight();
  }

  function isSessionPoolLocked() {
    return (
      Boolean(state.sessionModels?.locked) ||
      Boolean(state.sessionLocked) ||
      state.runs.some((r) => isActiveStatus(r.status))
    );
  }

  function renderModelConfig() {
    const pill = $('btn-model-cfg');
    const pop = $('model-popover');
    if (pop) {
      pop.classList.add('hidden');
      pop.innerHTML = '';
    }
    if (!pill) return;

    const defs = state.sessionModels?.defaults || state.modelCatalog?.defaults || FALLBACK_CATALOG.defaults;
    const defProvider = defs.provider || 'deepseek-official';
    const defModel = defs.model || 'deepseek-flash';
    const defEffort = defs.reasoningEffort || '';
    const compactName = formatCompactModel(defProvider, defModel, defEffort);
    const rawLabel = `${defProvider} / ${defModel}${defEffort ? ` · ${defEffort}` : ''}`;
    const locked = isSessionPoolLocked();
    const lockSvg = locked
      ? '<svg class="icon" width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>'
      : '';
    pill.innerHTML = `${lockSvg}<span>${esc(compactName)}</span>`;
    pill.classList.toggle('active', state.activeTab === 'models');
    pill.setAttribute('aria-expanded', state.activeTab === 'models' ? 'true' : 'false');
    pill.title = locked
      ? `${rawLabel} · Model pool locked while runs are active — click to view Models tab`
      : `${rawLabel} · Click to configure Session model pool & default thinking effort`;
  }

  const runtimeZh = /^zh\b/i.test(window.navigator.language);
  const runtimeErrorsZh = {
    not_found: '未找到 DSH。请安装桌面版，或将 AGY_DSH_ROOT 指向 CLI 包目录。',
    desktop_incomplete: '桌面版安装文件缺失或无法访问。请检查文件权限或修复安装。',
    invalid_command: '请将 AGY_DSH_SDK_COMMAND 设为可执行文件路径或 JSON 格式的命令参数数组。',
    launch_failed: '无法启动 DSH。请检查启动路径和执行权限。',
    temp_home_failed: '无法创建或清理 DSH 临时目录。请检查临时目录权限。',
    sdk_timeout: 'SDK 握手超时。请检查运行环境和 SDK 配置。',
    sdk_input_closed: 'DSH 提前关闭了 SDK 输入通道。请检查 DSH 版本。',
    sdk_read_failed: '无法读取 SDK 握手响应，请重新检测。',
    sdk_exited: 'DSH 在握手完成前退出。请检查 DSH 版本和 SDK 配置。',
    sdk_rejected: 'DSH 拒绝了 SDK 握手请求。请检查 DSH 版本和 SDK 配置。',
  };

  function renderRuntimeModels() {
    const catalog = state.sessionModels;
    const summary = $('runtime-models');
    if (!summary) return;
    if (!Array.isArray(catalog?.providers) || !Array.isArray(catalog.models) || state.modelError) {
      summary.textContent = runtimeZh ? '模型和凭据状态暂不可用' : 'Model and credential status unavailable';
      return;
    }
    const ready = catalog.providers.filter((p) => p.keyStatus === 'ready').length;
    const total = catalog.providers.length;
    summary.textContent = runtimeZh
      ? `已发现 ${catalog.models.length} 个模型 · ${ready}/${total} 个渠道的凭据已就绪`
      : `Models found: ${catalog.models.length} · Provider credentials ready: ${ready}/${total}`;
  }

  async function checkRuntime() {
    const button = $('btn-runtime-check');
    if (button.disabled) return;
    const status = $('runtime-status');
    const error = $('runtime-error');
    button.disabled = true;
    status.dataset.state = 'checking';
    status.textContent = runtimeZh ? '正在检测 SDK 握手…' : 'Checking SDK handshake…';
    error.textContent = '';
    try {
      const result = await postJson('/api/runtime', {});
      const sources = {
        desktop: 'Desktop',
        npm: 'npm CLI',
        path: 'CLI (PATH)',
        custom: runtimeZh ? '自定义命令' : 'Custom command',
        unknown: runtimeZh ? '未识别运行环境' : 'Unknown runtime',
      };
      const source = sources[result.source] || sources.unknown;
      const handshake = result.ready
        ? (runtimeZh ? 'SDK 握手成功' : 'SDK handshake passed')
        : (runtimeZh ? 'SDK 未就绪' : 'SDK unavailable');
      status.dataset.state = result.ready ? 'ready' : 'failed';
      const version = result.version || (result.ready ? (runtimeZh ? '版本未知' : 'Version unknown') : '');
      status.textContent = [source, version, handshake].filter(Boolean).join(' · ');
      if (!result.ready) {
        error.textContent = runtimeZh
          ? runtimeErrorsZh[result.errorCode] || '请检查 DSH 安装和启动配置。'
          : result.error || 'Check the DSH installation and launch settings.';
      }
    } catch {
      status.dataset.state = 'failed';
      status.textContent = runtimeZh ? '运行环境检测不可用' : 'Runtime check unavailable';
      error.textContent = runtimeZh ? '请重启 Antigravity 后重试。' : 'Restart Antigravity and try again.';
    } finally {
      button.disabled = false;
      button.textContent = runtimeZh ? '重新检测' : 'Check again';
    }
  }

  async function loadModels(refresh = false) {
    state.modelsLoading = true;
    if (!state.sessionModels) renderModelsTab();
    try {
      const qs = new URLSearchParams();
      if (state.conversationId) qs.set('conversationId', state.conversationId);
      if (refresh) qs.set('refresh', '1');
      const url = `/api/session-models${qs.toString() ? `?${qs.toString()}` : ''}`;
      const res = await getJson(url);
      if (res && Array.isArray(res.providers)) {
        if (refresh || state.modelsLoadedForConv !== (state.conversationId || '')) {
          state.modelsProviderOrder = [];
        }
        state.sessionModels = res;
        state.modelCatalog = res;
        state.modelsLoadedForConv = state.conversationId || '';
        state.modelError = '';
        renderModelConfig();
        renderHeaderAndTabs();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      state.modelError = `Failed to load models (${msg}).`;
      renderModelConfig();
    } finally {
      state.modelsLoading = false;
      renderRuntimeModels();
      renderModelsTab();
    }
  }

  function renderModelsTabWithAnchor(anchorModelKey) {
    const panel = $('models-panel');
    const findRow = () => {
      if (!panel || !anchorModelKey) return null;
      return [...panel.querySelectorAll('.model-row[data-model-key]')].find(
        (el) => el.dataset.modelKey === anchorModelKey,
      ) || null;
    };
    const beforeRow = findRow();
    const beforeTop = beforeRow ? beforeRow.getBoundingClientRect().top : null;
    renderModelsTab();
    if (beforeTop !== null) {
      const afterRow = findRow();
      if (afterRow) {
        const delta = afterRow.getBoundingClientRect().top - beforeTop;
        if (Math.abs(delta) > 0.5) window.scrollBy(0, delta);
      }
    }
  }

  const MODELS_SAVE_DEBOUNCE_MS = 350;
  const MODEL_STAR_FILLED =
    '<svg class="icon" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1.6 9.9 5.5l4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.6Z"/></svg>';
  const MODEL_STAR_OUTLINE =
    '<svg class="icon" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.9 9.8 5.6l4.1.6-3 2.9.7 4.1L8 11.3l-3.6 1.9.7-4.1-3-2.9 4.1-.6L8 1.9Z"/></svg>';
  let pendingModelsSave = null;
  let modelsSaveTimer = null;
  let modelsSaveInFlight = false;
  let modelsSaveGen = 0;
  let modelsEchoSuppressUntil = 0;

  function syncModelsDomInPlace(anchorModelKey = '', uncheckedKey = '') {
    const sm = state.sessionModels;
    const panel = $('models-panel');
    if (!sm || !panel) return;
    if (state.modelsCheckedOnly && uncheckedKey) {
      renderModelsTabWithAnchor(anchorModelKey);
      return;
    }
    const locked = isSessionPoolLocked();
    const policyModels = Array.isArray(sm.policy?.models) ? sm.policy.models : [];
    const policyByKey = new Map(policyModels.map((m) => [m.modelKey, m]));
    const modelsByKey = new Map((Array.isArray(sm.models) ? sm.models : []).map((m) => [m.modelKey, m]));
    const defaultKey = sm.policy?.defaultModelKey || sm.defaults?.modelKey || '';

    const findAnchor = () => {
      if (!anchorModelKey) return null;
      return [...panel.querySelectorAll('.model-row[data-model-key]')].find(
        (el) => el.dataset.modelKey === anchorModelKey,
      ) || null;
    };
    const beforeRow = findAnchor();
    const beforeTop = beforeRow ? beforeRow.getBoundingClientRect().top : null;

    for (const row of panel.querySelectorAll('.model-row[data-model-key]')) {
      const key = row.dataset.modelKey || '';
      const entry = policyByKey.get(key);
      const checked = Boolean(entry);
      const isDef = key === defaultKey;
      const spec = modelsByKey.get(key);
      const rowReady = spec?.keyStatus === 'ready';
      row.classList.toggle('is-default', isDef);
      const cb = row.querySelector('input[data-toggle-model]');
      if (cb) {
        cb.checked = checked;
        cb.disabled = locked || !rowReady;
      }
      const sel = row.querySelector('select[data-effort-model]');
      if (sel) {
        sel.disabled = !checked || locked;
        const eff = entry?.reasoningEffort || spec?.reasoning?.defaultEffort || 'high';
        if (eff && sel.value !== eff) sel.value = eff;
      }
      const star = row.querySelector('[data-default-model]');
      if (star) {
        star.disabled = !checked || locked;
        star.classList.toggle('is-default', isDef);
        star.title = isDef ? '当前默认首选模型' : '设为本 Session 默认首选';
        star.innerHTML = isDef ? MODEL_STAR_FILLED : MODEL_STAR_OUTLINE;
      }
    }
    const tabCount = $('tab-count-models');
    if (tabCount) tabCount.textContent = policyModels.length ? String(policyModels.length) : '';
    const checkedBtn = $('btn-models-checked-only');
    if (checkedBtn) checkedBtn.textContent = `仅看已勾选 (${policyModels.length})`;
    const sumStrong = panel.querySelector('.models-summary-chip strong');
    if (sumStrong) sumStrong.textContent = String(policyModels.length);
    const saveGlobalBtn = $('btn-models-save-global');
    if (saveGlobalBtn) saveGlobalBtn.disabled = locked || policyModels.length === 0;
    const poolStrip = panel.querySelector('.models-pool-strip');
    if (poolStrip) {
      poolStrip.innerHTML = policyModels
        .map((pm) => {
          const key = pm.modelKey || `${pm.provider || ''}/${pm.model || ''}`;
          const isDef = key === defaultKey;
          const label = formatCompactModel(pm.provider || '', pm.model || key, pm.reasoningEffort || '');
          return `<span class="models-pool-chip${isDef ? ' is-default' : ''}" title="${esc(key)}">${isDef ? '<span class="pool-star" aria-hidden="true">★</span>' : ''}<span>${esc(label || key)}</span></span>`;
        })
        .join('');
    }
    renderModelConfig();
    if (beforeTop !== null) {
      const afterRow = findAnchor();
      if (afterRow) {
        const delta = afterRow.getBoundingClientRect().top - beforeTop;
        if (Math.abs(delta) > 0.5) window.scrollBy(0, delta);
      }
    }
  }

  async function flushSessionModelSave() {
    if (modelsSaveTimer !== null) {
      clearTimeout(modelsSaveTimer);
      modelsSaveTimer = null;
    }
    if (modelsSaveInFlight || !pendingModelsSave) return;
    const batch = pendingModelsSave;
    pendingModelsSave = null;
    const sentGen = modelsSaveGen;
    modelsSaveInFlight = true;
    state.modelSaving = true;
    try {
      const resp = await postJsonResult('/api/session-models', {
        ...(batch.convId ? { conversationId: batch.convId } : {}),
        models: batch.models,
        defaultModelKey: batch.defaultModelKey,
        saveAsGlobalDefault: batch.saveAsGlobalDefault,
      });
      if (resp.ok && resp.data && !resp.data.error) {
        if (resp.data.policySig) state.lastPolicySig = resp.data.policySig;
        modelsEchoSuppressUntil = Date.now() + 2000;
        if (sentGen === modelsSaveGen && !pendingModelsSave && batch.convId === (state.conversationId || '')) {
          state.sessionModels = resp.data;
          state.modelCatalog = resp.data;
          state.modelError = '';
          renderRuntimeModels();
          syncModelsDomInPlace();
          if (batch.saveAsGlobalDefault) {
            showToast(`已设为新会话默认模型池 (首选 ${resp.data.defaults?.modelKey || batch.defaultModelKey})`);
          } else {
            showToast(`已保存 (${batch.models.length} 个可用)`);
          }
        }
      } else {
        pendingModelsSave = null;
        modelsEchoSuppressUntil = 0;
        const msg = resp.data?.error || `HTTP ${resp.status}`;
        state.modelError = msg;
        showToast(msg);
        void loadModels(false);
      }
    } catch (err) {
      pendingModelsSave = null;
      modelsEchoSuppressUntil = 0;
      const msg = err instanceof Error ? err.message : String(err);
      state.modelError = msg;
      showToast(msg);
      void loadModels(false);
    } finally {
      modelsSaveInFlight = false;
      state.modelSaving = false;
      if (pendingModelsSave) void flushSessionModelSave();
    }
  }

  function queueSessionModelSave(nextEntries, nextDefaultKey, opts = {}) {
    if (isSessionPoolLocked()) {
      showToast('有任务运行中，完成后可修改');
      syncModelsDomInPlace(opts.anchorModelKey || '');
      return;
    }
    if (!Array.isArray(nextEntries) || nextEntries.length === 0) {
      showToast('至少保留 1 个可用模型');
      syncModelsDomInPlace(opts.anchorModelKey || '');
      return;
    }
    const convId = state.conversationId || '';
    if (state.sessionModels) {
      state.sessionModels = DshBoardTreeLogic.applyOptimisticModelPolicy(
        state.sessionModels,
        nextEntries,
        nextDefaultKey,
      );
      state.modelCatalog = state.sessionModels;
    }
    modelsSaveGen += 1;
    pendingModelsSave = {
      models: nextEntries.map((m) => ({ ...m })),
      defaultModelKey: state.sessionModels?.policy?.defaultModelKey || nextDefaultKey,
      saveAsGlobalDefault: Boolean(
        (pendingModelsSave?.convId === convId && pendingModelsSave.saveAsGlobalDefault) ||
          opts.saveAsGlobalDefault,
      ),
      convId,
    };
    syncModelsDomInPlace(opts.anchorModelKey || '', opts.uncheckedKey || '');
    if (modelsSaveTimer !== null) {
      clearTimeout(modelsSaveTimer);
      modelsSaveTimer = null;
    }
    if (opts.immediate) void flushSessionModelSave();
    else modelsSaveTimer = setTimeout(() => void flushSessionModelSave(), MODELS_SAVE_DEBOUNCE_MS);
  }

  function renderModelsTab() {
    const panel = $('models-panel');
    if (!panel) return;
    const focusSearch = document.activeElement?.id === 'm-search';
    const selStart = focusSearch ? document.activeElement.selectionStart : null;
    const selEnd = focusSearch ? document.activeElement.selectionEnd : null;

    const sm = state.sessionModels;
    if (!sm || !Array.isArray(sm.providers)) {
      if (state.modelError && !state.modelsLoading) {
        const rawError = String(state.modelError);
        const staleBackendHint = /\b404\b/.test(rawError)
          ? `<div>当前运行的后端 Sidecar 进程（main.mjs）是旧的缓存实例，缺少 /api/session-models 接口。请在 Antigravity 的插件管理器中关闭再启用 agy-dsh-collab，或重启 Antigravity，以重新加载后端进程。</div>
             <div>The running Sidecar backend (main.mjs) is a cached older instance without /api/session-models. Toggle agy-dsh-collab off/on in Antigravity Plugins Manager (or restart Antigravity) to reload it.</div>`
          : '';
        panel.innerHTML = `
          <div class="feed-empty" data-testid="models-error">
            <div class="feed-empty-title">模型加载失败 / Models unavailable</div>
            ${staleBackendHint}
            <div class="model-err">${esc(rawError)}</div>
            <button type="button" id="btn-models-retry" class="ghost-btn sm">重试</button>
          </div>
        `;
        return;
      }
      panel.innerHTML = `<div class="feed-empty"><div class="feed-empty-title">Loading models…</div><div>Scanning official DeepSeek &amp; local DSH channels.</div></div>`;
      return;
    }

    const locked = isSessionPoolLocked();
    const policyModels = Array.isArray(sm.policy?.models) ? sm.policy.models : [];
    const policyByKey = new Map(policyModels.map((m) => [m.modelKey, m]));
    const defaultKey = sm.policy?.defaultModelKey || sm.defaults?.modelKey || '';
    const q = state.modelsSearch.trim().toLowerCase();

    const mappedProviders = sm.providers
      .map((prov) => {
        const hasChecked = (prov.models || []).some((m) => policyByKey.has(m.modelKey));
        const matchingModels = (prov.models || []).filter((m) => {
          if (state.modelsCheckedOnly && !policyByKey.has(m.modelKey)) return false;
          if (!q) return true;
          const hay = `${prov.provider} ${prov.displayName} ${m.id} ${m.name} ${m.api}`.toLowerCase();
          return hay.includes(q);
        });
        return { ...prov, models: matchingModels, hasChecked };
      })
      .filter((p) => p.models.length > 0);
    if (state.modelsProviderOrder.length === 0 && sm.providers.length > 0) {
      state.modelsProviderOrder = DshBoardTreeLogic.computeInitialProviderOrder(
        sm.providers,
        new Set(policyByKey.keys()),
      );
    }
    const filteredProviders = DshBoardTreeLogic.orderModelProviders(
      mappedProviders,
      state.modelsProviderOrder,
    );

    const lockBanner = locked
      ? `<div class="models-lock-banner" data-testid="models-lock-banner">
          <svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>
          <span>有任务运行中，完成后可修改（当前共 ${sm.activeCount || state.runs.filter((r) => isActiveStatus(r.status)).length} 个活跃任务）</span>
        </div>`
      : '';

    const sourceHint =
      sm.scope === 'global'
        ? '全局默认池'
        : sm.policySource === 'session'
          ? '当前 Session 独立模型池'
          : sm.policySource === 'global-default'
            ? '继承全局默认（修改仅影响本 Session）'
            : '内置默认（修改仅影响本 Session）';

    const providerCardsHtml =
      filteredProviders.length === 0
        ? `<div class="feed-empty"><div class="feed-empty-title">No matching models</div><div>Try a different keyword or click Refresh.</div></div>`
        : filteredProviders
            .map((prov) => {
              const ready = prov.keyStatus === 'ready';
              const keyMissing = prov.keyStatus === 'missing';
              const keyLabel = keyMissing
                ? `<span class="key-pill missing" title="请在 DSH 配置密钥 ${esc(prov.apiKeyEnv || '')}">key=missing${prov.apiKeyEnv ? ` · ${esc(prov.apiKeyEnv)}` : ''}</span>`
                : '<span class="key-ready-inline"><span class="key-ready-dot" aria-hidden="true"></span>Ready</span>';
              const rowsHtml = prov.models
                .map((m) => {
                  const checked = policyByKey.has(m.modelKey);
                  const entry = policyByKey.get(m.modelKey);
                  const isDef = m.modelKey === defaultKey;
                  const rowReady = m.keyStatus === 'ready';
                  const canToggle = !locked && rowReady;
                  const canEditEnabled = checked && !locked;
                  const ctxK = Math.round((m.contextWindow || 1000000) / 1024);
                  const outK = Math.round((m.defaultMaxTokens || 128000) / 1000);
                  const efforts = m.reasoning?.efforts || [];
                  const curEffort = entry?.reasoningEffort || m.reasoning?.defaultEffort || 'high';
                  const starSvg = isDef ? MODEL_STAR_FILLED : MODEL_STAR_OUTLINE;

                  const effortControl = !m.supportsReasoning
                    ? '<span class="effort-na" title="Non-reasoning model">—</span>'
                    : `<select class="effort-select" data-effort-model="${esc(m.modelKey)}" ${canEditEnabled ? '' : 'disabled'} aria-label="Thinking effort for ${esc(m.modelKey)}">
                        ${efforts
                          .map(
                            (ef) =>
                              `<option value="${esc(ef.id)}"${ef.id === curEffort ? ' selected' : ''}>${esc(ef.id)}</option>`,
                          )
                          .join('')}
                      </select>`;

                  return `
                    <div class="model-row${isDef ? ' is-default' : ''}${!rowReady ? ' is-missing-key' : ''}" data-model-key="${esc(m.modelKey)}" title="${esc(m.api || '')}">
                      <label class="model-row-left">
                        <input type="checkbox" class="model-check" data-toggle-model="${esc(m.modelKey)}" ${checked ? 'checked' : ''} ${canToggle ? '' : 'disabled'}>
                        <div class="model-info">
                          <div class="model-name-row">
                            <span class="model-display-name">${esc(m.name)}</span>
                            <span class="model-raw-id">${esc(m.id)}</span>
                          </div>
                          <div class="model-meta-line">
                            <span class="model-ctx-line">${ctxK}K ctx · ${outK}K out</span>
                            ${m.supportsMultimodal ? '<span class="vision-badge">Vision</span>' : ''}
                          </div>
                        </div>
                      </label>
                      <div class="model-row-right">
                        ${effortControl}
                        <button type="button" class="star-btn${isDef ? ' is-default' : ''}" data-default-model="${esc(m.modelKey)}" ${canEditEnabled ? '' : 'disabled'} title="${isDef ? '当前默认首选模型' : '设为本 Session 默认首选'}" aria-label="Set default model">
                          ${starSvg}
                        </button>
                      </div>
                    </div>
                  `;
                })
                .join('');

              const displayName = String(prov.displayName || prov.provider || '').trim() || prov.provider;
              const normalizeLabel = (v) => String(v || '').toLowerCase().replace(/[\s_-]+/g, '');
              const showProviderId = normalizeLabel(prov.provider) !== normalizeLabel(displayName);
              const sourceTitle = prov.source ? esc(prov.source) : '';
              return `
                <section class="provider-card${!ready ? ' is-missing-key' : ''}" data-provider="${esc(prov.provider)}">
                  <div class="provider-head">
                    <div class="provider-title-row"${sourceTitle ? ` title="${sourceTitle}"` : ''}>
                      <span class="provider-name">${esc(displayName)}</span>
                      ${showProviderId ? `<span class="provider-id">${esc(prov.provider)}</span>` : ''}
                    </div>
                    <div class="provider-title-row">
                      ${keyLabel}
                    </div>
                  </div>
                  <div class="provider-models">${rowsHtml}</div>
                </section>
              `;
            })
            .join('');

    const poolStripHtml =
      policyModels.length > 0
        ? `<div class="models-pool-strip" aria-label="Enabled model pool">
            ${policyModels
              .map((pm) => {
                const key = pm.modelKey || `${pm.provider || ''}/${pm.model || ''}`;
                const isDef = key === defaultKey;
                const label = formatCompactModel(pm.provider || '', pm.model || key, pm.reasoningEffort || '');
                return `<span class="models-pool-chip${isDef ? ' is-default' : ''}" title="${esc(key)}">${isDef ? '<span class="pool-star" aria-hidden="true">★</span>' : ''}<span>${esc(label || key)}</span></span>`;
              })
              .join('')}
          </div>`
        : '';

    panel.innerHTML = `
      ${lockBanner}
      <div class="models-toolbar">
        <div class="models-toolbar-left">
          <label class="models-search">
            <svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3.25 3.25"/></svg>
            <input id="m-search" type="search" value="${esc(state.modelsSearch)}" placeholder="筛选渠道 / 模型..." aria-label="Search models" autocomplete="off">
          </label>
          <button type="button" id="btn-models-checked-only" class="models-filter-pill${state.modelsCheckedOnly ? ' active' : ''}" aria-pressed="${state.modelsCheckedOnly ? 'true' : 'false'}">仅看已勾选 (${policyModels.length})</button>
          <span class="models-summary-chip">${esc(sourceHint)} · 已勾选 <strong>${policyModels.length}</strong> / ${sm.models?.length || 0}</span>
        </div>
        <div class="models-actions">
          <button type="button" id="btn-models-refresh" class="ghost-btn sm">刷新渠道</button>
          <button type="button" id="btn-models-save-global" class="ghost-btn sm" ${locked || policyModels.length === 0 ? 'disabled' : ''} title="将当前勾选的组合与默认项保存为新开 Session 的全局默认">设为新会话默认</button>
        </div>
      </div>
      ${state.modelError ? `<div class="model-err">${esc(state.modelError)}</div>` : ''}
      ${poolStripHtml}
      <div class="models-providers">${providerCardsHtml}</div>
    `;

    if (focusSearch) {
      const inp = $('m-search');
      if (inp) {
        inp.focus();
        if (selStart !== null && selEnd !== null) inp.setSelectionRange(selStart, selEnd);
      }
    }
  }

  function renderWorkspaces() {
    const sel = $('f-workspace');
    const wrap = $('f-workspace-wrap');
    if (!sel || !wrap) return;
    const hideWs = state.scope === 'session' && state.workspaces.length <= 1;
    wrap.classList.toggle('hidden', hideWs);

    const prev = state.workspace;
    const opts = ['<option value="">All workspaces</option>'].concat(
      state.workspaces.map(
        (ws) => `<option value="${esc(ws)}"${ws === prev ? ' selected' : ''}>${esc(workspaceShort(ws))}</option>`,
      ),
    );
    sel.innerHTML = opts.join('');
    sel.classList.toggle('set', Boolean(prev));

    const stSel = $('f-status');
    if (stSel) {
      stSel.value = state.statusFilter;
      stSel.classList.toggle('set', state.statusFilter !== 'ALL');
    }
    $('f-toggle').classList.toggle('active', Boolean(prev) || state.statusFilter !== 'ALL');
  }

  function deduplicatedOverviewRuns(runs) {
    return DshSonarLogic.deduplicateRuns(Array.isArray(runs) ? runs : state.runs);
  }

  function clusterStatusOf(clusterRuns, done, total) {
    return DshSonarLogic.clusterStatusOf(clusterRuns, done, total);
  }

  function clusterStatusWord(status) {
    if (status === 'done') return 'Done';
    if (status === 'running') return 'Running';
    if (status === 'failed') return 'Failed';
    return 'Waiting';
  }

  function buildClustersOrThreads(runs, plan) {
    const fallbackTitle = String(plan?.title || state.conversationTitle || 'Swarm').trim() || 'Swarm';
    return DshSonarLogic.buildClustersOrThreads(
      Array.isArray(runs) ? runs : state.runs,
      plan,
      fallbackTitle,
    );
  }

  function progressRingHtml(done, total) {
    const size = 22;
    if (total > 0 && done >= total) {
      return `<span class="ov-ring is-done" aria-hidden="true"><svg width="${size}" height="${size}" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.16"/><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.55"/><path d="M7.4 12.3l3 3 6.2-6.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
    }
    const r = 8;
    const circ = 2 * Math.PI * r;
    const segs = Math.max(4, Math.min(12, total > 0 ? total * 2 : 8));
    const segLen = circ / segs;
    const gapFrac = 0.22;
    const activeCount = total > 0 ? Math.max(0, Math.min(segs, Math.round((done / total) * segs))) : 0;
    let segHtml = '';
    for (let i = 0; i < segs; i++) {
      const dash = segLen * (1 - gapFrac);
      const off = -(i * segLen);
      const active = i < activeCount;
      segHtml += `<circle cx="12" cy="12" r="${r}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}"${active ? '' : ' opacity="0.22"'}/>`;
    }
    return `<span class="ov-ring${activeCount > 0 ? ' has-progress' : ''}" aria-hidden="true"><svg width="${size}" height="${size}" viewBox="0 0 24 24"><g transform="rotate(-90 12 12)">${segHtml}</g></svg></span>`;
  }

  function statusGlyphHtml(status) {
    const s = String(status || '').toUpperCase();
    if (s === 'COMPLETED') return '<span class="ov-sicon is-done" aria-hidden="true">✓</span>';
    if (s === 'RUNNING') return '<span class="ov-sicon is-running" aria-hidden="true"><span class="ov-sdot"></span></span>';
    if (s === 'FAILED' || s === 'CANCELLED') {
      return '<span class="ov-sicon is-failed" aria-hidden="true"><span class="ov-sdot"></span></span>';
    }
    if (['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'INTERRUPTED', 'WAITING', 'IN_PROGRESS', 'PENDING'].includes(s)) {
      return '<span class="ov-sicon is-waiting" aria-hidden="true"><span class="ov-sdot"></span></span>';
    }
    return '<span class="ov-sicon is-idle" aria-hidden="true"><span class="ov-sdot"></span></span>';
  }

  function renderOverviewTab() {
    const el = $('overview-panel');
    if (!el) return;
    const plan = state.sessionPlan;
    const runs = state.runs || [];
    const needsYou = needsYouRuns();
    const dedupRuns = deduplicatedOverviewRuns(runs);

    let needsHtml = '';
    if (needsYou.length > 0) {
      needsHtml = `
        <section class="ov-section ov-needs">
          <div class="ov-sec-head">
            <h3 class="ov-sec-title">Needs You</h3>
            <span class="ov-sec-meta">${needsYou.length} waiting</span>
          </div>
          <div class="ov-needs-grid">
            ${needsYou
              .map((r) => {
                const reason = cleanPreviewText(needsYouReason(r));
                const who = r.memberName ? `@${r.memberName}` : '';
                const titleText = cleanRunTitle(r);
                return `
                  <button type="button" class="ov-needs-card" data-task-id="${esc(r.taskId)}" title="${esc(r.title || '')}">
                    <span class="${statusTagClass(r.status)}">${esc(formatStatusLabel(r.status))}</span>
                    <span class="ov-needs-who">${esc(who || titleText || 'DSH Run')}</span>
                    ${who && titleText ? `<span class="ov-needs-title">${esc(titleText)}</span>` : ''}
                    ${reason ? `<span class="ov-needs-reason">${esc(reason)}</span>` : ''}
                  </button>
                `;
              })
              .join('')}
          </div>
        </section>
      `;
    }

    let goalHtml = '';
    if (plan) {
      const planTitle = String(plan.title || '').trim();
      const convTitle = String(state.conversationTitle || '').trim();
      const goalTitleRaw = String(plan.goal?.title || '').trim();
      const goalLineRaw = String(plan.goal?.line || '').trim();
      const planTitleDiffers = Boolean(planTitle && planTitle !== convTitle);
      if (goalTitleRaw || goalLineRaw || planTitleDiffers) {
        const displayTitle = cleanPreviewText(goalTitleRaw || (planTitleDiffers ? planTitle : '') || goalLineRaw);
        let subtitle = '';
        if (goalLineRaw && goalLineRaw !== (goalTitleRaw || (planTitleDiffers ? planTitle : ''))) subtitle = cleanPreviewText(goalLineRaw);
        else if (planTitleDiffers && planTitle !== (goalTitleRaw || goalLineRaw)) subtitle = cleanPreviewText(planTitle);
        goalHtml = `
          <section class="ov-goal-card">
            <div class="ov-goal-label">GOAL</div>
            <div class="ov-goal-title">${esc(displayTitle)}</div>
            ${subtitle && subtitle !== displayTitle ? `<div class="ov-goal-subtitle" title="${esc(subtitle)}">${esc(subtitle)}</div>` : ''}
          </section>
        `;
      }
    }

    const total = dedupRuns.length;
    const done = dedupRuns.filter((r) => r.status === 'COMPLETED').length;
    const runningCount = dedupRuns.filter((r) => r.status === 'RUNNING').length;
    const waitingCount = dedupRuns.filter((r) =>
      ['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'INTERRUPTED', 'WAITING', 'IN_PROGRESS', 'PENDING'].includes(r.status),
    ).length;
    const failedCount = dedupRuns.filter((r) => r.status === 'FAILED' || r.status === 'CANCELLED').length;
    const progOpen = Boolean(state.overviewProgOpen);
    const progStats = [
      runningCount > 0 ? `<span class="ov-prog-stat is-running"><span class="ov-pdot"></span>${runningCount} running</span>` : '',
      waitingCount > 0 ? `<span class="ov-prog-stat is-waiting"><span class="ov-pdot"></span>${waitingCount} waiting</span>` : '',
      failedCount > 0 ? `<span class="ov-prog-stat is-failed"><span class="ov-pdot"></span>${failedCount} failed</span>` : '',
    ]
      .filter(Boolean)
      .join('');
    const taskRowsHtml = dedupRuns
      .map((r) => {
        const activity = cleanPreviewText(r.activity || r.error || r.summary || '');
        const isRunning = r.status === 'RUNNING';
        const workerName = r.memberName ? `@${r.memberName}` : r.role || 'run';
        return `
          <div class="ov-task-row">
            ${statusGlyphHtml(r.status)}
            <div class="ov-task-mid">
              <div class="ov-task-title" title="${esc(r.title || '')}">${esc(cleanRunTitle(r))}</div>
              <div class="ov-task-preview${isRunning ? ' animate-shimmer-text' : ''}">${esc(activity)}</div>
            </div>
            <button type="button" class="ov-worker-chip" data-task-id="${esc(r.taskId)}" title="${esc(r.title || workerName)}">
              ${renderPixelWhaleSvg(r.memberName || 'dsh', DshWhaleLogic.resolveWhaleRole({ name: r.memberName || 'dsh', role: r.role, kind: 'executor', lineageRole: r.lineageRole }).whaleKind, r.status, { width: 18, height: 15, className: 'chip-whale' })}<span>${esc(workerName)}</span>
            </button>
          </div>
        `;
      })
      .join('');
    const progHtml =
      total > 0
        ? `
      <section class="ov-prog-card">
        <button type="button" class="ov-progh" data-toggle-prog aria-expanded="${progOpen ? 'true' : 'false'}">
          ${progressRingHtml(done, total)}
          <span class="ov-prog-title">${done} of ${total} runs done</span>
          ${progStats ? `<span class="ov-prog-stats">${progStats}</span>` : ''}
          <svg class="icon ov-prog-chev${progOpen ? ' open' : ''}" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
        </button>
        ${progOpen && taskRowsHtml ? `<div class="ov-task-list">${taskRowsHtml}</div>` : ''}
      </section>
    `
        : '';

    const clusters = buildClustersOrThreads(runs, plan);
    let threadsHtml = '';
    if (clusters.length > 0) {
      const cardsHtml = clusters
        .map((c) => {
          const expanded = state.expandedThreads.has(c.id);
          const pct = c.total > 0 ? Math.round((c.done / c.total) * 100) : 0;
          const rowsHtml = c.runs
            .map((r) => {
              const wt = r.worktree?.branch
                ? `<span class="ov-wt-badge" title="${esc(r.worktree.worktreePath || '')}">wt:${esc(r.worktree.branch)}</span>`
                : '';
              const worker = r.memberName ? `@${r.memberName}` : r.role || '';
              return `
                <div class="ov-th-task-row" data-task-id="${esc(r.taskId)}" role="button" tabindex="0" title="${esc(r.title || '')}">
                  ${statusGlyphHtml(r.status)}
                  <span class="ov-th-task-title">${esc(cleanRunTitle(r))}</span>
                  ${wt}
                  ${worker ? `<span class="ov-worker-chip ov-worker-chip-sm">${renderPixelWhaleSvg(r.memberName || 'dsh', DshWhaleLogic.resolveWhaleRole({ name: r.memberName || 'dsh', role: r.role, kind: 'executor', lineageRole: r.lineageRole }).whaleKind, r.status, { width: 18, height: 15, className: 'chip-whale' })}<span>${esc(worker)}</span></span>` : ''}
                </div>
              `;
            })
            .join('');
          return `
            <div class="ov-th-card" data-thread-id="${esc(c.id)}">
              <button type="button" class="ov-th-head" data-toggle-thread="${esc(c.id)}" aria-expanded="${expanded ? 'true' : 'false'}">
                <span class="ov-th-dot is-${c.status}"></span>
                <span class="ov-th-title">${esc(c.title)}</span>
                <span class="ov-th-status">${esc(clusterStatusWord(c.status))}</span>
                <span class="ov-mbar" aria-hidden="true"><span class="ov-mbar-fill is-${c.status}" style="width:${pct}%"></span></span>
                <span class="ov-th-count">${c.done}/${c.total}</span>
                <svg class="icon chevron${expanded ? ' open' : ''}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
              </button>
              ${c.goal ? `<div class="ov-th-goal">${esc(cleanPreviewText(c.goal))}</div>` : ''}
              ${expanded ? `<div class="ov-th-tasks">${rowsHtml || '<div class="ov-th-empty">No runs matched this thread yet.</div>'}</div>` : ''}
            </div>
          `;
        })
        .join('');
      threadsHtml = `
        <section class="ov-section ov-threads-sec">
          <div class="ov-sec-head">
            <h3 class="ov-sec-title">Threads</h3>
            <span class="ov-sec-meta">${clusters.length}</span>
          </div>
          <div class="ov-th-list">${cardsHtml}</div>
        </section>
      `;
    }

    let tasksHtml = '';
    if (state.teamTasks.length > 0) {
      const tasks = state.teamTasks;
      const doneT = tasks.filter((t) => t.status === 'completed').length;
      const pctT = Math.round((doneT / tasks.length) * 100);
      const openTasks = tasks.filter((t) => t.status !== 'completed' && t.status !== 'deleted').slice(0, 6);
      const quickLinks = openTasks
        .map((t) => {
          const ownerRun = t.owner ? state.runs.find((r) => r.memberName === t.owner) : null;
          const inner = `<span class="${statusDotClass(t.status)}" aria-hidden="true"></span>${esc(cleanPreviewText(t.subject))}${t.owner ? ` · @${esc(t.owner)}` : ''}`;
          return ownerRun
            ? `<button type="button" class="ov-task-link" data-task-id="${esc(ownerRun.taskId)}">${inner}</button>`
            : `<button type="button" class="ov-task-link" data-open-tab="tasks">${inner}</button>`;
        })
        .join('');
      tasksHtml = `
        <section class="ov-section ov-tasks">
          <div class="ov-sec-head">
            <h3 class="ov-sec-title">Team Tasks</h3>
            <span class="ov-sec-meta">${doneT}/${tasks.length} done</span>
            <button type="button" class="ghost-btn sm" data-open-tab="tasks">Open Team Tasks</button>
          </div>
          <div class="ov-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${tasks.length}" aria-valuenow="${doneT}"><span class="ov-progress-fill" style="width:${pctT}%"></span></div>
          ${quickLinks ? `<div class="ov-task-links">${quickLinks}</div>` : ''}
        </section>
      `;
    }

    const supervisors = [];
    if (plan?.supervisorName) supervisors.push(plan.supervisorName);
    for (const r of runs) {
      if (r.lineageRole && r.lineageRole !== 'direct') {
        const lbl = formatAgySubagentLabel(r.lineageLabel || r.subagentLabel || r.subagentConversationId || r.lineageRole);
        if (lbl && !supervisors.some((s) => s.toLowerCase() === lbl.toLowerCase())) supervisors.push(lbl);
      }
    }
    const hasSupervisor = supervisors.length > 0;
    const memberTiles = dedupRuns
      .map((r) => {
        const rawName = String(r.memberName || r.role || r.taskId || 'member').trim().replace(/^@+/, '');
        const kind = DshWhaleLogic.resolveWhaleRole({
          name: rawName,
          role: r.role,
          kind: 'executor',
          lineageRole: r.lineageRole,
        }).whaleKind;
        return `
          <button type="button" class="ov-member-tile" data-task-id="${esc(r.taskId)}" title="${esc(cleanRunTitle(r))}">
            ${memberAvatarTileHtml(rawName, kind, r.status, 38)}
            <span class="ov-member-name">@${esc(rawName)}</span>
          </button>
        `;
      })
      .join('');
    const teamHtml =
      dedupRuns.length > 0
        ? `
      <section class="ov-section ov-team-sec">
        <div class="ov-lead-card">
          <span class="ov-lead-tile">${pixelWhaleTileHtml('boss', 'boss', 'running', 34)}</span>
          <div class="ov-lead-info">
            <div class="ov-lead-name">Boss${hasSupervisor ? '<span class="ov-lead-sup">Flash Supervisor</span>' : ''}</div>
            <div class="ov-lead-sub">${dedupRuns.length} member${dedupRuns.length === 1 ? '' : 's'}${plan?.supervisorName ? ` · Supervisor ${esc(plan.supervisorName)}` : ''}</div>
          </div>
        </div>
        <div class="ov-member-row">${memberTiles}</div>
      </section>
    `
        : '';

    el.innerHTML = `${needsHtml}${goalHtml}${progHtml}${threadsHtml}${tasksHtml}${teamHtml}`;
  }

  function statusDotState(status) {
    const cls = statusDotClass(status);
    if (cls.includes('running')) return 'running';
    if (cls.includes('waiting')) return 'waiting';
    if (cls.includes('failed')) return 'failed';
    return 'completed';
  }

  function truncateSvgText(value, maxLen) {
    return DshSonarLogic.truncateSvgByWidth(value, maxLen || 24);
  }

  function shortModelLabel(provider, model) {
    let m = String(model || '').trim();
    if (!m) return '';
    const p = String(provider || '').trim();
    if (p && m.startsWith(`${p}/`)) m = m.slice(p.length + 1);
    if (p && m.startsWith(`${p} / `)) m = m.slice(p.length + 3);
    m = m.replace(/^deepseek-official\//, '');
    if (m === 'deepseek-flash') return 'flash';
    if (m === 'deepseek-v4-pro') return 'v4-pro';
    if (m.startsWith('deepseek-')) m = m.slice('deepseek-'.length);
    return m;
  }

  function svgNodeHtml(node) {
    const w = node.w || 176;
    const h = node.h || 46;
    const cls = ['graph-node', node.cls || ''].filter(Boolean).join(' ');
    const attrs = [];
    if (node.taskId) attrs.push(`data-task-id="${esc(node.taskId)}"`);
    if (node.boardAuthor) attrs.push(`data-board-author="${esc(node.boardAuthor)}"`);
    if (node.openTab) attrs.push(`data-open-tab="${esc(node.openTab)}"`);
    const a11y = attrs.length ? ' tabindex="0" role="button"' : '';
    const dotState = node.status ? statusDotState(node.status) : '';
    const dot = dotState ? `<circle class="graph-dot ${dotState}" cx="15" cy="${h / 2}" r="4"/>` : '';
    const textX = dotState ? 28 : 14;
    const labelY = node.sub ? h / 2 - 3 : h / 2 + 4;
    const subY = h / 2 + 13;
    const availPx = Math.max(24, w - textX - 14);
    const maxLabelUnits = DshSonarLogic.fitNodeTextUnits(availPx, 'label');
    const maxSubUnits = DshSonarLogic.fitNodeTextUnits(availPx, 'sub');
    const labelText = DshSonarLogic.truncateSvgByWidth(node.label, maxLabelUnits);
    const subText = node.sub ? DshSonarLogic.truncateMonoByWidth(node.sub, maxSubUnits) : '';
    const label = `<text class="graph-node-label" x="${textX}" y="${labelY}">${esc(labelText)}</text>`;
    const sub = node.sub
      ? `<text class="graph-node-sub" x="${textX}" y="${subY}">${esc(subText)}</text>`
      : '';
    const fullTitle = node.title || [node.label, node.sub].filter(Boolean).join(' · ');
    const title = fullTitle ? `<title>${esc(fullTitle)}</title>` : '';
    const rawClipKey = String(node.id || `${Math.round(node.x)}_${Math.round(node.y)}`);
    let clipHash = 2166136261;
    for (let i = 0; i < rawClipKey.length; i += 1) {
      clipHash ^= rawClipKey.charCodeAt(i);
      clipHash = Math.imul(clipHash, 16777619);
    }
    const clipId = `gn-clip-${rawClipKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}-${(clipHash >>> 0).toString(36)}`;
    const clipW = Math.max(12, w - 10);
    return `<g class="${cls}"${attrs.length ? ` ${attrs.join(' ')}` : ''}${a11y} transform="translate(${Math.round(node.x)},${Math.round(node.y)})"><defs><clipPath id="${clipId}"><rect x="0" y="0" width="${clipW}" height="${h}" rx="8"/></clipPath></defs>${title}<rect class="graph-node-box" width="${w}" height="${h}" rx="8"/>${dot}<g clip-path="url(#${clipId})">${label}${sub}</g></g>`;
  }

  function svgEdgePath(from, to, cls, extra = '') {
    const x1 = from.x + from.w;
    const y1 = from.y + from.h / 2;
    const x2 = to.x;
    const y2 = to.y + to.h / 2;
    const dx = Math.max(24, Math.abs(x2 - x1) / 2);
    const d = `M${Math.round(x1)} ${Math.round(y1)} C${Math.round(x1 + dx)} ${Math.round(y1)}, ${Math.round(x2 - dx)} ${Math.round(y2)}, ${Math.round(x2)} ${Math.round(y2)}`;
    return `<path class="graph-edge ${cls || ''}" d="${d}" fill="none"${extra}/>`;
  }

  function renderTeamTasksDag() {
    const tasks = state.teamTasks.filter((t) => t.status !== 'deleted');
    if (!tasks.some((t) => Array.isArray(t.blockedBy) && t.blockedBy.length > 0)) return '';
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const depthMemo = new Map();
    const visiting = new Set();
    const depthOf = (task) => {
      if (depthMemo.has(task.id)) return depthMemo.get(task.id);
      if (visiting.has(task.id)) return 0;
      visiting.add(task.id);
      let d = 0;
      for (const dep of task.blockedBy || []) {
        const depTask = byId.get(dep);
        if (depTask) d = Math.max(d, depthOf(depTask) + 1);
      }
      visiting.delete(task.id);
      depthMemo.set(task.id, d);
      return d;
    };
    const maxDepth = tasks.reduce((m, t) => Math.max(m, depthOf(t)), 0);
    const cols = Array.from({ length: maxDepth + 1 }, () => []);
    for (const t of tasks) cols[depthOf(t)].push(t);
    const PAD = 16;
    const HEAD_H = 26;
    const NODE_W = 176;
    const NODE_H = 46;
    const ROW_GAP = 14;
    const COL_GAP = 64;
    const colHeights = cols.map((c) => c.length * NODE_H + Math.max(0, c.length - 1) * ROW_GAP);
    const maxColH = Math.max(...colHeights, 0);
    const width = PAD * 2 + cols.length * NODE_W + Math.max(0, cols.length - 1) * COL_GAP;
    const height = PAD + HEAD_H + maxColH + PAD;
    const nodesTop = PAD + HEAD_H;
    const nodeById = new Map();
    cols.forEach((col, ci) => {
      const x = PAD + ci * (NODE_W + COL_GAP);
      const colH = colHeights[ci];
      const offsetY = (maxColH - colH) / 2;
      col.forEach((t, ri) => {
        const node = {
          id: `task:${t.id}`,
          x,
          y: nodesTop + offsetY + ri * (NODE_H + ROW_GAP),
          w: NODE_W,
          h: NODE_H,
          label: t.subject || t.id,
          sub: `${t.owner ? `@${t.owner} · ` : ''}${formatStatusLabel(t.status)}`,
          status: t.status,
          openTab: 'tasks',
          title: `${t.subject || t.id} (${t.id})`,
          cls: 'graph-node-task',
          maxLabel: 24,
          maxSub: 28,
        };
        nodeById.set(t.id, node);
      });
    });
    const edges = [];
    for (const t of tasks) {
      const to = nodeById.get(t.id);
      for (const dep of t.blockedBy || []) {
        const from = nodeById.get(dep);
        if (from && to) edges.push(svgEdgePath(from, to, 'is-dep', ' marker-end="url(#task-dep-arrow)"'));
      }
    }
    const svg = `
      <svg class="graph-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Team tasks dependency graph">
        <defs>
          <marker id="task-dep-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path class="graph-arrow-head is-dep" d="M0 0L10 5L0 10Z"/>
          </marker>
        </defs>
        ${edges.join('')}
        ${[...nodeById.values()].map(svgNodeHtml).join('')}
      </svg>
    `;
    return `<div class="graph-dag"><div class="graph-dag-title">Team Tasks DAG</div><div class="graph-wrap">${svg}</div></div>`;
  }

  function filteredGraphRuns() {
    const plan = state.sessionPlan;
    let list;
    if (state.graphScope === 'latest') {
      list = DshSonarLogic.splitLatestWaveRuns(state.runs, plan);
      if (list.length === 0) list = DshSonarLogic.deduplicateRuns(state.runs);
    } else {
      list = Array.isArray(state.runs) ? [...state.runs] : [];
    }
    if (state.graphHideFailed) {
      list = list.filter((r) => !['FAILED', 'CANCELLED', 'INTERRUPTED'].includes(String(r.status || '').toUpperCase()));
    }
    return list;
  }

  function buildSonarLayout() {
    const rawRuns = filteredGraphRuns();
    const plan = state.sessionPlan;
    const fallbackTitle = String(plan?.title || state.conversationTitle || 'Swarm').trim() || 'Swarm';
    const pods = DshSonarLogic.buildClustersOrThreads(rawRuns, plan, fallbackTitle).filter(
      (c) => (Array.isArray(c.runs) && c.runs.length > 0) || (c.kind === 'plan' && c.total > 0),
    );
    const layout = DshSonarLogic.layoutSonarPods(pods, {
      scope: state.graphScope === 'all' ? 'all' : 'latest',
      expandArchive: Boolean(state.sonarExpandArchive),
    });
    return { layout, pods, rawRuns, plan };
  }

  function clampSonarPan(v) {
    return DshSonarLogic.clampSonarPan(v);
  }

  function getGraphStageEl() {
    return document.querySelector('#graph-panel .graph-canvas-stage');
  }

  function getGraphPanBounds(view, base) {
    if (view === 'sonar') {
      return { x: DshSonarLogic.PAN_LIMIT, y: DshSonarLogic.PAN_LIMIT };
    }
    return {
      x: Math.max(220, Math.round((Number(base?.width) || 640) * 0.85)),
      y: Math.max(220, Math.round((Number(base?.height) || 580) * 0.85)),
    };
  }

  function getGraphViewport(view) {
    if (view === 'lineage') {
      return { zoom: state.lineageZoom, panX: state.lineagePanX, panY: state.lineagePanY };
    }
    if (view === 'board') {
      return { zoom: state.boardGraphZoom, panX: state.boardGraphPanX, panY: state.boardGraphPanY };
    }
    return { zoom: state.sonarZoom, panX: state.sonarPanX, panY: state.sonarPanY };
  }

  function setGraphViewportFields(view, zoom, panX, panY, base) {
    const bounds = getGraphPanBounds(view, base);
    const z = DshSonarLogic.clampSonarZoom(zoom);
    const px = panX !== undefined ? DshSonarLogic.clampSonarPan(panX, bounds.x) : undefined;
    const py = panY !== undefined ? DshSonarLogic.clampSonarPan(panY, bounds.y) : undefined;
    if (view === 'lineage') {
      state.lineageZoom = z;
      if (px !== undefined) state.lineagePanX = px;
      if (py !== undefined) state.lineagePanY = py;
    } else if (view === 'board') {
      state.boardGraphZoom = z;
      if (px !== undefined) state.boardGraphPanX = px;
      if (py !== undefined) state.boardGraphPanY = py;
    } else {
      state.sonarZoom = z;
      if (px !== undefined) state.sonarPanX = px;
      if (py !== undefined) state.sonarPanY = py;
    }
  }

  function graphViewBoxString(view, base, zoom, panX, panY) {
    const bounds = getGraphPanBounds(view, base);
    const z = DshSonarLogic.clampSonarZoom(zoom);
    const w = base.width / z;
    const h = base.height / z;
    const cx = base.x + base.width / 2 + DshSonarLogic.clampSonarPan(panX, bounds.x);
    const cy = base.y + base.height / 2 + DshSonarLogic.clampSonarPan(panY, bounds.y);
    return `${(cx - w / 2).toFixed(2)} ${(cy - h / 2).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}`;
  }

  function getGraphBaseVb(stageEl) {
    const stage = stageEl || getGraphStageEl();
    if (stage && stage.dataset.baseVb) {
      const parts = stage.dataset.baseVb.split(/\s+/).map(Number);
      if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
        return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
      }
    }
    const kind = stage?.dataset?.graphKind || state.graphView || 'sonar';
    return kind === 'sonar' ? sonarLastBaseVb : null;
  }

  function updateGraphViewBoxDom(stageEl) {
    const stage = stageEl || getGraphStageEl();
    if (!stage) return;
    const kind = stage.dataset.graphKind || state.graphView || 'sonar';
    const svg = stage.querySelector('.graph-canvas-svg');
    const base = getGraphBaseVb(stage);
    if (!svg || !base) return;
    const vp = getGraphViewport(kind);
    svg.setAttribute('viewBox', graphViewBoxString(kind, base, vp.zoom, vp.panX, vp.panY));
    const pct = stage.querySelector('[data-sonar-zoom="reset"]');
    if (pct) pct.textContent = `${Math.round(DshSonarLogic.clampSonarZoom(vp.zoom) * 100)}%`;
  }

  function applyGraphViewState(nextZoom, nextPanX, nextPanY, stageEl) {
    const stage = stageEl || getGraphStageEl();
    const kind = stage?.dataset?.graphKind || state.graphView || 'sonar';
    const base = getGraphBaseVb(stage);
    setGraphViewportFields(kind, nextZoom, nextPanX, nextPanY, base);
    if (kind === 'sonar') {
      const nextLod = DshSonarLogic.getSonarLod(state.sonarZoom);
      if (nextLod !== state.sonarLod) {
        state.sonarLod = nextLod;
        renderGraphTab();
        return;
      }
    }
    updateGraphViewBoxDom(stage);
  }

  function setGraphZoom(nextZoom, anchor) {
    const stage = anchor?.stage || getGraphStageEl();
    const kind = stage?.dataset?.graphKind || state.graphView || 'sonar';
    const base = anchor?.base || getGraphBaseVb(stage);
    if (!base) return;
    const vp = getGraphViewport(kind);
    const oldZoom = DshSonarLogic.clampSonarZoom(vp.zoom);
    const newZoom = DshSonarLogic.clampSonarZoom(nextZoom);
    if (Math.abs(newZoom - oldZoom) < 0.0001) return;
    const bounds = getGraphPanBounds(kind, base);
    let panX = DshSonarLogic.clampSonarPan(vp.panX, bounds.x);
    let panY = DshSonarLogic.clampSonarPan(vp.panY, bounds.y);
    if (anchor) {
      const oldW = base.width / oldZoom;
      const oldH = base.height / oldZoom;
      const newW = base.width / newZoom;
      const newH = base.height / newZoom;
      panX = DshSonarLogic.clampSonarPan(panX + (anchor.fx - 0.5) * (oldW - newW), bounds.x);
      panY = DshSonarLogic.clampSonarPan(panY + (anchor.fy - 0.5) * (oldH - newH), bounds.y);
    }
    applyGraphViewState(newZoom, panX, panY, stage);
  }

  function sonarViewBoxString(base, zoom, panX, panY) {
    return graphViewBoxString('sonar', base, zoom, panX, panY);
  }

  function getSonarBaseVb() {
    return getGraphBaseVb();
  }

  function updateSonarViewBoxDom() {
    updateGraphViewBoxDom();
  }

  function applySonarViewState(nextZoom, nextPanX, nextPanY) {
    applyGraphViewState(nextZoom, nextPanX, nextPanY);
  }

  function setSonarZoom(nextZoom, anchor) {
    setGraphZoom(nextZoom, anchor);
  }

  function selectSonarPodInPlace(podId) {
    const nextId = podId || '';
    if (nextId !== state.sonarSelectedPodId) {
      state.inspectorHeight = 0;
    }
    state.sonarSelectedPodId = nextId;
    const isBoss = nextId === DshSonarLogic.BOSS_NODE_ID;
    const panel = $('graph-panel');
    if (panel) {
      panel.querySelectorAll('.sonar-pod').forEach((el) => {
        el.classList.toggle('is-selected', Boolean(nextId) && !isBoss && el.dataset.podId === nextId);
      });
      panel.querySelectorAll('.sonar-boss, .ln-boss').forEach((el) => {
        el.classList.toggle('is-selected', isBoss);
      });
    }
    const slot = document.querySelector('#graph-panel .sonar-inspector-slot');
    if (slot) {
      if (isBoss) {
        slot.innerHTML = renderSonarBossInspector(sonarLastLayout || lineageLastLayout);
      } else {
        const node =
          podId && sonarLastLayout && Array.isArray(sonarLastLayout.nodes)
            ? sonarLastLayout.nodes.find((n) => n.id === podId) || null
            : null;
        slot.innerHTML = node ? renderSonarInspector(node) : '';
      }
      const stage = slot.closest?.('.graph-canvas-stage') || getGraphStageEl();
      if (stage) stage.classList.toggle('has-inspector', Boolean(slot.innerHTML.trim()));
    }
  }

  function sonarPodVisualState(node) {
    const runs = Array.isArray(node?.runs) ? node.runs : [];
    const statuses = runs.map((r) => String(r?.status || '').toUpperCase());
    if (
      statuses.some((s) =>
        ['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'WAITING'].includes(s),
      )
    ) {
      return 'waiting';
    }
    const podStatus = String(node?.status || '').toLowerCase();
    if (podStatus === 'waiting') return 'waiting';
    if (
      statuses.some((s) => ['FAILED', 'CANCELLED', 'INTERRUPTED'].includes(s)) ||
      podStatus === 'failed'
    ) {
      return 'failed';
    }
    if (
      node?.ring === 'active' ||
      podStatus === 'running' ||
      statuses.some((s) => s === 'RUNNING' || s === 'IN_PROGRESS')
    ) {
      return 'active';
    }
    if (node?.ring === 'archive') return 'archive';
    if (
      podStatus === 'done' ||
      (Number(node?.total) > 0 && Number(node?.done) >= Number(node?.total))
    ) {
      return 'done';
    }
    return 'recent';
  }

  function sonarSpokeClass(node, visualState) {
    if (visualState === 'waiting') return 'is-waiting';
    if (visualState === 'failed') return 'is-failed';
    if (node.ring === 'archive' || visualState === 'archive') return 'is-archive';
    if (visualState === 'active') return 'is-active';
    if (visualState === 'done') return 'is-done';
    return 'is-done';
  }

  function sonarWhaleKind(pod, run) {
    return DshWhaleLogic.resolveSonarWhaleKind(pod, run);
  }

  function sonarWhaleStatus(status) {
    const s = String(status || '').toUpperCase();
    if (s === 'COMPLETED') return 'COMPLETED';
    if (s === 'FAILED' || s === 'CANCELLED' || s === 'INTERRUPTED') return 'FAILED';
    if (
      s === 'WAITING' ||
      s === 'WAITING_APPROVAL' ||
      s === 'WAITING_QUESTION' ||
      s === 'NEEDS_ASSISTANCE'
    ) {
      return s;
    }
    if (s === 'RUNNING' || s === 'IN_PROGRESS' || s === 'ACTIVE') return 'RUNNING';
    return s || 'COMPLETED';
  }

  function sonarWhaleSvgAt(run, pod, cx, cy, scale = 1) {
    if (!run) return '';
    const name = String(run.memberName || run.role || 'run');
    const kind = sonarWhaleKind(pod, run);
    const status = sonarWhaleStatus(run.status);
    const inner = renderPixelWhaleSvg(name, kind, status, { innerOnly: true });
    const s = Number(scale) > 0 ? Number(scale) : 1;
    const tx = (cx - 11 * s).toFixed(1);
    const ty = (cy - 9 * s).toFixed(1);
    const tf = Math.abs(s - 1) < 0.001 ? `translate(${tx},${ty})` : `translate(${tx},${ty}) scale(${s})`;
    return `<g class="sonar-whale" transform="${tf}" shape-rendering="crispEdges">${inner}</g>`;
  }

  function sonarPillSvg(rawLabel, cx, cy, maxUnits) {
    const label = DshSonarLogic.truncateSvgByWidth(rawLabel, maxUnits);
    const pillW = Math.max(32, Math.ceil(DshSonarLogic.svgTextWidth(label) * 6.0) + 16);
    const pillH = 17;
    return `<g class="sonar-pod-caption">
      <rect class="sonar-pod-pill" x="${(cx - pillW / 2).toFixed(1)}" y="${(cy - pillH / 2).toFixed(1)}" width="${pillW}" height="${pillH}" rx="${(pillH / 2).toFixed(1)}"/>
      <text class="sonar-pod-pill-text" x="${cx.toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="middle">${esc(label)}</text>
    </g>`;
  }

  function renderSonarPodNode(node, lod, selectedId) {
    const visualState = sonarPodVisualState(node);
    const isSelected = Boolean(selectedId) && node.id === selectedId;
    const classes = ['sonar-pod', `ring-${node.ring}`, `state-${visualState}`];
    if (node.isOverflow) classes.push('is-overflow');
    if (node.hasSupervisor) classes.push('is-supervisor');
    if (isSelected) classes.push('is-selected');
    const titleText = node.isOverflow
      ? `${node.title} · ${node.count} pod${node.count === 1 ? '' : 's'}`
      : `${node.title} · ${node.done}/${node.total} done`;
    let inner = `<title>${esc(titleText)}</title>`;
    inner += `<circle class="sonar-pod-halo" r="${(node.r + 6.5).toFixed(1)}"/>`;
    if (node.isOverflow) {
      inner += `<circle class="sonar-pod-disc" r="${node.r}"/>`;
      inner += `<text class="sonar-overflow-count" x="0" y="2" text-anchor="middle">+${esc(node.count)}</text>`;
      const subLabel = node.isArchiveBucket ? 'archived' : 'more';
      inner += `<text class="sonar-overflow-label" x="0" y="14" text-anchor="middle">${esc(subLabel)}</text>`;
      return `<g class="${classes.join(' ')}" data-pod-id="${esc(node.id)}" transform="translate(${node.x.toFixed(1)},${node.y.toFixed(1)})" tabindex="0" role="button">${inner}</g>`;
    }
    inner += `<circle class="sonar-pod-disc" r="${node.r}"/>`;
    inner += `<circle class="sonar-pod-rim" r="${(node.r - 1.6).toFixed(1)}"/>`;
    const runs = Array.isArray(node.visibleRuns) ? node.visibleRuns : [];
    const n = Math.min(3, runs.length);
    const hasOverflowBubble = node.overflowWhales > 0;
    const soloScale = DshSonarLogic.computeSonarWhaleScale(n, hasOverflowBubble, lod);
    if (lod === 'compact') {
      if (runs[0]) inner += sonarWhaleSvgAt(runs[0], node, 0, -5, soloScale);
      const ratioLabel = `${node.done}/${node.total}`;
      const ratioMax = Math.max(4, Math.floor((node.r * 2 + 8) / 6.0));
      const label = DshSonarLogic.truncateSvgByWidth(ratioLabel, ratioMax);
      const pillW = Math.max(28, Math.ceil(DshSonarLogic.svgTextWidth(label) * 6.0) + 14);
      const cy = node.r - 4;
      inner += `<g class="sonar-pod-caption is-compact"><rect class="sonar-pod-pill" x="${(-pillW / 2).toFixed(1)}" y="${(cy - 8).toFixed(1)}" width="${pillW}" height="16" rx="8"/><text class="sonar-pod-pill-text" x="0" y="${(cy + 3.2).toFixed(1)}" text-anchor="middle">${esc(label)}</text></g>`;
      return `<g class="${classes.join(' ')}" data-pod-id="${esc(node.id)}" transform="translate(${node.x.toFixed(1)},${node.y.toFixed(1)})" tabindex="0" role="button">${inner}</g>`;
    }
    let centers;
    if (n <= 1) centers = [hasOverflowBubble ? -node.r * 0.14 : 0];
    else if (n === 2) {
      centers = hasOverflowBubble
        ? [-node.r * 0.34, node.r * 0.04]
        : [-node.r * 0.27, node.r * 0.27];
    } else {
      centers = hasOverflowBubble
        ? [-node.r * 0.56, -node.r * 0.18, node.r * 0.22]
        : [-node.r * 0.52, 0, node.r * 0.52];
    }
    const isSolo = n === 1 && !hasOverflowBubble;
    const whaleCy = isSolo ? (lod === 'detail' ? -8 : -5) : (lod === 'detail' ? -10 : -8);
    const whaleScale = isSolo ? soloScale : 1;
    if (n > 0) {
      runs.slice(0, n).forEach((r, idx) => {
        const cx = centers[idx] || 0;
        inner += sonarWhaleSvgAt(r, node, cx, whaleCy, whaleScale);
        if (lod === 'detail') {
          const dotState = statusDotState(r.status);
          const halfH = 9 * (n === 1 && !hasOverflowBubble ? soloScale : 1);
          const dotCy = whaleCy + halfH + 4.5;
          const labelCy = whaleCy + halfH + 13.5;
          inner += `<circle class="sonar-status-dot ${dotState}" cx="${cx.toFixed(1)}" cy="${dotCy.toFixed(1)}" r="2.1"/>`;
          const rawName = String(r.memberName || r.role || cleanRunTitle(r) || 'run')
            .trim()
            .replace(/^@+/, '');
          const slotW = n === 1 ? node.r * 1.55 : (node.r * (hasOverflowBubble ? 1.55 : 1.9)) / n;
          const maxLabelUnits = Math.max(4, Math.floor(slotW / 4.2));
          const memberLabel = DshSonarLogic.truncateSvgByWidth(`@${rawName}`, maxLabelUnits);
          inner += `<text class="sonar-pod-member-label" x="${cx.toFixed(1)}" y="${labelCy.toFixed(1)}" text-anchor="middle">${esc(memberLabel)}</text>`;
        }
      });
    }
    if (hasOverflowBubble) {
      const bx = node.r * 0.68;
      const by = 3;
      inner += `<g class="sonar-more-bubble" transform="translate(${bx.toFixed(1)},${by.toFixed(1)})"><circle r="7.5"/><text x="0" y="2.8" text-anchor="middle">+${esc(node.overflowWhales)}</text></g>`;
    }
    if (lod === 'detail' && node.totalTokens > 0) {
      const tokLabel = formatCompactTokens(node.totalTokens);
      const chipW = Math.max(34, Math.ceil(DshSonarLogic.svgTextWidth(tokLabel) * 4.4) + 10);
      const chipY = -node.r + 5;
      inner += `<g class="sonar-pod-token-chip"><rect x="${(-chipW / 2).toFixed(1)}" y="${chipY.toFixed(1)}" width="${chipW}" height="13" rx="6.5"/><text x="0" y="${(chipY + 9.5).toFixed(1)}" text-anchor="middle">${esc(tokLabel)}</text></g>`;
    }
    const maxPillUnits = Math.max(6, Math.floor((node.r * 2 + 20) / 6.0));
    inner += sonarPillSvg(`${node.title} · ${node.done}/${node.total}`, 0, node.r - 4, maxPillUnits);
    return `<g class="${classes.join(' ')}" data-pod-id="${esc(node.id)}" transform="translate(${node.x.toFixed(1)},${node.y.toFixed(1)})" tabindex="0" role="button">${inner}</g>`;
  }

  function renderSonarStageSvg(layout, stateInfo = {}) {
    const lod = stateInfo.lod || 'standard';
    const selectedId = stateInfo.selectedId || '';
    const dialR = DshSonarLogic.DIAL_R;
    let ticksHtml = '';
    for (let i = 0; i < 72; i++) {
      const rad = (i * 5 * Math.PI) / 180;
      const major = i % 6 === 0;
      const len = major ? 12 : 5;
      const x1 = Math.cos(rad) * (dialR - len);
      const y1 = Math.sin(rad) * (dialR - len);
      const x2 = Math.cos(rad) * dialR;
      const y2 = Math.sin(rad) * dialR;
      ticksHtml += `<line class="sonar-tick${major ? ' is-major' : ''}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    }
    const ringsHtml = [
      { key: 'active', r: DshSonarLogic.SONAR_RINGS.active, label: 'ACTIVE' },
      { key: 'recent', r: DshSonarLogic.SONAR_RINGS.recent, label: 'RECENT WAVE' },
      { key: 'archive', r: DshSonarLogic.SONAR_RINGS.archive, label: 'ARCHIVE' },
    ]
      .map((ring) => {
        const lr = ring.r;
        const ang = (-48 * Math.PI) / 180;
        const lx = Math.cos(ang) * lr;
        const ly = Math.sin(ang) * lr;
        return `<circle class="sonar-ring is-${ring.key}" cx="0" cy="0" r="${lr}"/>
          <text class="sonar-ring-label" x="${lx.toFixed(1)}" y="${(ly - 3).toFixed(1)}" text-anchor="middle" transform="rotate(-32 ${lx.toFixed(1)} ${(ly - 3).toFixed(1)})">${ring.label}</text>`;
      })
      .join('');
    const nodes = Array.isArray(layout.nodes) ? layout.nodes : [];
    const bossR = Number(layout.boss?.r) || DshSonarLogic.BOSS_R;
    const spokesHtml = nodes
      .map((node) => {
        const dist = Math.hypot(node.x, node.y) || 1;
        const ux = node.x / dist;
        const uy = node.y / dist;
        const sx = ux * (bossR + 2);
        const sy = uy * (bossR + 2);
        const ex = node.x - ux * (node.r + 2);
        const ey = node.y - uy * (node.r + 2);
        const visualState = sonarPodVisualState(node);
        const spokeCls = sonarSpokeClass(node, visualState);
        let html = `<line class="sonar-spoke ${spokeCls}" x1="${sx.toFixed(1)}" y1="${sy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}"/>`;
        if (node.ring === 'active' && !node.isOverflow) {
          const span = Math.max(10, dist - bossR - node.r);
          const centerAngle = Math.atan2(node.y, node.x);
          const pulseState =
            visualState === 'waiting' ? 'is-waiting' : visualState === 'failed' ? 'is-failed' : 'is-active';
          [0.28, 0.5, 0.72].forEach((frac, idx) => {
            const rr = bossR + span * frac;
            if (rr <= bossR + 2 || rr >= dist - node.r - 2) return;
            const half = Math.min(0.26, 12 / rr);
            const a1 = centerAngle - half;
            const a2 = centerAngle + half;
            const x1 = Math.cos(a1) * rr;
            const y1 = Math.sin(a1) * rr;
            const x2 = Math.cos(a2) * rr;
            const y2 = Math.sin(a2) * rr;
            html += `<path class="sonar-pulse p${idx + 1} ${pulseState}" d="M${x1.toFixed(1)} ${y1.toFixed(1)} A${rr.toFixed(1)} ${rr.toFixed(1)} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}"/>`;
          });
        }
        return html;
      })
      .join('');
    const boss = layout.boss || { x: 0, y: 0, r: DshSonarLogic.BOSS_R, done: 0, total: 0 };
    const bossLabel = `Boss · ${boss.done}/${boss.total}`;
    const bossPillW = Math.max(64, Math.ceil(DshSonarLogic.svgTextWidth(bossLabel) * 6.0) + 18);
    const bossPillH = 18;
    const bossPillCy = boss.r - 1;
    const bossSelected = selectedId === DshSonarLogic.BOSS_NODE_ID;
    const bossWhale = renderPixelWhaleSvg('boss', 'boss', 'running', { innerOnly: true });
    const bossSvg = `<g class="sonar-boss${bossSelected ? ' is-selected' : ''}" data-boss-hub="1" transform="translate(0,0)" tabindex="0" role="button" aria-label="Boss session overview">
      <title>${esc(`Boss / Session · ${boss.done}/${boss.total} done — Click for session overview, double-click to reset view`)}</title>
      <circle class="sonar-boss-halo sonar-boss-halo-2" r="${boss.r + 13}"/>
      <circle class="sonar-boss-halo sonar-boss-halo-1" r="${boss.r + 6}"/>
      <circle class="sonar-boss-disc" r="${boss.r}"/>
      <circle class="sonar-star" cx="-25" cy="-21" r="1.4" fill="#FEF08A"/>
      <circle class="sonar-star" cx="23" cy="-27" r="1.1" fill="#BAE6FD"/>
      <circle class="sonar-star" cx="27" cy="14" r="1.1" fill="rgba(255,255,255,0.45)"/>
      <circle class="sonar-star" cx="-19" cy="24" r="1" fill="rgba(255,255,255,0.45)"/>
      <circle class="sonar-star" cx="-8" cy="-33" r="0.9" fill="#BAE6FD"/>
      <g transform="translate(-29.7,-24.3) scale(2.7)" shape-rendering="crispEdges">${bossWhale}</g>
      <g class="sonar-boss-caption">
        <rect class="sonar-boss-pill-bg" x="${(-bossPillW / 2).toFixed(1)}" y="${(bossPillCy - bossPillH / 2).toFixed(1)}" width="${bossPillW}" height="${bossPillH}" rx="${bossPillH / 2}"/>
        <text class="sonar-boss-pill-text" x="0" y="${(bossPillCy + 3.6).toFixed(1)}" text-anchor="middle">${esc(bossLabel)}</text>
      </g>
    </g>`;
    const podsHtml = nodes.map((node) => renderSonarPodNode(node, lod, selectedId)).join('');
    const defsHtml = `<defs>
      <radialGradient id="sonar-band-archive" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="var(--sonar-band-archive-a)"/>
        <stop offset="100%" stop-color="var(--sonar-band-archive-b)"/>
      </radialGradient>
      <radialGradient id="sonar-band-recent" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="var(--sonar-band-recent-a)"/>
        <stop offset="100%" stop-color="var(--sonar-band-recent-b)"/>
      </radialGradient>
      <radialGradient id="sonar-band-active" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="var(--sonar-band-active-a)"/>
        <stop offset="100%" stop-color="var(--sonar-band-active-b)"/>
      </radialGradient>
      <radialGradient id="sonar-pod-grad-active" cx="38%" cy="32%" r="72%">
        <stop offset="0%" stop-color="var(--sonar-pod-active-a)"/>
        <stop offset="100%" stop-color="var(--sonar-pod-active-b)"/>
      </radialGradient>
      <radialGradient id="sonar-pod-grad-done" cx="38%" cy="32%" r="72%">
        <stop offset="0%" stop-color="var(--sonar-pod-done-a)"/>
        <stop offset="100%" stop-color="var(--sonar-pod-done-b)"/>
      </radialGradient>
      <radialGradient id="sonar-pod-grad-waiting" cx="38%" cy="32%" r="72%">
        <stop offset="0%" stop-color="var(--sonar-pod-waiting-a)"/>
        <stop offset="100%" stop-color="var(--sonar-pod-waiting-b)"/>
      </radialGradient>
      <radialGradient id="sonar-pod-grad-failed" cx="38%" cy="32%" r="72%">
        <stop offset="0%" stop-color="var(--sonar-pod-failed-a)"/>
        <stop offset="100%" stop-color="var(--sonar-pod-failed-b)"/>
      </radialGradient>
      <radialGradient id="sonar-pod-grad-archive" cx="38%" cy="32%" r="72%">
        <stop offset="0%" stop-color="var(--sonar-pod-archive-a)"/>
        <stop offset="100%" stop-color="var(--sonar-pod-archive-b)"/>
      </radialGradient>
      <radialGradient id="sonar-pod-grad-default" cx="38%" cy="32%" r="72%">
        <stop offset="0%" stop-color="var(--sonar-pod-default-a)"/>
        <stop offset="100%" stop-color="var(--sonar-pod-default-b)"/>
      </radialGradient>
      <linearGradient id="sonar-sweep-grad" x1="0%" y1="0%" x2="100%" y2="30%">
        <stop offset="0%" stop-color="var(--sonar-sweep-a)" stop-opacity="0.11"/>
        <stop offset="100%" stop-color="var(--sonar-sweep-a)" stop-opacity="0"/>
      </linearGradient>
    </defs>`;
    const sweepEndX = (Math.sin(Math.PI / 4) * dialR).toFixed(1);
    const sweepEndY = (-Math.cos(Math.PI / 4) * dialR).toFixed(1);
    return `
      ${defsHtml}
      <g class="sonar-dial">
        <circle class="sonar-band is-archive" cx="0" cy="0" r="${dialR}" fill="url(#sonar-band-archive)"/>
        <circle class="sonar-band is-recent" cx="0" cy="0" r="${DshSonarLogic.SONAR_RINGS.recent + 28}" fill="url(#sonar-band-recent)"/>
        <circle class="sonar-band is-active" cx="0" cy="0" r="${DshSonarLogic.SONAR_RINGS.active + 24}" fill="url(#sonar-band-active)"/>
        <line class="sonar-crosshair" x1="${-dialR}" y1="0" x2="${dialR}" y2="0"/>
        <line class="sonar-crosshair" x1="0" y1="${-dialR}" x2="0" y2="${dialR}"/>
        <g class="sonar-sweep" aria-hidden="true">
          <circle cx="0" cy="0" r="${dialR}" fill="none"/>
          <path class="sonar-sweep-wedge" d="M0 0 L0 ${-dialR} A${dialR} ${dialR} 0 0 1 ${sweepEndX} ${sweepEndY} Z" fill="url(#sonar-sweep-grad)"/>
        </g>
        <circle class="sonar-dial-ring" cx="0" cy="0" r="${dialR}"/>
        ${ticksHtml}
        ${ringsHtml}
      </g>
      <g class="sonar-spokes">${spokesHtml}</g>
      ${bossSvg}
      <g class="sonar-pods">${podsHtml}</g>
    `;
  }

  function renderSonarZoomBarHtml(zoom) {
    const pct = Math.round(DshSonarLogic.clampSonarZoom(zoom) * 100);
    return `<div class="sonar-zoom-bar" role="group" aria-label="Radar zoom">
      <button type="button" class="sonar-zoom-btn" data-sonar-zoom="out" title="Zoom out" aria-label="Zoom out">−</button>
      <button type="button" class="sonar-zoom-pct" data-sonar-zoom="reset" title="Reset zoom to 100%">${pct}%</button>
      <button type="button" class="sonar-zoom-btn" data-sonar-zoom="in" title="Zoom in" aria-label="Zoom in">+</button>
      <button type="button" class="sonar-zoom-btn sonar-zoom-fit" data-sonar-zoom="fit" title="Fit radar">Fit</button>
    </div>`;
  }

  function sonarInspectorMemberRowHtml(r, pod) {
    if (!r) return '';
    const rawName = String(r.memberName || r.role || r.taskId || 'run').trim().replace(/^@+/, '');
    const kind = sonarWhaleKind(pod, r);
    const statusUp = String(r.status || '').toUpperCase();
    const tok = Number(r.usage?.totalTokens ?? r.totalTokens ?? 0) || 0;
    const omitTok = tok <= 0 && (statusUp === 'FAILED' || statusUp === 'CANCELLED');
    const tokHtml = omitTok ? '' : `<span class="sonar-insp-tok">${esc(formatCompactTokens(tok))}</span>`;
    const title = cleanRunTitle(r) || rawName;
    return `<button type="button" class="sonar-insp-row" data-task-id="${esc(r.taskId)}" title="${esc(title)}">
      ${pixelWhaleTileHtml(rawName, kind, r.status, 28)}
      <span class="sonar-insp-main">
        <span class="sonar-insp-name">@${esc(rawName)}</span>
        <span class="sonar-insp-caps">
          <span class="${statusTagClass(r.status)}">${esc(formatStatusLabel(r.status))}</span>
          ${permissionBadgeHtml(r.permissionMode)}
          ${modelTagHtml(r.provider || '', r.model, r.reasoningEffort)}
        </span>
      </span>
      <span class="sonar-insp-meta">
        <span class="sonar-insp-dur">${esc(formatDuration(r.durationMs))}</span>
        ${tokHtml}
      </span>
    </button>`;
  }

  function renderInspectorHandleHtml() {
    return '<div class="sonar-insp-handle" data-insp-resize role="separator" aria-orientation="horizontal" aria-label="Drag to resize inspector" title="Drag up/down to resize (double-click to toggle half height)"><span></span></div>';
  }

  function inspectorSizeStyle() {
    return state.inspectorHeight > 0
      ? ` style="--insp-max-h:${Math.round(state.inspectorHeight)}px"`
      : '';
  }

  function renderSonarBossInspector(layout) {
    const boss = layout?.boss || { done: 0, total: 0 };
    const scopedRuns = DshSonarLogic.sortRunsForPod(filteredGraphRuns());
    const runningCount = scopedRuns.filter((r) => String(r.status || '').toUpperCase() === 'RUNNING').length;
    const waitingCount = scopedRuns.filter((r) =>
      ['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'WAITING'].includes(String(r.status || '').toUpperCase()),
    ).length;
    const failedCount = scopedRuns.filter((r) =>
      ['FAILED', 'CANCELLED', 'INTERRUPTED'].includes(String(r.status || '').toUpperCase()),
    ).length;
    const totalTokens = scopedRuns.reduce((sum, r) => sum + DshSonarLogic.runTokens(r), 0);
    const parts = [`${boss.done} of ${boss.total} done`];
    if (runningCount > 0) parts.push(`${runningCount} running`);
    if (waitingCount > 0) parts.push(`${waitingCount} waiting`);
    if (failedCount > 0) parts.push(`${failedCount} failed`);
    if (totalTokens > 0) parts.push(formatCompactTokens(totalTokens));
    const bossStatus = runningCount > 0 ? 'running' : waitingCount > 0 ? 'waiting' : 'completed';
    const bossTitle = state.conversationTitle || state.sessionPlan?.title || 'Boss / Session';
    const goal = state.sessionPlan?.goal;
    const goalHtml = goal?.title
      ? `<div class="sonar-boss-goal"><span class="sonar-boss-goal-label">GOAL</span><span class="sonar-boss-goal-title">${esc(goal.title)}</span>${goal.line ? `<span class="sonar-boss-goal-line">${esc(goal.line)}</span>` : ''}</div>`
      : '';
    const urgent = scopedRuns.filter((r) => NEEDS_YOU_STATUSES.includes(r.status));
    const needsHtml = urgent.length
      ? `<div class="sonar-boss-needs">
          <div class="sonar-boss-needs-head">Needs You · ${urgent.length}</div>
          ${urgent
            .map((r) => {
              const rawName = String(r.memberName || r.role || r.taskId || 'worker').trim().replace(/^@+/, '');
              return `<button type="button" class="sonar-boss-needs-row" data-task-id="${esc(r.taskId)}">
                <span class="sonar-boss-needs-name">@${esc(rawName)}</span>
                <span class="${statusTagClass(r.status)}">${esc(formatStatusLabel(r.status))}</span>
                <span class="sonar-boss-needs-reason">${esc(cleanPreviewText(needsYouReason(r)))}</span>
              </button>`;
            })
            .join('')}
        </div>`
      : '';
    const body = scopedRuns.length
      ? scopedRuns.map((r) => sonarInspectorMemberRowHtml(r, null)).join('')
      : '<div class="sonar-insp-empty">No member runs in current scope.</div>';
    return `<section class="sonar-inspector sonar-boss-inspector" aria-label="Boss session inspector"${inspectorSizeStyle()}>
      ${renderInspectorHandleHtml()}
      <div class="sonar-insp-head">
        ${pixelWhaleTileHtml('boss', 'boss', bossStatus, 28)}
        <div class="sonar-insp-head-main">
          <div class="sonar-insp-title">${esc(bossTitle)}</div>
          <div class="sonar-insp-sub">${esc(parts.join(' · '))}</div>
        </div>
        <div class="sonar-boss-insp-actions">
          <button type="button" class="ghost-btn sm" data-open-tab="overview">Overview</button>
          ${state.boards.length > 0 ? '<button type="button" class="ghost-btn sm" data-open-tab="board">Board</button>' : ''}
          <button type="button" class="ghost-btn sm" data-sonar-zoom="fit">Fit</button>
        </div>
        <button type="button" class="icon-btn sonar-insp-close" data-close-inspector aria-label="Close session inspector" title="Close">×</button>
      </div>
      <div class="sonar-insp-scroll">
        ${goalHtml}
        ${needsHtml}
        <div class="sonar-insp-body">${body}</div>
      </div>
    </section>`;
  }

  function renderSonarInspector(node) {
    if (!node) return '';
    const showExpand = Boolean(
      node.isArchiveBucket || (state.sonarExpandArchive && node.ring === 'archive'),
    );
    const expandLabel = state.sonarExpandArchive ? 'Collapse archive' : 'Expand on radar';
    let body = '';
    if (node.isOverflow) {
      const folded = Array.isArray(node.overflowPods) ? node.overflowPods : [];
      body = folded
        .map((p) => {
          const rows = (Array.isArray(p.runs) ? p.runs : [])
            .map((r) => sonarInspectorMemberRowHtml(r, p))
            .join('');
          const pDone = p.done ?? 0;
          const pTotal = p.total ?? (Array.isArray(p.runs) ? p.runs.length : 0);
          return `<div class="sonar-insp-group">
            <div class="sonar-insp-group-head">
              <span class="sonar-insp-group-title">${esc(p.title || 'Pod')}</span>
              <span class="sonar-insp-group-count">${esc(`${pDone}/${pTotal}`)}</span>
            </div>
            ${rows || '<div class="sonar-insp-empty">No member runs in this pod.</div>'}
          </div>`;
        })
        .join('');
    } else {
      const rows = (Array.isArray(node.runs) ? node.runs : [])
        .map((r) => sonarInspectorMemberRowHtml(r, node))
        .join('');
      body = rows || '<div class="sonar-insp-empty">No member runs matched this pod yet.</div>';
    }
    const allInspRuns = node.isOverflow
      ? (Array.isArray(node.overflowPods) ? node.overflowPods : []).flatMap((p) =>
          Array.isArray(p?.runs) ? p.runs : [],
        )
      : Array.isArray(node.runs)
        ? node.runs
        : [];
    const wtBranches = [
      ...new Set(
        allInspRuns
          .map((r) => String(r?.worktree?.branch || '').trim())
          .filter(Boolean),
      ),
    ];
    const wtSuffix =
      wtBranches.length > 0
        ? ` · wt:${wtBranches[0]}${wtBranches.length > 1 ? ` +${wtBranches.length - 1}` : ''}`
        : '';
    const tokSuffix = node.totalTokens > 0 ? ` · ${formatCompactTokens(node.totalTokens)}` : '';
    const subText = `${node.done} of ${node.total} done${tokSuffix}${wtSuffix}`;
    return `<section class="sonar-inspector" aria-label="Pod inspector"${inspectorSizeStyle()}>
      ${renderInspectorHandleHtml()}
      <div class="sonar-insp-head">
        <div class="sonar-insp-head-main">
          <div class="sonar-insp-title">${esc(node.title || 'Pod')}</div>
          <div class="sonar-insp-sub">${esc(subText)}</div>
        </div>
        ${showExpand ? `<button type="button" class="ghost-btn sm sonar-insp-expand" data-sonar-expand-archive>${esc(expandLabel)}</button>` : ''}
        <button type="button" class="icon-btn sonar-insp-close" data-close-inspector aria-label="Close pod inspector" title="Close">×</button>
      </div>
      <div class="sonar-insp-body">${body}</div>
    </section>`;
  }

  function renderSonarGraph(precomputedLayout) {
    const layoutInfo = precomputedLayout || buildSonarLayout().layout;
    const layout = layoutInfo;
    const plan = state.sessionPlan;
    const rawRuns = filteredGraphRuns();
    if (rawRuns.length === 0 && !plan?.supervisorName && !(Array.isArray(plan?.threads) && plan.threads.length > 0)) {
      return `<div class="feed-empty"><div class="feed-empty-title">No DSH runs in scope yet</div><div>Dispatch a worker or swarm to visualize sonar pods.</div></div>`;
    }
    const hasPlanThreads = Array.isArray(plan?.threads) && plan.threads.length > 0;
    if ((!layout || !Array.isArray(layout.nodes) || layout.nodes.length === 0) && !hasPlanThreads) {
      return `<div class="feed-empty"><div class="feed-empty-title">No runs match the current graph filters</div><div>Switch to All history or turn off Hide failed.</div></div>`;
    }
    state.sonarZoom = DshSonarLogic.clampSonarZoom(state.sonarZoom);
    state.sonarPanX = clampSonarPan(state.sonarPanX);
    state.sonarPanY = clampSonarPan(state.sonarPanY);
    const zoom = state.sonarZoom;
    const lod = DshSonarLogic.getSonarLod(zoom);
    state.sonarLod = lod;
    sonarLastLayout = layout;
    const base = DshSonarLogic.computeFitViewBox(layout, 28);
    sonarLastBaseVb = base;
    const vbStr = sonarViewBoxString(base, zoom, state.sonarPanX, state.sonarPanY);
    const selectedId = state.sonarSelectedPodId;
    const isBossSelected = selectedId === DshSonarLogic.BOSS_NODE_ID;
    const selectedNode =
      !isBossSelected && selectedId && layout && Array.isArray(layout.nodes)
        ? layout.nodes.find((n) => n.id === selectedId) || null
        : null;
    const stageSvg = renderSonarStageSvg(layout, { lod, selectedId });
    const legend = `<div class="graph-legend sonar-legend">
      <span><span class="sonar-legend-glyph is-active" aria-hidden="true">◎</span>Active sonar</span>
      <span><span class="sonar-legend-glyph is-done" aria-hidden="true">—</span>Completed pod</span>
      <span><span class="sonar-legend-glyph is-waiting" aria-hidden="true">⇢</span>Waiting / Retry</span>
      <span>Ring = Recency &amp; Depth</span>
    </div>`;
    const inspector = isBossSelected
      ? renderSonarBossInspector(layout)
      : selectedNode
        ? renderSonarInspector(selectedNode)
        : '';
    const showWaveHint =
      state.graphScope === 'latest' &&
      Array.isArray(layout?.nodes) &&
      layout.nodes.length === 1 &&
      Array.isArray(state.runs) &&
      state.runs.length > rawRuns.length;
    const waveHint = showWaveHint
      ? `<button type="button" class="sonar-wave-hint" data-sonar-switch-all title="Switch to All history">1 in latest wave · View all (${state.runs.length})</button>`
      : '';
    return `
      <div class="sonar-stage graph-canvas-stage${inspector ? ' has-inspector' : ''}" data-graph-kind="sonar" data-sonar-lod="${esc(lod)}" data-base-vb="${esc(`${base.x} ${base.y} ${base.width} ${base.height}`)}">
        <svg class="sonar-svg graph-canvas-svg" viewBox="${esc(vbStr)}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Sonar whale pod radar">${stageSvg}</svg>
        ${renderSonarZoomBarHtml(zoom)}
        ${waveHint}
        <div class="sonar-inspector-slot">${inspector}</div>
      </div>
      ${legend}
    `;
  }

  function renderClusterGraph() { return renderSonarGraph(); }

  function safeSvgClipId(prefix, rawKey) {
    const s = String(rawKey || 'node');
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${prefix}${s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 28)}-${(h >>> 0).toString(36)}`;
  }

  function renderLineageGraph() {
    const runs = filteredGraphRuns();
    const plan = state.sessionPlan;
    if (runs.length === 0 && !plan?.supervisorName && !(Array.isArray(plan?.threads) && plan.threads.length > 0)) {
      lineageLastLayout = null;
      return `<div class="feed-empty"><div class="feed-empty-title">No DSH runs in scope yet</div><div>Dispatch a worker or swarm to visualize execution lineage.</div></div>`;
    }
    const fallbackTitle = String(plan?.title || state.conversationTitle || 'Swarm').trim() || 'Swarm';
    const pods = DshSonarLogic.buildClustersOrThreads(runs, plan, fallbackTitle).filter(
      (c) => (Array.isArray(c.runs) && c.runs.length > 0) || (c.kind === 'plan' && c.total > 0),
    );
    const layout = DshSonarLogic.computeLineageSwimlaneLayout(pods, {
      runs,
      plan,
      teamTasks: state.teamTasks,
    });
    lineageLastLayout = { boss: layout.boss, totalRuns: runs.length };
    const base = { x: 0, y: 0, width: layout.width, height: layout.height };
    setGraphViewportFields('lineage', state.lineageZoom, state.lineagePanX, state.lineagePanY, base);
    const vbStr = graphViewBoxString('lineage', base, state.lineageZoom, state.lineagePanX, state.lineagePanY);
    const reducedMotion = prefersReducedMotion();

    const boss = layout.boss;
    const bossSelected = state.sonarSelectedPodId === DshSonarLogic.BOSS_NODE_ID;
    const bossWhale = renderPixelWhaleSvg('boss', 'boss', 'running', { innerOnly: true });
    const bossPillY = boss.r - 1;
    const bossPillH = 18;
    const clipDefs = [];

    const curvesHtml = layout.lanes
      .map((lane, lIdx) => {
        const c = lane.bossCurve;
        if (!c) return '';
        const curveId = `ln-curve-${lIdx}`;
        let dotHtml = '';
        if (reducedMotion) {
          if (c.tone === 'active' || c.tone === 'waiting') {
            dotHtml = `<circle class="ln-pulse-dot is-${esc(c.tone)}" cx="${c.dotX}" cy="${c.dotY}" r="3.2"/>`;
          }
        } else {
          const r =
            c.tone === 'active' ? 3.2 : c.tone === 'waiting' ? 3.0 : c.tone === 'failed' ? 2.5 : 2.3;
          const dur =
            c.tone === 'active' ? '2.4s' : c.tone === 'waiting' ? '3.0s' : c.tone === 'failed' ? '4.0s' : '4.8s';
          const begin = `${(lIdx * 0.45).toFixed(2)}s`;
          dotHtml = `<circle class="ln-flow-dot is-${esc(c.tone)}" cx="0" cy="0" r="${r}"><animateMotion dur="${dur}" begin="${begin}" repeatCount="indefinite"><mpath href="#${curveId}"/></animateMotion></circle>`;
        }
        return `<path id="${curveId}" class="ln-curve is-${esc(c.tone)}" d="${c.d}"/>${dotHtml}`;
      })
      .join('');

    const lanesHtml = layout.lanes
      .map((lane, lIdx) => {
        const laneClipId = safeSvgClipId('ln-clip-', `lane-${lIdx}-${lane.id}`);
        const badgeReserve = lane.rightBadgeText
          ? Math.min(180, Math.ceil(DshSonarLogic.svgMonoWidth(lane.rightBadgeText) * 6.4) + 18)
          : 0;
        const titleMaxPx = Math.max(80, lane.w - 32 - badgeReserve);
        const titleText = DshSonarLogic.truncateSvgByWidth(
          lane.title,
          DshSonarLogic.fitNodeTextUnits(titleMaxPx, 'label'),
        );
        clipDefs.push(
          `<clipPath id="${laneClipId}"><rect x="${lane.x + 14}" y="${lane.y + 4}" width="${titleMaxPx}" height="22"/></clipPath>`,
        );

        const innerLinksHtml = lane.innerLinks
          .map((lnk) =>
            lnk.type === 'row'
              ? `<line class="ln-inner-link" x1="${lnk.x1}" y1="${lnk.y1}" x2="${lnk.x2}" y2="${lnk.y2}"/>`
              : `<path class="ln-inner-link" d="${lnk.d}"/>`,
          )
          .join('');

        const cardsHtml = lane.cards
          .map((card, cIdx) => {
            const cardClipId = safeSvgClipId('ln-clip-', `card-${lIdx}-${cIdx}-${card.id}`);
            const textAvailPx = card.w - 50 - 12;
            const nameText = DshSonarLogic.truncateSvgByWidth(
              card.label,
              DshSonarLogic.fitNodeTextUnits(textAvailPx, 'label'),
            );
            const statusText = DshSonarLogic.truncateSvgByWidth(
              card.statusText,
              Math.max(6, Math.floor(textAvailPx / 5.9)),
            );
            clipDefs.push(
              `<clipPath id="${cardClipId}"><rect x="48" y="4" width="${textAvailPx + 4}" height="${card.h - 8}"/></clipPath>`,
            );
            const wRole = DshWhaleLogic.resolveWhaleRole({
              name: card.name,
              role: card.role,
              kind: card.kind,
              lineageRole: card.lineageRole,
            });
            const pal = whalePalette(card.name, wRole.whaleKind, card.status);
            const accent = card.isPlaceholder ? 'var(--sw-fg-faint)' : pal.accent;
            const whaleInner = card.isPlaceholder
              ? ''
              : renderPixelWhaleSvg(card.name, wRole.whaleKind, card.status, { innerOnly: true });
            const compactModel = formatCompactModel(card.provider, card.model, card.reasoningEffort);
            const durText = card.durationMs ? formatDuration(card.durationMs) : '';
            const titleParts = [card.label, card.role, compactModel, formatStatusLabel(card.status), durText].filter(Boolean);
            const clickable = Boolean(card.taskId && !card.isPlaceholder);
            const attrs = clickable ? ` data-task-id="${esc(card.taskId)}" tabindex="0" role="button"` : '';
            const cls = `ln-card is-${esc(card.statusTone)}${card.isPlaceholder ? ' is-placeholder' : ''}${card.isSubagent ? ' is-subagent' : ''}`;
            const whaleHtml = card.isPlaceholder
              ? `<circle class="ln-placeholder-dot" cx="27" cy="${card.h / 2}" r="7"/>`
              : `<g class="ln-whale" transform="translate(10,12) scale(1.35)" shape-rendering="crispEdges">${whaleInner}</g>`;
            return `<g class="${cls}"${attrs} transform="translate(${card.x},${card.y})" style="--card-accent:${esc(accent)}">
              <title>${esc(titleParts.join(' · '))}</title>
              <rect class="ln-card-box" width="${card.w}" height="${card.h}" rx="10"/>
              ${whaleHtml}
              <g clip-path="url(#${cardClipId})">
                <text class="ln-card-name" x="50" y="21">${esc(nameText)}</text>
                <text class="ln-card-status is-${esc(card.statusTone)}" x="50" y="37">${esc(statusText)}</text>
              </g>
            </g>`;
          })
          .join('');

        return `<g class="ln-lane is-${esc(lane.status)}">
          <rect class="ln-lane-box" x="${lane.x}" y="${lane.y}" width="${lane.w}" height="${lane.h}" rx="14"/>
          <title>${esc(`${lane.title} · ${lane.done}/${lane.total}`)}</title>
          <text class="ln-lane-title" x="${lane.x + 16}" y="${lane.y + 19}" clip-path="url(#${laneClipId})">${esc(titleText)}</text>
          ${lane.rightBadgeText ? `<text class="ln-lane-badge is-${esc(lane.rightBadgeTone)}" x="${lane.x + lane.w - 16}" y="${lane.y + 19}" text-anchor="end">${esc(lane.rightBadgeText)}</text>` : ''}
          ${innerLinksHtml}
          ${cardsHtml}
        </g>`;
      })
      .join('');

    const bossSvg = `<g class="ln-boss${bossSelected ? ' is-selected' : ''}" data-boss-hub="1" transform="translate(${boss.x},${boss.y})" tabindex="0" role="button" aria-label="Boss session overview">
      <title>${esc(`Boss / Session · ${boss.done}/${boss.total} done — Click for session overview`)}</title>
      <circle class="ln-boss-halo-2" r="${boss.r + 12}"/>
      <circle class="ln-boss-halo" r="${boss.r + 7}"/>
      <circle class="ln-boss-disc" r="${boss.r}"/>
      <circle class="sonar-star" cx="-18" cy="-16" r="1.2" fill="#FEF08A"/>
      <circle class="sonar-star" cx="18" cy="-19" r="1.0" fill="#BAE6FD"/>
      <circle class="sonar-star" cx="21" cy="11" r="0.9" fill="rgba(255,255,255,0.45)"/>
      <circle class="sonar-star" cx="-15" cy="17" r="0.9" fill="rgba(255,255,255,0.45)"/>
      <g transform="translate(-23.1,-18.9) scale(2.1)" shape-rendering="crispEdges">${bossWhale}</g>
      <g class="ln-boss-caption">
        <rect class="ln-boss-pill-bg" x="${(-boss.pillW / 2).toFixed(1)}" y="${(bossPillY - bossPillH / 2).toFixed(1)}" width="${boss.pillW}" height="${bossPillH}" rx="${bossPillH / 2}"/>
        <text class="ln-boss-pill-text" x="0" y="${(bossPillY + 3.5).toFixed(1)}" text-anchor="middle">${esc(boss.pillLabel)}</text>
      </g>
    </g>`;

    const svg = `
      <svg class="lineage-svg graph-canvas-svg" viewBox="${esc(vbStr)}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Execution lineage graph">
        <defs>
          <filter id="ln-glow-active" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.4" result="blur"/>
            <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <filter id="ln-glow-boss" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="3.2" result="blur"/>
            <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          ${clipDefs.join('')}
        </defs>
        <g class="ln-curves">${curvesHtml}</g>
        <g class="ln-lanes">${lanesHtml}</g>
        ${bossSvg}
      </svg>
    `;
    const legend = `
      <div class="graph-legend lineage-legend">
        <span><span class="status-dot running" aria-hidden="true"></span>Running</span>
        <span><span class="status-dot waiting" aria-hidden="true"></span>Waiting / Help</span>
        <span><span class="ln-legend-dot is-done" aria-hidden="true"></span>Done</span>
        <span><span class="status-dot failed" aria-hidden="true"></span>Failed</span>
        <span><svg width="26" height="8" viewBox="0 0 26 8" aria-hidden="true"><path class="ln-curve is-active" d="M1 4h24" fill="none"/></svg>Active lane</span>
        <span><svg width="26" height="8" viewBox="0 0 26 8" aria-hidden="true"><path class="ln-curve is-done" d="M1 4h24" fill="none"/></svg>Completed lane</span>
        <span><svg width="26" height="8" viewBox="0 0 26 8" aria-hidden="true"><path class="ln-inner-link" d="M1 4h24" fill="none"/></svg>Thread flow</span>
      </div>
    `;
    const bossInspectorHtml = bossSelected ? renderSonarBossInspector(lineageLastLayout) : '';
    const dag = renderTeamTasksDag();
    return `<div class="lineage-stage graph-canvas-stage${bossInspectorHtml ? ' has-inspector' : ''}" data-graph-kind="lineage" data-base-vb="0 0 ${layout.width} ${layout.height}">${svg}${renderSonarZoomBarHtml(state.lineageZoom)}<div class="sonar-inspector-slot">${bossInspectorHtml}</div></div>${legend}${dag}`;
  }

  function renderBoardFlowGraph() {
    const targetBoardId = state.graphBoardId || state.selectedBoardId || state.boards[0]?.boardId || '';
    const activeSummary = state.boards.find((b) => b.boardId === targetBoardId) || state.boards[0] || null;
    const expectedKey = targetBoardId ? `${targetBoardId}\0` : '';
    const data =
      state.boardData &&
      (state.boardDataKey === expectedKey ||
        (!state.boardDataKey && (!state.boardData.boardId || state.boardData.boardId === targetBoardId)))
        ? state.boardData
        : null;
    if (!data) {
      return `<div class="feed-empty"><div class="feed-empty-title">Loading board flow…</div><div>Reading ${esc(targetBoardId || 'board')} messages and mentions.</div></div>`;
    }
    const rawMembers = data.members && data.members.length ? data.members : activeSummary?.members || [];
    const rawMsgs = Array.isArray(data.messages) ? data.messages : [];
    const enrichedMembers = rawMembers.map((m) => {
      const resolved = DshWhaleLogic.resolveBoardAuthorRole(
        m.name,
        m.kind,
        rawMembers,
        state.members,
        state.runs,
      );
      return {
        ...m,
        whaleKind: resolved.whaleKind,
        role: m.role || '',
      };
    });
    const enrichedMsgs = rawMsgs.map((msg) => {
      const resolved = DshWhaleLogic.resolveBoardAuthorRole(
        msg.author,
        msg.authorKind,
        rawMembers,
        state.members,
        state.runs,
      );
      return { ...msg, authorWhaleKind: resolved.whaleKind };
    });

    const layout = DshSonarLogic.computeBoardOrbitLayout({
      boardId: targetBoardId,
      members: enrichedMembers,
      messages: enrichedMsgs,
    });
    if (layout.outerMembers.length === 0 && !layout.centerHub.memberName && rawMsgs.length === 0) {
      return `<div class="feed-empty"><div class="feed-empty-title">No board members yet</div><div>Messages and @mentions on #${esc(targetBoardId || 'board')} will map the communication flow.</div></div>`;
    }
    const base = { x: 0, y: 0, width: layout.width, height: layout.height };
    setGraphViewportFields('board', state.boardGraphZoom, state.boardGraphPanX, state.boardGraphPanY, base);
    const vbStr = graphViewBoxString('board', base, state.boardGraphZoom, state.boardGraphPanX, state.boardGraphPanY);
    const reducedMotion = prefersReducedMotion();

    const clipDefs = [];
    const spokesHtml = layout.outerMembers
      .map(
        (m) =>
          `<line class="bo-spoke" x1="${layout.cx}" y1="${layout.cy}" x2="${m.cx}" y2="${m.cy}"/>`,
      )
      .join('');

    const arcsHtml = layout.edges
      .map((e, idx) => {
        const arcId = `bo-arc-${idx}`;
        let dotHtml;
        if (reducedMotion) {
          dotHtml = `<circle class="bo-arc-dot is-${esc(e.tone)}" cx="${e.dotX}" cy="${e.dotY}" r="3.4"/>`;
        } else {
          const dur = e.tone === 'help' ? '2.2s' : e.tone === 'done' ? '3.8s' : '3.2s';
          const begin = `${(idx * 0.42).toFixed(2)}s`;
          dotHtml = `<circle class="bo-arc-dot is-${esc(e.tone)}" cx="0" cy="0" r="3.4"><animateMotion dur="${dur}" begin="${begin}" repeatCount="indefinite"><mpath href="#${arcId}"/></animateMotion></circle>`;
        }
        return `<path id="${arcId}" class="bo-arc is-${esc(e.tone)} kind-${esc(e.kind)}" d="${e.pathD}" fill="none"/>${dotHtml}`;
      })
      .join('');

    const pillsHtml = layout.edges
      .filter((e) => e.showPill)
      .map((e, idx) => {
        const clipId = safeSvgClipId('bo-clip-', `pill-${idx}-${e.seq}-${e.key}`);
        const px = e.pillX - e.pillW / 2;
        const py = e.pillY - e.pillH / 2;
        clipDefs.push(
          `<clipPath id="${clipId}"><rect x="${(px + 6).toFixed(1)}" y="${py.toFixed(1)}" width="${Math.max(16, e.pillW - 12)}" height="${e.pillH}" rx="${(e.pillH / 2).toFixed(1)}"/></clipPath>`,
        );
        const titleText = [
          `#${e.seq}`,
          e.author ? `@${e.author}` : '',
          e.count > 1 ? `(${e.count} msgs)` : '',
          e.bodyPreview,
        ]
          .filter(Boolean)
          .join(' · ');
        const canJump = e.seq > 0;
        const attrs = canJump
          ? ` data-board-jump-seq="${esc(e.seq)}" tabindex="0" role="button"`
          : '';
        return `<g class="bo-msg-pill is-${esc(e.tone)}"${attrs}>
          <title>${esc(titleText)}</title>
          <rect class="bo-msg-pill-bg" x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${e.pillW}" height="${e.pillH}" rx="${(e.pillH / 2).toFixed(1)}"/>
          <text class="bo-msg-pill-text" x="${e.pillX.toFixed(1)}" y="${(e.pillY + 3.6).toFixed(1)}" text-anchor="middle" clip-path="url(#${clipId})">${esc(e.tag)}</text>
        </g>`;
      })
      .join('');

    const hub = layout.centerHub;
    const hubClipId = safeSvgClipId('bo-clip-', `hub-${hub.boardId}`);
    const hubPillH = 20;
    clipDefs.push(
      `<clipPath id="${hubClipId}"><rect x="${(hub.cx - hub.pillW / 2 + 6).toFixed(1)}" y="${hub.pillY.toFixed(1)}" width="${Math.max(20, hub.pillW - 12)}" height="${hubPillH}" rx="${hubPillH / 2}"/></clipPath>`,
    );
    const hubWhaleName = hub.memberName || 'dsh-supervisor';
    const hubWhaleKind = hub.memberName
      ? hub.whaleKind || 'supervisor-dispatch'
      : 'supervisor-dispatch';
    const hubWhale = renderPixelWhaleSvg(hubWhaleName, hubWhaleKind, hub.status || 'running', {
      innerOnly: true,
    });
    const hubSvg = `<g class="bo-hub" data-board-open="${esc(hub.boardId)}" tabindex="0" role="button" aria-label="Open board ${esc(hub.boardId)}">
      <title>${esc(`#${hub.boardId}${hub.memberName ? ` · Hub: @${hub.memberName}` : ''} — Click to open Board feed`)}</title>
      <circle class="bo-hub-pulse" cx="${hub.cx}" cy="${hub.cy}" r="${hub.r + 9}"/>
      <circle class="bo-hub-ring" cx="${hub.cx}" cy="${hub.cy}" r="${hub.r}"/>
      <g class="bo-whale" transform="translate(${(hub.cx - 22).toFixed(1)},${(hub.cy - 18).toFixed(1)}) scale(2.0)" shape-rendering="crispEdges">${hubWhale}</g>
      <rect class="bo-hub-pill-bg" x="${(hub.cx - hub.pillW / 2).toFixed(1)}" y="${hub.pillY.toFixed(1)}" width="${hub.pillW}" height="${hubPillH}" rx="${hubPillH / 2}"/>
      <text class="bo-hub-pill-text" x="${hub.cx}" y="${(hub.pillY + 13.6).toFixed(1)}" text-anchor="middle" clip-path="url(#${hubClipId})">${esc(hub.pillLabel)}</text>
    </g>`;

    const membersHtml = layout.outerMembers
      .map((m, idx) => {
        const clipId = safeSvgClipId('bo-clip-', `mem-${idx}-${m.name}`);
        const pillH = 19;
        const pillX = m.cx - m.pillW / 2;
        clipDefs.push(
          `<clipPath id="${clipId}"><rect x="${(pillX + 5).toFixed(1)}" y="${m.pillY.toFixed(1)}" width="${Math.max(16, m.pillW - 10)}" height="${pillH}" rx="${pillH / 2}"/></clipPath>`,
        );
        if (m.isOverflow) {
          return `<g class="bo-member is-overflow" transform="translate(0,0)">
            <title>${esc((m.overflowNames || []).map((x) => `@${x}`).join(', '))}</title>
            <circle class="bo-member-disc" cx="${m.cx}" cy="${m.cy}" r="${m.r}"/>
            <text class="bo-overflow-count" x="${m.cx}" y="${m.cy + 4}" text-anchor="middle">+${esc(m.overflowCount)}</text>
            <rect class="bo-member-pill-bg" x="${pillX.toFixed(1)}" y="${m.pillY.toFixed(1)}" width="${m.pillW}" height="${pillH}" rx="${pillH / 2}"/>
            <text class="bo-member-pill-text" x="${m.cx}" y="${(m.pillY + 13).toFixed(1)}" text-anchor="middle" clip-path="url(#${clipId})">${esc(m.pillLabel)}</text>
          </g>`;
        }
        const resolved = DshWhaleLogic.resolveBoardAuthorRole(
          m.name,
          m.whaleKind || m.kind,
          rawMembers,
          state.members,
          state.runs,
        );
        const pal = whalePalette(m.name, resolved.whaleKind, m.mappedStatus);
        const scale = (m.r / 32) * 1.45;
        const tx = m.cx - 11 * scale;
        const ty = m.cy - 9 * scale;
        const whale = renderPixelWhaleSvg(m.name, resolved.whaleKind, m.mappedStatus, {
          innerOnly: true,
        });
        const isActive = false;
        const statusText = m.status ? String(m.status).replace(/_/g, ' ') : '';
        return `<g class="bo-member${isActive ? ' is-active' : ''}" data-board-author="${esc(m.name)}" tabindex="0" role="button" style="--member-accent:${esc(pal.accent)}">
          <title>${esc(statusText ? `@${m.name} · ${statusText}` : `@${m.name}`)}</title>
          <circle class="bo-member-disc" cx="${m.cx}" cy="${m.cy}" r="${m.r}"/>
          <g class="bo-whale" transform="translate(${tx.toFixed(1)},${ty.toFixed(1)}) scale(${scale.toFixed(2)})" shape-rendering="crispEdges">${whale}</g>
          <rect class="bo-member-pill-bg" x="${pillX.toFixed(1)}" y="${m.pillY.toFixed(1)}" width="${m.pillW}" height="${pillH}" rx="${pillH / 2}"/>
          <text class="bo-member-pill-text" x="${m.cx}" y="${(m.pillY + 13).toFixed(1)}" text-anchor="middle" clip-path="url(#${clipId})">${esc(m.pillLabel)}</text>
        </g>`;
      })
      .join('');

    const svg = `
      <svg class="board-orbit-svg graph-canvas-svg" viewBox="${esc(vbStr)}" role="img" aria-label="Board communication flow">
        <defs>
          <filter id="bo-dot-glow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="2.5" result="blur"/>
            <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          ${clipDefs.join('')}
        </defs>
        <circle class="bo-orbit-ring" cx="${layout.cx}" cy="${layout.cy}" r="${layout.orbitR}"/>
        <g class="bo-spokes">${spokesHtml}</g>
        <g class="bo-arcs">${arcsHtml}</g>
        ${hubSvg}
        <g class="bo-members">${membersHtml}</g>
        <g class="bo-pills">${pillsHtml}</g>
      </svg>
    `;
    return `
      <div class="board-orbit-stage graph-canvas-stage" data-graph-kind="board" data-base-vb="0 0 ${layout.width} ${layout.height}">${svg}${renderSonarZoomBarHtml(state.boardGraphZoom)}</div>
      <div class="graph-legend board-orbit-legend">
        <span>Click member to filter · Click pill to jump</span>
        <span><svg width="26" height="8" viewBox="0 0 26 8" aria-hidden="true"><path class="bo-arc is-info" d="M1 4h24" fill="none"/><circle class="bo-legend-dot is-info" cx="19" cy="4" r="2.2"/></svg>Mention</span>
        <span><svg width="26" height="8" viewBox="0 0 26 8" aria-hidden="true"><path class="bo-arc is-help" d="M1 4h24" fill="none"/><circle class="bo-legend-dot is-help" cx="19" cy="4" r="2.2"/></svg>[need-help]</span>
        <span><svg width="26" height="8" viewBox="0 0 26 8" aria-hidden="true"><path class="bo-arc is-done" d="M1 4h24" fill="none"/><circle class="bo-legend-dot is-done" cx="19" cy="4" r="2.2"/></svg>Done / Verified</span>
      </div>
    `;
  }

  function renderGraphTab() {
    const controls = $('graph-controls');
    const panel = $('graph-panel');
    if (!controls || !panel) return;
    graphRenderedWidth = Math.round(panel.clientWidth || 0);
    const hasBoard = state.boards.length > 0;
    const view = state.graphView === 'board' ? 'board' : state.graphView === 'lineage' ? 'lineage' : 'sonar';
    const isBoard = view === 'board';
    state.graphView = view;
    const sonarLayout = buildSonarLayout().layout;
    const totalRuns = sonarLayout ? sonarLayout.totalRuns : 0;
    const podCount = sonarLayout ? sonarLayout.podCount : 0;
    const activeCount = sonarLayout ? sonarLayout.activeCount : 0;
    const summaryText = `${totalRuns} run${totalRuns === 1 ? '' : 's'} · ${podCount} pod${podCount === 1 ? '' : 's'}${
      activeCount > 0 ? ` · ${activeCount} active` : ''
    }`;
    const selectedBoardId =
      state.graphBoardId || state.selectedBoardId || (state.boards[0] ? state.boards[0].boardId : '');
    const boardSelectHtml =
      isBoard && state.boards.length > 1
        ? `<select class="select-inline graph-board-select" data-graph-board-select aria-label="Select shared board">${state.boards
            .map(
              (b) =>
                `<option value="${esc(b.boardId)}"${b.boardId === selectedBoardId ? ' selected' : ''}>#${esc(b.boardId)} (${b.messageCount || 0})</option>`,
            )
            .join('')}</select>`
        : '';
    controls.innerHTML = `
      <div class="graph-summary">${esc(summaryText)}</div>
      <div class="graph-controls-right">
        <div class="seg-group" role="tablist" aria-label="Graph view">
          <button type="button" class="seg-btn${view === 'sonar' ? ' active' : ''}" data-gview="sonar" role="tab" aria-selected="${view === 'sonar' ? 'true' : 'false'}">Sonar</button>
          <button type="button" class="seg-btn${view === 'lineage' ? ' active' : ''}" data-gview="lineage" role="tab" aria-selected="${view === 'lineage' ? 'true' : 'false'}">Lineage</button>
          <button type="button" class="seg-btn${view === 'board' ? ' active' : ''}" data-gview="board" role="tab" aria-selected="${view === 'board' ? 'true' : 'false'}"${hasBoard ? '' : ' disabled title="No shared boards in scope"'}>Board</button>
        </div>
        ${boardSelectHtml}
        ${
          !isBoard
            ? `<div class="seg-group seg-group-sm" role="group" aria-label="Graph history scope">
          <button type="button" class="seg-btn${state.graphScope === 'latest' ? ' active' : ''}" data-gscope="latest" aria-pressed="${state.graphScope === 'latest' ? 'true' : 'false'}">Latest</button>
          <button type="button" class="seg-btn${state.graphScope === 'all' ? ' active' : ''}" data-gscope="all" aria-pressed="${state.graphScope === 'all' ? 'true' : 'false'}">All</button>
        </div>
        <button type="button" class="graph-filter-toggle${state.graphHideFailed ? ' active' : ''}" data-ghide-failed aria-pressed="${state.graphHideFailed ? 'true' : 'false'}">Hide failed</button>`
            : ''
        }
      </div>
    `;
    if (view === 'sonar') {
      lineageLastLayout = null;
      panel.innerHTML = renderSonarGraph(sonarLayout);
      return;
    }
    if (view === 'lineage') {
      sonarLastLayout = null;
      sonarLastBaseVb = null;
      panel.innerHTML = renderLineageGraph();
      return;
    }
    if (!hasBoard) {
      sonarLastLayout = null;
      sonarLastBaseVb = null;
      lineageLastLayout = null;
      panel.innerHTML = `<div class="feed-empty"><div class="feed-empty-title">No shared boards</div><div>Pass <code>boardId</code> when dispatching to enable Board Flow.</div></div>`;
      return;
    }
    sonarLastLayout = null;
    sonarLastBaseVb = null;
    lineageLastLayout = null;
    panel.innerHTML = renderBoardFlowGraph();
  }

  function renderRunRowHtml(item) {
    const active = isActiveStatus(item.status);
    const titleCls = active ? 'run-title animate-shimmer-text' : 'run-title';
    const tok = Number(item.usage?.totalTokens ?? 0) || 0;
    const checked = state.selectedTaskIds.has(item.taskId);
    const rowCls = [
      'run-row',
      state.selectMode && checked ? 'selected' : '',
      state.selectMode && active ? 'is-disabled' : '',
    ].filter(Boolean).join(' ');
    const checkHtml = state.selectMode
      ? `<input type="checkbox" class="run-check" data-check-task="${esc(item.taskId)}" ${checked ? 'checked' : ''} ${active ? 'disabled title="Active runs cannot be deleted"' : ''} aria-label="Select run">`
      : `<span class="${statusDotClass(item.status)}" aria-hidden="true"></span>`;
    const displayTitle = cleanRunTitle(item);
    const rawTitle = String(item.title || '');
    const memberName = String(item.memberName || '').trim();
    const role = String(item.role || '').trim();
    const roleRedundant = Boolean(
      role &&
        memberName &&
        (role.toLowerCase() === memberName.toLowerCase() ||
          memberName.toLowerCase().includes(role.toLowerCase()) ||
          role.toLowerCase().includes(memberName.toLowerCase())),
    );
    const showWorkspace = !(state.scope === 'session' && state.workspaces.length <= 1);
    const hideTok = tok <= 0 && (item.status === 'FAILED' || item.status === 'CANCELLED');
    const tokHtml = hideTok ? '' : `<span class="run-tok mono">${esc(formatCompactTokens(tok))}</span>`;

    return `
      <div class="${rowCls}" role="listitem" tabindex="0" data-task-id="${esc(item.taskId)}">
        ${checkHtml}
        <div class="run-body">
          <div class="run-top">
            <span class="${titleCls}" title="${esc(rawTitle)}">${esc(displayTitle)}</span>
            <span class="run-time">${esc(formatDuration(item.durationMs))}</span>
          </div>
          <div class="run-meta">
            <span class="${statusTagClass(item.status)}">${esc(formatStatusLabel(item.status))}</span>
            ${permissionBadgeHtml(item.permissionMode)}
            ${lineageTagHtml(item)}
            ${worktreeTagHtml(item)}
            ${memberName ? `<span class="run-mention" title="${esc(role || memberName)}">@${esc(memberName)}</span>` : ''}
            ${role && !roleRedundant ? `<span class="run-role" title="${esc(role)}">${esc(role)}</span>` : ''}
            ${item.teamEnabled ? `<span class="${roleTagClass('team')}">${formatRoleKindLabel('team')}</span>` : ''}
            ${showWorkspace && (item.worktree?.repoRoot || item.cwd) ? `<span class="run-ws">${esc(workspaceShort(item.worktree?.repoRoot || item.cwd))}</span>` : ''}
            ${modelTagHtml(item.provider || '', item.model, item.reasoningEffort)}
            ${tokHtml}
          </div>
        </div>
      </div>
    `;
  }

  function renderGroupedRunsHtml(list) {
    const projectNames = new Map();
    const projectOrder = [];
    for (const p of state.projects) {
      if (!p || !p.projectId) continue;
      if (!projectNames.has(p.projectId)) {
        projectNames.set(p.projectId, p.projectName || p.projectId);
        projectOrder.push(p.projectId);
      }
    }
    const sessionNames = new Map();
    const sessionOrder = [];
    for (const s of state.sessions) {
      if (!s || !s.conversationId) continue;
      if (!sessionNames.has(s.conversationId)) {
        sessionNames.set(s.conversationId, s.title || s.conversationId);
        sessionOrder.push(s.conversationId);
      }
    }

    const groups = new Map();
    for (const item of list) {
      const pid = item.agyProjectId || 'unassigned';
      if (!projectNames.has(pid)) {
        projectNames.set(pid, item.agyProjectName || 'Unassigned');
        projectOrder.push(pid);
      }
      const sid = item.agyConversationId || 'unassigned';
      if (!sessionNames.has(sid)) {
        sessionNames.set(sid, item.agyConversationTitle || 'Unassigned session');
        sessionOrder.push(sid);
      }
      let pg = groups.get(pid);
      if (!pg) {
        pg = { id: pid, name: projectNames.get(pid), sessions: new Map(), runs: [] };
        groups.set(pid, pg);
      }
      pg.runs.push(item);
      let sg = pg.sessions.get(sid);
      if (!sg) {
        sg = { id: sid, name: sessionNames.get(sid), runs: [] };
        pg.sessions.set(sid, sg);
      }
      sg.runs.push(item);
    }

    const projectIdx = (id) => {
      const i = projectOrder.indexOf(id);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    const sessionIdx = (id) => {
      const i = sessionOrder.indexOf(id);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    const orderedProjects = [...groups.values()].sort((a, b) => projectIdx(a.id) - projectIdx(b.id));

    return orderedProjects
      .map((pg) => {
        const pCollapsed = state.collapsedProjects.has(pg.id);
        const activeCount = pg.runs.filter((r) => isActiveStatus(r.status)).length;
        const sessions = [...pg.sessions.values()].sort((a, b) => sessionIdx(a.id) - sessionIdx(b.id));
        const sessionHtml = sessions
          .map((sg) => {
            const sCollapsed = state.collapsedSessions.has(sg.id);
            const sActive = sg.runs.filter((r) => isActiveStatus(r.status)).length;
            return `
              <div class="session-group" data-session-id="${esc(sg.id)}">
                <button type="button" class="session-head" data-toggle-session="${esc(sg.id)}" aria-expanded="${sCollapsed ? 'false' : 'true'}">
                  <svg class="icon chevron ${sCollapsed ? '' : 'open'}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
                  <span class="group-name">${esc(sg.name)}</span>
                  <span class="group-count">${sg.runs.length}${sActive ? ` · ${sActive} active` : ''}</span>
                </button>
                <div class="group-children${sCollapsed ? ' hidden' : ''}">
                  ${sg.runs.map(renderRunRowHtml).join('')}
                </div>
              </div>
            `;
          })
          .join('');
        return `
          <div class="project-group" data-project-id="${esc(pg.id)}">
            <button type="button" class="project-head" data-toggle-project="${esc(pg.id)}" aria-expanded="${pCollapsed ? 'false' : 'true'}">
              <svg class="icon chevron ${pCollapsed ? '' : 'open'}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
              <span class="group-name">${esc(pg.name)}</span>
              <span class="group-count">${pg.runs.length}${activeCount ? ` · ${activeCount} active` : ''}</span>
            </button>
            <div class="group-children${pCollapsed ? ' hidden' : ''}">
              ${sessionHtml}
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderRunsList() {
    const list = filteredRuns();
    const el = $('runs-list');
    if (!el) return;
    if (list.length === 0) {
      if (state.runs.length === 0 && !state.workspace && !state.search && state.statusFilter === 'ALL') {
        const titleTxt = state.scope === 'session' ? 'No DSH Collab runs in this session' : 'No collaborative DSH runs yet';
        const subTxt =
          state.scope === 'session' && state.totalGlobalRuns > 0
            ? `${state.totalGlobalRuns} run${state.totalGlobalRuns === 1 ? '' : 's'} in other conversations. You can configure enabled models for this session in the Models tab.`
            : 'Delegate a task via /dsh-collab or dsh_dispatch, or configure enabled models in the Models tab.';
        el.innerHTML = `
          <div class="feed-empty" data-testid="dsh-runs-empty">
            <div class="feed-empty-title">${esc(titleTxt)}</div>
            <div>${esc(subTxt)}</div>
            <button type="button" class="ghost-btn sm" id="empty-open-models-btn">Configure Models</button>
          </div>
        `;
        $('empty-open-models-btn')?.addEventListener('click', () => {
          state.activeTab = 'models';
          state.tabChosen = true;
          renderHeaderAndTabs();
          void loadModels();
        });
        renderSelectBar();
        return;
      }
      el.innerHTML = `
        <div class="feed-empty">
          <div class="feed-empty-title">No matching runs</div>
          <div>Try a different filter or search query.</div>
          <button type="button" class="ghost-btn" id="clear-filters-btn">Clear filters</button>
        </div>
      `;
      $('clear-filters-btn')?.addEventListener('click', () => {
        state.statusFilter = 'ALL';
        state.search = '';
        state.workspace = '';
        state.runsEtag = '';
        $('f-search').value = '';
        renderWorkspaces();
        renderRunsList();
        void poll(true);
      });
      renderSelectBar();
      return;
    }

    if (state.scope === 'global' && state.projects.length > 0) {
      el.innerHTML = renderGroupedRunsHtml(list);
    } else {
      el.innerHTML = list.map(renderRunRowHtml).join('');
    }
    renderSelectBar();
  }

  function normalizeMemberName(name) {
    return String(name || '').trim().replace(/^@+/, '');
  }

  function memberStatusToRunStatus(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'running' || s === 'active') return 'RUNNING';
    if (s === 'completed' || s === 'done') return 'COMPLETED';
    if (s === 'failed' || s === 'cancelled') return 'FAILED';
    if (s === 'idle') return 'IDLE';
    if (s === 'waiting' || s === 'needs_assistance' || s === 'interrupted') return 'WAITING';
    return s ? s.toUpperCase() : '';
  }

  function isActiveMemberEntry(m) {
    const s = String(m?.runStatus || '').toUpperCase();
    return ['RUNNING', 'WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'WAITING', 'IN_PROGRESS'].includes(s);
  }

  function aggregateMembers() {
    const map = new Map();
    const ensureEntry = (rawName) => {
      const name = normalizeMemberName(rawName);
      if (!name) return null;
      const key = name.toLowerCase();
      let entry = map.get(key);
      if (!entry) {
        entry = {
          name,
          kind: '',
          role: '',
          lineageRole: '',
          candidatesByTask: new Map(),
          taskTokens: new Map(),
          anonymousCount: 0,
          latestInfoTs: -1,
          provider: '',
          model: '',
          effort: '',
          activity: '',
          summary: '',
          error: '',
          title: '',
          cwd: '',
          updatedAtMs: 0,
        };
        map.set(key, entry);
      }
      return entry;
    };
    const applyRecord = (entry, record, opts = {}) => {
      if (!entry || !record) return;
      const taskId = String(record.taskId || '').trim();
      const parentRun = taskId ? state.runs.find((x) => x.taskId === taskId) || null : null;
      const entryNameLow = entry.name.toLowerCase();
      const parentLeadLow = parentRun ? normalizeMemberName(parentRun.memberName || '').toLowerCase() : '';
      const sameLead = Boolean(
        parentRun &&
          (parentLeadLow === entryNameLow || (!parentLeadLow && String(record.kind || '').toLowerCase() !== 'subagent')),
      );
      const runRef = opts.run ? record : sameLead ? parentRun : null;
      const token =
        Number(
          opts.run
            ? record.usage?.totalTokens ?? 0
            : record.totalTokens ?? (runRef ? runRef.usage?.totalTokens ?? 0 : 0),
        ) || 0;
      const mappedMemberStatus = memberStatusToRunStatus(record.status || record.runStatus);
      const statusRaw = runRef ? runRef.status : mappedMemberStatus || 'IDLE';
      const ts = runTimestampMs(runRef || record);
      const key = taskId || `anon:${entry.anonymousCount}`;
      if (!taskId) entry.anonymousCount += 1;
      let candidate = runRef;
      if (!candidate) {
        candidate = {
          taskId: taskId || `${entry.name}:${key}`,
          title: record.runTitle || record.title || '',
          memberName: entry.name,
          role: record.role || '',
          kind: record.kind || '',
          status: statusRaw,
          provider: record.provider || '',
          model: record.model || '',
          reasoningEffort: record.reasoningEffort || '',
          usage: { totalTokens: token },
          activity: record.activity || '',
          summary: record.summary || '',
          error: record.error || '',
          updatedAt: record.updatedAt || '',
          durationMs: record.durationMs || 0,
          cwd: record.cwd || '',
          _synthetic: true,
        };
      }
      const prevToken = entry.taskTokens.has(key) ? entry.taskTokens.get(key) : 0;
      entry.taskTokens.set(key, Math.max(prevToken, token));
      const prevCand = entry.candidatesByTask.get(key);
      if (!prevCand) {
        entry.candidatesByTask.set(key, candidate);
      } else {
        const prevWasSynthetic = Boolean(prevCand._synthetic);
        const next = runRef
          ? prevWasSynthetic
            ? candidate
            : pickBetterRun(prevCand, candidate)
          : pickBetterRun(prevCand, candidate);
        entry.candidatesByTask.set(key, next);
      }
      if (ts >= entry.updatedAtMs) entry.updatedAtMs = ts;
      if (ts >= entry.latestInfoTs) {
        entry.latestInfoTs = ts;
        const infoRole = record.role || (runRef ? runRef.role : '');
        const infoKind = record.kind || (runRef ? runRef.kind : '');
        const infoLineage = record.lineageRole || (runRef ? runRef.lineageRole : '');
        if (infoRole) entry.role = infoRole;
        if (infoKind) entry.kind = infoKind;
        if (infoLineage) entry.lineageRole = infoLineage;
        const infoProv = record.provider || (runRef ? runRef.provider : '');
        const infoModel = record.model || (runRef ? runRef.model : '');
        const infoEffort = record.reasoningEffort || (runRef ? runRef.reasoningEffort : '');
        if (infoModel || infoProv) {
          if (infoModel) entry.model = infoModel;
          if (infoProv) entry.provider = infoProv;
          if (infoEffort) entry.effort = infoEffort;
        }
        const infoTitle = record.runTitle || record.title || (runRef ? runRef.title : '');
        if (infoTitle) entry.title = infoTitle;
        const infoCwd = record.cwd || (runRef ? runRef.cwd : '');
        if (infoCwd) entry.cwd = infoCwd;
        const infoActivity = record.activity || (runRef ? runRef.activity : '');
        const infoSummary = record.summary || (runRef ? runRef.summary : '');
        const infoError = record.error || (runRef ? runRef.error : '');
        if (infoActivity) entry.activity = infoActivity;
        if (infoSummary) entry.summary = infoSummary;
        if (infoError) entry.error = infoError;
      } else {
        if (!entry.role && record.role) entry.role = record.role;
        if (!entry.kind && record.kind) entry.kind = record.kind;
        const fallbackLineage = record.lineageRole || (runRef ? runRef.lineageRole : '');
        if (!entry.lineageRole && fallbackLineage) entry.lineageRole = fallbackLineage;
      }
    };

    for (const r of state.runs) {
      const leadMember = state.members.find((m) => m.taskId === r.taskId && m.kind !== 'subagent');
      const runName = normalizeMemberName(r.memberName) || normalizeMemberName(leadMember?.name) || 'dsh-lead';
      const entry = ensureEntry(runName);
      if (entry) applyRecord(entry, r, { run: true });
    }
    for (const m of state.members) {
      const entry = ensureEntry(m.name);
      if (entry) applyRecord(entry, m, { run: false });
    }

    const entries = [];
    for (const entry of map.values()) {
      let primary = null;
      for (const cand of entry.candidatesByTask.values()) {
        primary = pickBetterRun(primary, cand);
      }
      if (!primary) continue;
      let totalTokens = 0;
      for (const tok of entry.taskTokens.values()) totalTokens += tok;
      entries.push({
        name: entry.name,
        kind: entry.kind || 'executor',
        role: entry.role || '',
        lineageRole: entry.lineageRole || primary.lineageRole || '',
        runCount: entry.taskTokens.size,
        totalTokens,
        primaryRun: primary,
        taskId: primary.taskId || '',
        runStatus: String(primary.status || '').toUpperCase(),
        provider: entry.provider || primary.provider || '',
        model: entry.model || primary.model || '',
        effort: entry.effort || primary.reasoningEffort || '',
        activity: entry.activity || primary.activity || '',
        summary: entry.summary || primary.summary || '',
        error: entry.error || primary.error || '',
        title: entry.title || primary.title || '',
        updatedAtMs: entry.updatedAtMs || runTimestampMs(primary),
      });
    }
    const statusRank = (m) => {
      const s = String(m.runStatus || '').toUpperCase();
      if (s === 'RUNNING') return 0;
      if (['WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE', 'WAITING', 'IN_PROGRESS'].includes(s)) return 1;
      if (s === 'FAILED' || s === 'CANCELLED') return 2;
      if (s === 'COMPLETED') return 3;
      return 4;
    };
    entries.sort((a, b) => statusRank(a) - statusRank(b) || b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name));
    return entries;
  }

  function renderMembersList() {
    const el = $('members-list');
    if (!el) return;
    const all = aggregateMembers();
    if (all.length === 0) {
      el.innerHTML = `<div class="feed-empty"><div class="feed-empty-title">No DSH members yet</div><div>Dispatch a DSH member or team to see live status here.</div></div>`;
      return;
    }
    const activeEntries = all.filter((m) => isActiveMemberEntry(m));
    const retiredEntries = all.filter((m) => !isActiveMemberEntry(m));
    const retiredOpen =
      state.retiredMembersOpen === null ? activeEntries.length === 0 : Boolean(state.retiredMembersOpen);
    const renderRow = (m) => {
      const statusKey = String(m.runStatus || '').toUpperCase();
      const isRunning = statusKey === 'RUNNING';
      const showStatusPill = [
        'RUNNING',
        'WAITING',
        'WAITING_APPROVAL',
        'WAITING_QUESTION',
        'NEEDS_ASSISTANCE',
        'FAILED',
        'CANCELLED',
        'INTERRUPTED',
        'IN_PROGRESS',
      ].includes(statusKey);
      const wRole = DshWhaleLogic.resolveWhaleRole({
        name: m.name,
        role: m.role,
        kind: m.kind,
        lineageRole: m.lineageRole,
      });
      const roleLabel = DshWhaleLogic.appendDeptToRoleLabel(
        m.role || formatRoleKindLabel(m.kind),
        wRole.dept,
      );
      const compactModel = formatCompactModel(m.provider || '', m.model || '', m.effort || '');
      const tokText = m.totalTokens > 0 ? formatCompactTokens(m.totalTokens) : '';
      const rightMeta = [compactModel, tokText].filter(Boolean).join(' · ');
      const preview = cleanPreviewText(m.activity || m.error || m.summary || '');
      const statusForPill = statusKey || 'COMPLETED';
      const retired = !isActiveMemberEntry(m);
      const clickableTask =
        m.taskId && state.runs.some((r) => r.taskId === m.taskId) ? m.taskId : '';
      const rowTitle = wRole.deptLabel
        ? `${m.title || m.name} · ${wRole.deptLabel}`
        : `${m.title || m.name}`;
      return `
        <div class="mem-row${retired ? ' is-retired' : ''}" role="listitem"${clickableTask ? ` tabindex="0" data-task-id="${esc(clickableTask)}"` : ''} title="${esc(rowTitle)}">
          ${memberAvatarTileHtml(m.name, wRole.whaleKind, statusForPill, 38)}
          <div class="mem-body">
            <div class="mem-top">
              <div class="mem-top-left">
                <strong class="mem-name">@${esc(m.name)}</strong>
                ${roleLabel && roleLabel.toLowerCase() !== m.name.toLowerCase() ? `<span class="mem-role">${esc(roleLabel)}</span>` : ''}
                ${m.runCount > 1 ? `<span class="mem-runs">· ${m.runCount} runs</span>` : ''}
              </div>
              <div class="mem-top-right">${rightMeta ? esc(rightMeta) : ''}</div>
            </div>
            <div class="mem-sub">
              ${showStatusPill ? `<span class="${statusTagClass(statusForPill)}">${esc(formatStatusLabel(statusForPill))}</span>` : ''}
              ${preview ? `<span class="mem-preview${isRunning ? ' animate-shimmer-text' : ''}">${esc(preview)}</span>` : ''}
            </div>
          </div>
        </div>
      `;
    };
    const parts = [];
    if (activeEntries.length > 0) parts.push(activeEntries.map(renderRow).join(''));
    if (retiredEntries.length > 0) {
      parts.push(`
        <button type="button" class="mem-retired-toggle" data-toggle-retired aria-expanded="${retiredOpen ? 'true' : 'false'}">
          <span class="mem-retired-line"></span>
          <span class="mem-retired-label">RETIRED ${retiredEntries.length} ${retiredOpen ? '^' : 'v'}</span>
          <span class="mem-retired-line"></span>
        </button>
      `);
      if (retiredOpen) parts.push(retiredEntries.map(renderRow).join(''));
    }
    el.innerHTML = parts.join('');
  }

  function renderTasksList() {
    const el = $('tasks-list');
    if (!el) return;
    if (state.teamTasks.length === 0) {
      el.innerHTML = `<div class="feed-empty"><div class="feed-empty-title">No shared team tasks</div><div>Enable Agent Teams (<code>enableTeam: true</code>) when dispatching collaborative runs.</div></div>`;
      return;
    }
    el.innerHTML = state.teamTasks
      .map((t) => `
        <div class="run-row" role="listitem" tabindex="0" data-task-id="${esc(t.taskId)}">
          <span class="${statusDotClass(t.status)}" aria-hidden="true"></span>
          <div class="run-body">
            <div class="run-top">
              <span class="run-title">${esc(t.subject)}</span>
              <span class="run-time mono">${esc(t.id)}</span>
            </div>
            <div class="run-meta">
              <span class="${statusTagClass(t.status)}">${esc(formatStatusLabel(t.status))}</span>
              ${t.owner ? `<span>@${esc(t.owner)}</span>` : '<span>unowned</span>'}
              ${t.writeScopes?.length ? `<span class="mono">${esc(t.writeScopes.join(', '))}</span>` : ''}
            </div>
          </div>
        </div>
      `)
      .join('');
  }

  function highlightMentions(raw) {
    return esc(raw).replace(/(^|[\s,;(])(@(?:#?[A-Za-z0-9][A-Za-z0-9._-]{0,63}))/g, '$1<span class="board-mention">$2</span>');
  }

  function renderBoardMessageBody(raw) {
    return renderInlineMarkdown(raw, { boardTokens: true });
  }

  function formatBoardTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function splitLeadingMentions(raw) {
    const text = String(raw ?? '');
    const m = /^\s*((?:@[A-Za-z0-9][A-Za-z0-9._-]{0,63}[\s,;:—-]*)+)/.exec(text);
    if (!m) return { names: [], rest: text };
    const names = (m[0].match(/@[A-Za-z0-9][A-Za-z0-9._-]{0,63}/g) || []).map((s) => s.slice(1));
    return { names, rest: text.slice(m[0].length) };
  }

  let boardFollowGuardUntil = 0;

  function isNearBoardBottom() {
    const doc = document.documentElement;
    const scrollTop = window.scrollY || doc.scrollTop || document.body.scrollTop || 0;
    const viewH = window.innerHeight || doc.clientHeight || 0;
    const fullH = Math.max(doc.scrollHeight || 0, document.body.scrollHeight || 0);
    return scrollTop + viewH >= fullH - 48;
  }

  function scrollBoardToBottom(smooth = false) {
    boardFollowGuardUntil = Date.now() + 900;
    const doc = document.documentElement;
    const top = Math.max(doc.scrollHeight || 0, document.body.scrollHeight || 0);
    try {
      if (smooth) window.scrollTo({ top, behavior: 'smooth' });
      else window.scrollTo(0, top);
    } catch {
      window.scrollTo(0, top);
    }
  }

  function updateBoardFollowUi() {
    const followBtn = $('b-follow');
    if (followBtn) {
      followBtn.classList.toggle('active', state.boardFollow);
      followBtn.setAttribute('aria-pressed', state.boardFollow ? 'true' : 'false');
    }
    const latestBtn = $('btn-board-latest');
    if (latestBtn) {
      const hasMsgs = (state.boardData?.messages?.length || 0) > 0;
      const inDetail = state.scope !== 'global' || Boolean(state.selectedBoardId);
      const show = state.mode === 'list' && state.activeTab === 'board' && inDetail && !state.boardFollow && hasMsgs;
      latestBtn.classList.toggle('hidden', !show);
    }
  }

  function scrollToBoardSeq(seq) {
    const num = Number(seq);
    if (!Number.isFinite(num)) return false;
    const target = document.querySelector(`.board-msg-row[data-seq="${num}"]`);
    if (!target) return false;
    try {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      target.scrollIntoView();
    }
    target.classList.remove('is-target');
    void target.offsetWidth;
    target.classList.add('is-target');
    clearTimeout(target._flashTimer);
    target._flashTimer = setTimeout(() => target.classList.remove('is-target'), 1600);
    return true;
  }

  function activeGraphBoardId() {
    return (
      state.graphBoardId ||
      state.selectedBoardId ||
      state.boardData?.boardId ||
      state.boards[0]?.boardId ||
      ''
    );
  }

  function enterBoardFromGraph({ boardId, author = '', jumpSeq = 0 } = {}) {
    const res = DshBoardTreeLogic.enterBoardFromGraphState(state, { boardId, author });
    state.selectedBoardId = res.selectedBoardId;
    state.boardAuthor = res.boardAuthor;
    state.boardChannel = res.boardChannel;
    state.boardSearch = res.boardSearch;
    state.boardFromGraph = res.boardFromGraph;
    state.boardTabSaved = res.boardTabSaved;
    const expectedKey = state.selectedBoardId ? `${state.selectedBoardId}\0` : '';
    const needsFetch = res.needsReload || state.boardDataKey !== expectedKey || !state.boardData;
    if (res.needsReload || (state.boardDataKey && state.boardDataKey !== expectedKey)) {
      state.boardEtag = '';
      state.boardData = null;
      state.boardDataKey = '';
      state.boardLastSeq = 0;
    }
    if (state.activeTab === 'models') state.modelsProviderOrder = [];
    state.activeTab = 'board';
    state.tabChosen = true;
    renderHeaderAndTabs();
    renderBoardTab();
    if (Number.isFinite(jumpSeq) && jumpSeq > 0) jumpToBoardSeq(jumpSeq);
    if (needsFetch) void poll(true);
  }

  function restoreBoardTabFromGraph() {
    const res = DshBoardTreeLogic.restoreBoardTabState(state);
    if (!res.changed) return false;
    state.selectedBoardId = res.selectedBoardId;
    state.boardAuthor = res.boardAuthor;
    state.boardChannel = res.boardChannel;
    state.boardSearch = res.boardSearch;
    state.boardFromGraph = false;
    state.boardTabSaved = null;
    if (state.scope === 'session' && !state.selectedBoardId && state.boards.length > 0) {
      state.selectedBoardId = state.boards[0].boardId;
    }
    const expectedKey = state.selectedBoardId
      ? `${state.selectedBoardId}\0${state.boardChannel || ''}`
      : '';
    if (res.needsReload || (state.boardDataKey && state.boardDataKey !== expectedKey)) {
      state.boardEtag = '';
      state.boardData = null;
      state.boardDataKey = '';
      state.boardLastSeq = 0;
    }
    return true;
  }

  function jumpToBoardSeq(seq) {
    const num = Number(seq);
    if (!Number.isFinite(num)) return;
    if (scrollToBoardSeq(num)) return;
    state.boardSearch = '';
    state.boardAuthor = '';
    state.pendingBoardJump = num;
    if (state.boardChannel) {
      state.boardChannel = '';
      state.boardEtag = '';
      state.boardDataKey = '';
      state.boardLastSeq = 0;
      renderBoardTab();
      void poll(true);
    } else {
      renderBoardTab();
      if (scrollToBoardSeq(num)) state.pendingBoardJump = 0;
    }
    setTimeout(() => {
      if (state.pendingBoardJump === num) state.pendingBoardJump = 0;
    }, 1800);
  }

  function renderBoardTab() {
    const toolbarEl = $('board-toolbar');
    const controlsEl = $('board-controls');
    const feedEl = $('board-feed');
    if (!toolbarEl || !controlsEl || !feedEl) return;

    if (state.boards.length === 0) {
      toolbarEl.innerHTML = '';
      controlsEl.innerHTML = '';
      feedEl.innerHTML = `<div class="feed-empty"><div class="feed-empty-title">No shared boards</div><div>Pass <code>boardId</code> when dispatching to enable cross-engine messaging.</div></div>`;
      updateBoardFollowUi();
      return;
    }

    if (state.scope === 'global' && !state.selectedBoardId) {
      controlsEl.innerHTML = '';
      const focusDirSearch = document.activeElement?.id === 'b-dir-search';
      const dirSelStart = focusDirSearch ? document.activeElement.selectionStart : null;
      const dirSelEnd = focusDirSearch ? document.activeElement.selectionEnd : null;
      toolbarEl.innerHTML = `
        <label class="search board-search">
          <svg class="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3.25 3.25"/></svg>
          <input id="b-dir-search" type="search" value="${esc(state.boardDirSearch)}" placeholder="Search workspaces, sessions, or boards" aria-label="Search boards" autocomplete="off">
        </label>
      `;
      if (focusDirSearch) {
        const inp = $('b-dir-search');
        if (inp) {
          inp.focus();
          if (dirSelStart !== null && dirSelEnd !== null) {
            try { inp.setSelectionRange(dirSelStart, dirSelEnd); } catch {}
          }
        }
      }
      const tree = DshBoardTreeLogic.buildGlobalBoardTree(
        state.boards,
        state.runs,
        state.sessions,
        state.projects,
        { query: state.boardDirSearch },
      );
      if (tree.projects.length === 0) {
        feedEl.innerHTML = `<div class="feed-empty"><div class="feed-empty-title">No matching boards</div><div>Try a different search query.</div></div>`;
        updateBoardFollowUi();
        return;
      }
      feedEl.innerHTML = tree.projects
        .map((pg) => {
          const pCollapsed = state.collapsedProjects.has(pg.id);
          const sessionHtml = pg.sessions
            .map((sg) => {
              const sCollapsed = state.collapsedSessions.has(sg.id);
              const boardRows = sg.boards
                .map((b) => {
                  const meta = b._meta || DshBoardTreeLogic.resolveBoardMeta(b, state.runs, state.sessions, state.projects);
                  const wsShort = meta.cwd ? DshBoardTreeLogic.wsShort(meta.cwd) : '';
                  const showWs = Boolean(wsShort && wsShort.toLowerCase() !== pg.name.toLowerCase());
                  const mems = Array.isArray(b.members) ? b.members : [];
                  const preview = mems.slice(0, 3).map((m) => `@${m.name}`).join(' ');
                  const dotSt =
                    (b.activeHelpCount || 0) > 0
                      ? 'WAITING_QUESTION'
                      : meta.active
                        ? 'RUNNING'
                        : 'COMPLETED';
                  const timeStr = formatBoardTime(b.updatedAt);
                  return `
                    <div class="run-row board-dir-row" role="button" tabindex="0" data-open-board="${esc(b.boardId)}">
                      <span class="${statusDotClass(dotSt)}" aria-hidden="true"></span>
                      <div class="run-body">
                        <div class="run-top">
                          <span class="run-title">#${esc(b.boardId)}${showWs ? ` <span class="board-ws-pill">${esc(wsShort)}</span>` : ''}</span>
                          <span class="board-dir-right">${timeStr ? `<span class="run-time mono">${esc(timeStr)}</span>` : ''}<svg class="icon chevron" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg></span>
                        </div>
                        <div class="run-meta">
                          ${(b.activeHelpCount || 0) > 0 ? `<span class="run-badge tag-help">${b.activeHelpCount} help</span>` : ''}
                          <span>${mems.length} member${mems.length === 1 ? '' : 's'}</span>
                          ${preview ? `<span class="board-dir-members">${esc(preview)}${mems.length > 3 ? ` +${mems.length - 3}` : ''}</span>` : ''}
                          <span class="mono">${b.messageCount || 0} msg${(b.messageCount || 0) === 1 ? '' : 's'}</span>
                        </div>
                      </div>
                    </div>
                  `;
                })
                .join('');
              return `
                <div class="session-group" data-session-id="${esc(sg.id)}">
                  <button type="button" class="session-head" data-toggle-session="${esc(sg.id)}" aria-expanded="${sCollapsed ? 'false' : 'true'}">
                    <svg class="icon chevron ${sCollapsed ? '' : 'open'}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
                    <span class="group-name">${esc(sg.name)}</span>
                    <span class="group-count">${sg.boardCount} board${sg.boardCount === 1 ? '' : 's'} · ${sg.messageCount} msg${sg.messageCount === 1 ? '' : 's'}</span>
                  </button>
                  <div class="group-children${sCollapsed ? ' hidden' : ''}">${boardRows}</div>
                </div>
              `;
            })
            .join('');
          return `
            <div class="project-group" data-project-id="${esc(pg.id)}">
              <button type="button" class="project-head" data-toggle-project="${esc(pg.id)}" aria-expanded="${pCollapsed ? 'false' : 'true'}">
                <svg class="icon chevron ${pCollapsed ? '' : 'open'}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
                <span class="group-name">${esc(pg.name)}</span>
                <span class="group-count">${pg.sessions.length} session${pg.sessions.length === 1 ? '' : 's'} · ${pg.boardCount} board${pg.boardCount === 1 ? '' : 's'} · ${pg.messageCount} msg${pg.messageCount === 1 ? '' : 's'}</span>
              </button>
              <div class="group-children${pCollapsed ? ' hidden' : ''}">${sessionHtml}</div>
            </div>
          `;
        })
        .join('');
      updateBoardFollowUi();
      return;
    }

    const activeSummary =
      state.boards.find((b) => b.boardId === state.selectedBoardId) || state.boards[0];
    if (activeSummary && state.selectedBoardId !== activeSummary.boardId) {
      state.selectedBoardId = activeSummary.boardId;
      state.boardEtag = '';
      state.boardData = null;
      state.boardDataKey = '';
      state.boardLastSeq = 0;
    }

    const curMeta = activeSummary
      ? DshBoardTreeLogic.resolveBoardMeta(activeSummary, state.runs, state.sessions, state.projects)
      : null;
    const siblingBoards =
      state.scope === 'global' && curMeta
        ? state.boards.filter((b) => {
            const m = DshBoardTreeLogic.resolveBoardMeta(b, state.runs, state.sessions, state.projects);
            return m.projectId === curMeta.projectId && m.convId === curMeta.convId;
          })
        : state.boards;

    const channels = [
      ...new Set(
        (activeSummary?.channels || ['main']).map((ch) => DshBoardTreeLogic.normalizeBoardChannel(ch)),
      ),
    ];
    const boardOptions = siblingBoards
      .map((b) => `<option value="${esc(b.boardId)}"${b.boardId === state.selectedBoardId ? ' selected' : ''}>#${esc(b.boardId)} (${b.messageCount || 0})</option>`)
      .join('');
    const channelOptions = ['<option value="">All channels</option>']
      .concat(channels.map((ch) => `<option value="${esc(ch)}"${ch === state.boardChannel ? ' selected' : ''}>#${esc(ch)}</option>`))
      .join('');

    const members = state.boardData?.members || activeSummary?.members || [];
    const allMsgs = state.boardData?.messages || [];

    const authorSet = new Set();
    for (const m of allMsgs) if (m.author) authorSet.add(m.author);
    for (const m of members) if (m.name) authorSet.add(m.name);
    if (state.boardAuthor) authorSet.add(state.boardAuthor);
    const authorOptions = ['<option value="">All authors</option>']
      .concat(
        [...authorSet]
          .sort((a, b) => a.localeCompare(b))
          .map((name) => `<option value="${esc(name)}"${name === state.boardAuthor ? ' selected' : ''}>@${esc(name)}</option>`),
      )
      .join('');

    const focusSearch = document.activeElement?.id === 'b-search';
    const selStart = focusSearch ? document.activeElement.selectionStart : null;
    const selEnd = focusSearch ? document.activeElement.selectionEnd : null;

    const detailHeadHtml =
      state.scope === 'global' && curMeta && activeSummary
        ? `<div class="board-detail-head">
            <button type="button" class="ghost-btn sm board-back-btn" data-back-board-list><svg class="icon" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 3.5 6 8l4.5 4.5"/></svg><span>All Boards</span></button>
            <span class="board-breadcrumb" title="${esc(`${curMeta.projectName} / ${curMeta.title} / #${activeSummary.boardId}`)}">${esc(curMeta.projectName)}<span class="board-crumb-sep">/</span>${esc(curMeta.title)}<span class="board-crumb-sep">/</span><strong>#${esc(activeSummary.boardId)}</strong></span>
          </div>`
        : '';

    toolbarEl.innerHTML = `
      ${detailHeadHtml}
      <label class="search board-search">
        <svg class="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3.25 3.25"/></svg>
        <input id="b-search" type="search" value="${esc(state.boardSearch)}" placeholder="Search messages" aria-label="Search board messages" autocomplete="off">
      </label>
      <span class="select">
        <select id="b-author" aria-label="Filter by author" title="Filter by author">${authorOptions}</select>
      </span>
      <span class="select">
        <select id="b-channel" aria-label="Filter channel">${channelOptions}</select>
      </span>
      <span class="select${siblingBoards.length <= 1 ? ' hidden' : ''}">
        <select id="b-select" aria-label="Select shared board">${boardOptions}</select>
      </span>
      <button type="button" id="b-follow" class="ghost-btn sm follow-btn${state.boardFollow ? ' active' : ''}" aria-pressed="${state.boardFollow ? 'true' : 'false'}" title="Follow new messages">Follow</button>
    `;

    const rosterHtml = members
      .map(
        (m) => `
          <span class="member-pill" title="${esc(m.role || m.kind)} · #${esc(DshBoardTreeLogic.normalizeBoardChannel(m.channel))}">
            <span class="${statusDotClass(m.status === 'needs_assistance' ? 'WAITING_QUESTION' : m.status === 'active' ? 'RUNNING' : m.status)}" aria-hidden="true"></span>
            <span>@${esc(m.name)}</span>
            <span class="muted">${esc(m.kind)}</span>
          </span>
        `,
      )
      .join('');

    controlsEl.innerHTML = members.length > 0 ? `<div class="members-strip" style="padding:0">${rosterHtml}</div>` : '';

    if (focusSearch) {
      const inp = $('b-search');
      if (inp) {
        inp.focus();
        if (selStart !== null && selEnd !== null) {
          try {
            inp.setSelectionRange(selStart, selEnd);
          } catch {
            // Some input states disallow selection restoration.
          }
        }
      }
    }

    const q = state.boardSearch.trim().toLowerCase();
    const authorFilter = state.boardAuthor;
    const msgs = allMsgs.filter((m) => {
      if (authorFilter && m.author !== authorFilter) return false;
      if (q) {
        const mentions = Array.isArray(m.mentions) ? m.mentions.join(' ') : '';
        const hay = `${m.body || ''} ${m.author || ''} ${m.kind || ''} #${m.seq ?? ''} ${mentions}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (allMsgs.length === 0) {
      feedEl.innerHTML = `<div class="feed-empty"><div class="feed-empty-title">No messages on #${esc(state.selectedBoardId)}</div><div>Messages from boss, supervisors, and DSH workers appear here in #seq order.</div></div>`;
      updateBoardFollowUi();
      return;
    }

    if (msgs.length === 0) {
      feedEl.innerHTML = `
        <div class="feed-empty">
          <div class="feed-empty-title">No matching messages</div>
          <div>Try a different search or clear the author filter.</div>
          <button type="button" class="ghost-btn" id="clear-board-filters-btn">Clear filters</button>
        </div>
      `;
      updateBoardFollowUi();
      return;
    }

    feedEl.innerHTML = msgs
      .map((m) => {
        const isHelp = m.kind === 'help';
        const helpDetail =
          isHelp && m.helpPayload
            ? `<div style="margin-top:4px;font-size:var(--text-xs)"><div><strong>Blocker:</strong> ${esc(m.helpPayload.blocker)}</div><div><strong>Tried:</strong> ${esc(m.helpPayload.tried)}</div><div><strong>Need:</strong> ${esc(m.helpPayload.need)}</div></div>`
            : '';
        const bodyRaw = String(m.body ?? '');
        const lead = splitLeadingMentions(bodyRaw);
        let recipients = [];
        if (Array.isArray(m.mentions) && m.mentions.length > 0) {
          recipients = m.mentions
            .map((x) => String(x || '').trim().replace(/^@+/, ''))
            .filter((x) => x && x.toLowerCase() !== 'all' && !x.startsWith('#'));
        } else {
          recipients = lead.names.filter((x) => x && x.toLowerCase() !== 'all' && !x.startsWith('#'));
        }
        recipients = recipients.filter(
          (x, i) => recipients.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i,
        );
        let displayBody = bodyRaw;
        if (recipients.length > 0 && lead.names.length > 0 && lead.rest.trim().length > 0) {
          const recLow = new Set(recipients.map((x) => x.toLowerCase()));
          if (lead.names.every((n) => recLow.has(n.toLowerCase()))) {
            displayBody = lead.rest.replace(/^[\s,;:—-]+/, '');
          }
        }
        const isLong = displayBody.split('\n').length > 5 || displayBody.length > 420;
        const expanded = state.expandedBoardSeqs.has(m.seq);
        const bodyCls = `board-msg-body${isLong && !expanded ? ' clamped' : ''}`;
        const timeStr = formatBoardTime(m.createdAt || m.timestamp);
        const normCh = DshBoardTreeLogic.normalizeBoardChannel(m.channel);
        const showChannel = Boolean(normCh !== 'main' || channels.length > 1);
        const authorRole = DshWhaleLogic.resolveBoardAuthorRole(
          m.author,
          m.authorKind,
          members,
          state.members,
          state.runs,
        );
        return `
          <div class="board-msg-row${isHelp ? ' is-help' : ''}" data-seq="${esc(m.seq)}" data-author="${esc(m.author)}">
            <div class="board-msg-avatar">${memberAvatarTileHtml(m.author, authorRole.whaleKind, isHelp ? 'NEEDS_ASSISTANCE' : '', 32)}</div>
            <div class="board-msg-main">
              <div class="board-msg-head">
                <span class="board-msg-who">
                  <strong class="board-author">@${esc(m.author)}</strong>
                  ${recipients.length ? `<span class="board-recipients">→ ${recipients.map((r) => `<span class="board-recipient">@${esc(r)}</span>`).join(' ')}</span>` : ''}
                  ${showChannel ? `<span class="board-channel">#${esc(normCh)}</span>` : ''}
                  ${isHelp ? '<span class="run-badge tag-help board-help-pill">help</span>' : ''}
                </span>
                <span class="board-msg-meta">#${esc(m.seq)}${timeStr ? ` · ${esc(timeStr)}` : ''}</span>
              </div>
              <div class="${bodyCls}">${renderBoardMessageBody(displayBody)}</div>
              ${isLong ? `<button type="button" class="board-more-btn" data-toggle-board-seq="${esc(m.seq)}">${expanded ? 'Show less' : 'Show more'}</button>` : ''}
              ${helpDetail}
            </div>
          </div>
        `;
      })
      .join('');

    const newestSeq = allMsgs.reduce((acc, m) => Math.max(acc, Number(m.seq) || 0), 0);
    const hasNew = newestSeq > (state.boardLastSeq || 0);
    state.boardLastSeq = newestSeq;
    updateBoardFollowUi();
    if (state.pendingBoardJump) {
      if (scrollToBoardSeq(state.pendingBoardJump)) state.pendingBoardJump = 0;
    } else if (state.boardFollow && state.mode === 'list' && state.activeTab === 'board' && hasNew) {
      scrollBoardToBottom(false);
    }
  }

  function findChangedFileStats(filePath) {
    const changed = state.run?.changedFiles;
    if (!changed || changed.length === 0) return undefined;
    const parts = formatFilePathParts(filePath, state.run?.cwd);
    const relLow = parts.relPath.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
    const baseLow = parts.baseName.toLowerCase();
    for (const cf of changed) {
      const cfLow = cf.path.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
      if (cfLow === relLow || cfLow === baseLow || cfLow.endsWith(`/${baseLow}`)) {
        return { additions: cf.additions ?? 0, deletions: cf.deletions ?? 0 };
      }
    }
    return undefined;
  }

  function parseStructuredDetail(detailText, ev) {
    const text = String(detailText ?? '');
    const kind = ev?.kind || '';
    const structuredKind = kind === 'ran' || kind === 'team' || kind === 'approval';
    const argsMatch = /(?:^|\n)\$ args:[ \t]*(?:\r?\n|$)/.exec(text);
    const outputMatch = /(?:^|\n)\$ output:[ \t]*(?:\r?\n|$)/.exec(text);
    const hasMarkers = Boolean(argsMatch || outputMatch);

    let argsRaw = '';
    if (argsMatch) {
      const start = argsMatch.index + argsMatch[0].length;
      const end = outputMatch && outputMatch.index > argsMatch.index ? outputMatch.index : text.length;
      argsRaw = text.slice(start, end).trim();
    }

    let argsText = argsRaw;
    let argsParsed = null;
    if (argsRaw) {
      try {
        argsParsed = JSON.parse(argsRaw);
        argsText = JSON.stringify(argsParsed, null, 2);
      } catch {
        // Args may be truncated or non-JSON; keep the raw text.
      }
    }

    let output = '';
    if (outputMatch) {
      output = text.slice(outputMatch.index + outputMatch[0].length);
    }

    let stdout = output;
    let stderr = '';
    if (output) {
      const errMatch = /\r?\n(?:\$\s*)?stderr:[ \t]*\r?\n/i.exec(output);
      if (errMatch) {
        stdout = output.slice(0, errMatch.index);
        stderr = output.slice(errMatch.index + errMatch[0].length);
      } else {
        const leadingErr = /^(?:\$\s*)?stderr:[ \t]*\r?\n/i.exec(output);
        if (leadingErr) {
          stdout = '';
          stderr = output.slice(leadingErr[0].length);
        }
      }
    }

    return {
      text,
      structured: hasMarkers || structuredKind,
      hasMarkers,
      hasArgs: argsText.length > 0,
      argsText,
      argsParsed,
      hasOutput: output.length > 0,
      output,
      stdout,
      stderr,
      hasStderr: stderr.trim().length > 0,
    };
  }

  function renderStructuredDetailHtml(detailText, ev) {
    const parsed = parseStructuredDetail(detailText, ev);
    if (!parsed.structured) {
      return `<div class="detail-box">${esc(detailText)}</div>`;
    }

    const capsuleText = ev?.command || ev?.toolName || ev?.title || 'Detail';
    const capsuleLabel = ev?.command
      ? 'Command'
      : ev?.toolName
        ? 'Tool'
        : ev?.kind === 'approval'
          ? 'Approval'
          : ev?.kind === 'team'
            ? 'Team'
            : 'Detail';
    const badgeHtml = ev?.approvalState
      ? `<span class="run-badge">${esc(formatStatusLabel(ev.approvalState))}</span>`
      : ev?.status === 'error'
        ? '<span class="run-badge tag-failed">Error</span>'
        : '';

    const sections = [
      `<div class="detail-capsule"><span class="detail-capsule-label">${esc(capsuleLabel)}</span><span class="detail-capsule-cmd">${esc(capsuleText)}</span>${badgeHtml}</div>`,
    ];

    if (parsed.hasArgs) {
      const argsOpenAttr = parsed.hasOutput || parsed.hasStderr ? '' : ' open';
      sections.push(
        `<details class="detail-sec"${argsOpenAttr}><summary>Arguments</summary><pre class="detail-pre">${esc(parsed.argsText)}</pre></details>`,
      );
    }

    if (parsed.hasOutput) {
      if (parsed.stdout.length > 0) {
        sections.push(
          `<details class="detail-sec" open><summary>Output</summary><pre class="detail-pre">${esc(parsed.stdout)}</pre></details>`,
        );
      }
      if (parsed.hasStderr) {
        sections.push(
          `<details class="detail-sec" open><summary>Stderr</summary><pre class="detail-pre is-err">${esc(parsed.stderr)}</pre></details>`,
        );
      }
    } else if (!parsed.hasArgs) {
      let rawDetail = parsed.text.trim();
      if (rawDetail) {
        try {
          rawDetail = JSON.stringify(JSON.parse(rawDetail), null, 2);
        } catch {
          // Non-JSON detail; show as-is.
        }
        sections.push(
          `<details class="detail-sec" open><summary>Output</summary><pre class="detail-pre">${esc(rawDetail)}</pre></details>`,
        );
      }
    }

    return `<div class="detail-struct">${sections.join('')}</div>`;
  }

  function collectChangedFiles(run, events) {
    return DshDetailLogic.collectChangedFiles(run, events);
  }

  function renderChangedFiles() {
    const wrap = $('detail-changed-files');
    if (!wrap) return;
    const run = state.run;
    const files = run ? collectChangedFiles(run, state.events) : [];
    if (files.length === 0) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    const totAdd = files.reduce((acc, f) => acc + (Number(f.additions) || 0), 0);
    const totDel = files.reduce((acc, f) => acc + (Number(f.deletions) || 0), 0);
    const open = Boolean(state.changedFilesOpen);
    const visibleFiles =
      files.length > 8 && !state.changedFilesShowAll ? files.slice(0, 8) : files;
    const rowsHtml = visibleFiles
      .map((f) => {
        const pathKey = f.relPath;
        const diffOpen = state.expandedChangedPaths.has(pathKey);
        const add = f.additions ?? 0;
        const del = f.deletions ?? 0;
        let diffHtml = '';
        if (diffOpen) {
          const cached = state.diffsByPath.get(pathKey);
          const openFileBtn = `<button type="button" class="ghost-btn sm" data-open-file="${esc(f.filePath)}" data-file-uri="${esc(cached?.fileUri || '')}">Open file</button>`;
          if (state.loadingPaths.has(pathKey)) {
            diffHtml = `<div class="changed-diff-frame"><div class="changed-diff-bar">${openFileBtn}</div><div class="detail-box">Loading diff…</div></div>`;
          } else {
            const d = cached;
            if (!d || d.error) {
              diffHtml = `<div class="changed-diff-frame"><div class="changed-diff-bar">${openFileBtn}</div><div class="detail-box" style="color:var(--sw-error)">${esc(d?.error || 'Failed to load diff')}</div></div>`;
            } else if (!d.diff || !d.diff.trim()) {
              diffHtml = `<div class="changed-diff-frame"><div class="changed-diff-bar">${openFileBtn}</div><div class="detail-box">No diff lines recorded for this file.</div></div>`;
            } else {
              const lines = parseUnifiedDiff(d.diff)
                .map((ln) => `<div class="diff-line diff-${ln.type}">${esc(ln.text || ' ')}</div>`)
                .join('');
              diffHtml = `<div class="changed-diff-frame"><div class="changed-diff-bar">${openFileBtn}</div><div class="diff-lines">${lines}</div></div>`;
            }
          }
        }
        return `
          <div class="changed-file-item">
            <button type="button" class="changed-file-row" data-toggle-changed-path="${esc(pathKey)}" aria-expanded="${diffOpen ? 'true' : 'false'}">
              ${renderFileBadge(f.filePath)}
              <span class="changed-file-name">${esc(f.baseName)}</span>
              ${f.relPath && f.relPath !== f.baseName ? `<span class="changed-file-path">${esc(f.relPath)}</span>` : ''}
              <span class="changed-file-stats"><span class="stat-add">+${add}</span><span class="stat-del">-${del}</span></span>
            </button>
            ${diffHtml}
          </div>
        `;
      })
      .join('');
    const showMoreHtml =
      files.length > 8 && !state.changedFilesShowAll
        ? `<button type="button" class="changed-show-more" data-changed-show-all>Show ${files.length - 8} more files</button>`
        : '';
    wrap.innerHTML = `
      <div class="changed-files-card">
        <button type="button" class="changed-files-head" data-toggle-changed-files aria-expanded="${open ? 'true' : 'false'}">
          <span class="changed-files-title">Changed ${files.length} file${files.length === 1 ? '' : 's'}</span>
          <span class="changed-files-head-right">
            <span class="changed-files-total mono"><span class="stat-add">+${totAdd}</span><span class="stat-del">-${totDel}</span></span>
            <svg class="icon chevron${open ? ' up' : ''}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
          </span>
        </button>
        ${open ? `<div class="changed-files-list">${rowsHtml}${showMoreHtml}</div>` : ''}
      </div>
    `;
  }

  function renderStepRow(ev) {
    const expanded = state.expandedIds.has(ev.id);
    const globRead = Boolean(ev._globRead || isGlobReadEvent(ev));
    const primaryPath =
      ev.kind === 'edited' ? ev.filePath || ev.changedFiles?.[0]?.path || '' : ev.filePath || '';
    const expandable = ev.kind === 'edited' || (ev.kind !== 'analyzed' && Boolean(ev.hasDetail));
    let labelHtml = `<span class="tl-text"><span class="tl-target">${esc(ev.title)}</span></span>`;

    if (globRead) {
      labelHtml = `
        <span class="tl-text">
          <span class="tl-target">${esc(ev._semanticLabel || globReadLabel(ev))}</span>
          ${ev.lineRange ? `<span class="tl-range">${esc(ev.lineRange)}</span>` : ''}
        </span>
      `;
    } else if (ev.kind === 'analyzed' && ev.filePath) {
      const { baseName, relPath } = formatFilePathParts(ev.filePath, state.run?.cwd);
      labelHtml = `
        <span class="tl-text">
          <span class="tl-verb">Analyzed</span>
          ${renderFileBadge(ev.filePath)}
          <span class="tl-filename" title="${esc(relPath)}">${esc(baseName)}</span>
          ${ev.lineRange ? `<span class="tl-range">${esc(ev.lineRange)}</span>` : ''}
        </span>
      `;
    } else if (ev.kind === 'edited' && primaryPath) {
      const { baseName, relPath } = formatFilePathParts(primaryPath, state.run?.cwd);
      const loadedDiff = state.diffsById.get(ev.id);
      const fallback = findChangedFileStats(primaryPath);
      const add = ev.additions ?? loadedDiff?.additions ?? fallback?.additions;
      const del = ev.deletions ?? loadedDiff?.deletions ?? fallback?.deletions;
      const multiFiles =
        Array.isArray(ev.changedFiles) && ev.changedFiles.length > 1
          ? `<span class="tl-multi-files">+ ${ev.changedFiles.length - 1} file${ev.changedFiles.length === 2 ? '' : 's'}</span>`
          : '';
      const stats =
        add !== undefined || del !== undefined
          ? `<span class="tl-diff-stats"><span class="stat-add">+${add ?? 0}</span><span class="stat-del">-${del ?? 0}</span></span>`
          : '';
      labelHtml = `
        <span class="tl-text">
          <span class="tl-verb">Edited</span>
          ${renderFileBadge(primaryPath)}
          <span class="tl-filename" title="${esc(relPath)}">${esc(baseName)}</span>
          ${multiFiles}
          ${stats}
        </span>
      `;
    } else if (ev.kind === 'ran' && ev.command) {
      labelHtml = `<span class="tl-text"><span class="tl-verb">Ran</span><code class="tl-cmd-pill">${esc(ev.command)}</code></span>`;
    }

    let expandedHtml = '';
    if (expanded && ev.kind === 'edited' && primaryPath) {
      const loading = state.loadingIds.has(ev.id);
      const d = state.diffsById.get(ev.id);
      const hasDetailFallback = Boolean(ev.hasDetail);
      if (loading && !state.detailsById.has(ev.id) && !ev.detail) {
        expandedHtml = `<div class="detail-box">Loading diff…</div>`;
      } else {
        if (!d || d.error) {
          if (hasDetailFallback) {
            const detailText = state.detailsById.get(ev.id) ?? ev.detail ?? '';
            expandedHtml = detailText
              ? renderStructuredDetailHtml(detailText, ev)
              : `<div class="detail-box">Loading…</div>`;
          } else {
            expandedHtml = `<div class="detail-box" style="color:var(--sw-error)">${esc(d?.error || 'Failed to load diff')}</div>`;
          }
        } else if (!d.diff || !d.diff.trim()) {
          if (hasDetailFallback) {
            const detailText = state.detailsById.get(ev.id) ?? ev.detail ?? '';
            expandedHtml = detailText
              ? renderStructuredDetailHtml(detailText, ev)
              : `<div class="detail-box">Loading…</div>`;
          } else {
            expandedHtml = `<div class="detail-box">No diff lines recorded for this file.</div>`;
          }
        } else {
          const lines = parseUnifiedDiff(d.diff)
            .map((ln) => `<div class="diff-line diff-${ln.type}">${esc(ln.text || ' ')}</div>`)
            .join('');
          expandedHtml = `
            <div class="diff-box">
              <div class="diff-header">
                <span class="mono">${esc(d.filePath || primaryPath)} <span class="stat-add">+${d.additions}</span> <span class="stat-del">-${d.deletions}</span></span>
                <button type="button" class="ghost-btn sm" data-open-file="${esc(primaryPath)}" data-file-uri="${esc(d.fileUri || '')}">Open file</button>
              </div>
              <div class="diff-lines">${lines}</div>
            </div>
          `;
        }
      }
    } else if (expanded) {
      if (state.loadingIds.has(ev.id)) {
        expandedHtml = `<div class="detail-box">Loading…</div>`;
      } else {
        expandedHtml = renderStructuredDetailHtml(
          state.detailsById.get(ev.id) ?? ev.detail ?? '(no additional detail)',
          ev,
        );
      }
    }

    const showLeadIcon = ev.kind !== 'analyzed' && ev.kind !== 'edited';
    const canOpenFile = Boolean(primaryPath) && !globRead && !ev._suppressOpenFile;
    return `
      <div class="tl-row tl-step ${ev.status === 'error' ? 'is-error' : ''}">
        <div class="tl-head">
          <button type="button" class="tl-main" data-event-id="${esc(ev.id)}">
            ${showLeadIcon ? `<span class="tl-icon">${renderEventIcon(ev.kind)}</span>` : ''}
            ${labelHtml}
            ${expandable ? `<svg class="icon chevron ${expanded ? 'open' : ''}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>` : ''}
          </button>
          <div class="tl-actions">
            ${ev.approvalState ? `<span class="run-badge">${esc(formatStatusLabel(ev.approvalState))}</span>` : ''}
            ${canOpenFile ? `<button type="button" class="icon-btn open-file-btn" title="Open in Antigravity fileView" aria-label="Open file" data-open-file="${esc(primaryPath)}"><svg class="icon" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 3.5H4A1.5 1.5 0 0 0 2.5 5v7A1.5 1.5 0 0 0 4 13.5h7A1.5 1.5 0 0 0 12.5 12V9.5"/><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 7.5 8.5"/></svg></button>` : ''}
          </div>
        </div>
        ${expandedHtml}
      </div>
    `;
  }

  function isPseudoPermissionEvent(ev) {
    return DshDetailLogic.isPseudoPermissionEvent(ev);
  }

  function isGlobReadEvent(ev) {
    return DshDetailLogic.isGlobReadEvent(ev);
  }

  function globReadLabel(ev) {
    let pattern = String(ev?.pattern || ev?.glob || '').trim();
    if (!pattern && ev?.filePath && /[*?]/.test(String(ev.filePath))) pattern = String(ev.filePath);
    if (!pattern) {
      const m = /^glob\s+(.+)$/i.exec(String(ev?.title || '').trim());
      if (m) pattern = m[1].trim();
    }
    if (!pattern) {
      const fp = String(ev?.filePath || '').trim();
      if (fp) return `Searched: ${fp}`;
      return 'Listed workspace files';
    }
    if (!pattern.includes('*')) return `Searched: ${pattern}`;
    return 'Listed workspace files';
  }

  function enrichTraceEvent(ev) {
    if (!ev) return ev;
    if (!isGlobReadEvent(ev)) return ev;
    return { ...ev, _globRead: true, _semanticLabel: globReadLabel(ev), _suppressOpenFile: true };
  }

  function enrichTraceItem(item) {
    if (!item) return item;
    if (item.type === 'explore-group') {
      return { ...item, events: (item.events || []).map(enrichTraceEvent) };
    }
    if (item.type === 'step') {
      return { ...item, ev: enrichTraceEvent(item.ev) };
    }
    if (item.type === 'thought-group') {
      return { ...item, events: (item.events || []).map(enrichTraceEvent) };
    }
    if (item.type === 'edit-group') {
      return {
        ...item,
        events: (item.events || []).map(enrichTraceEvent),
        editSteps: (item.editSteps || []).map(enrichTraceItem),
      };
    }
    if (item.type === 'collapsed-middle') {
      return { ...item, events: (item.events || []).map(enrichTraceItem) };
    }
    return item;
  }

  function buildTraceItems(activityEvents, filter, opts) {
    const items = DshDetailLogic.buildTraceItems(activityEvents, filter, opts);
    return items.map(enrichTraceItem);
  }

  function latestThoughtEventId() {
    let latest = '';
    for (const ev of state.events) {
      if (ev && ev.kind === 'thought') latest = ev.id;
    }
    return latest;
  }

  function isThoughtExpanded(ev) {
    if (!ev || ev.kind !== 'thought') return false;
    if (state.collapsedThoughtIds.has(ev.id)) return false;
    if (state.expandedThoughtIds.has(ev.id)) return true;
    return String(state.run?.status || '').toUpperCase() === 'RUNNING' && ev.id === latestThoughtEventId();
  }

  async function loadEventDetails(evList) {
    const taskId = state.selectedTaskId;
    const toLoad = (Array.isArray(evList) ? evList : []).filter(
      (ev) =>
        ev &&
        ev.hasDetail &&
        !ev.detail &&
        !state.detailsById.has(ev.id) &&
        !state.loadingIds.has(ev.id),
    );
    if (toLoad.length === 0) return;
    for (const ev of toLoad) state.loadingIds.add(ev.id);
    renderTimeline();
    for (const ev of toLoad) {
      try {
        const res = await getJson(
          `/api/event?taskId=${encodeURIComponent(taskId)}&eventId=${encodeURIComponent(ev.id)}`,
        );
        if (state.selectedTaskId !== taskId) return;
        state.detailsById.set(ev.id, res.event?.detail || ev.subtitle || '(no additional detail)');
      } catch (err) {
        if (state.selectedTaskId !== taskId) return;
        state.detailsById.set(ev.id, `Failed to load detail: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        state.loadingIds.delete(ev.id);
      }
    }
    if (state.selectedTaskId === taskId) renderTimeline();
  }

  function renderPromptBlockHtml(id, text, expanded, title = 'Message from Parent Agent', loading = false) {
    const preview = cleanPreviewText(text);
    const bodyHtml = !expanded
      ? ''
      : loading
        ? `<div class="prompt-body"><p style="color:var(--sw-fg-muted)">Loading message…</p></div>`
        : `<div class="prompt-body">${renderMarkdownProse(String(text ?? ''))}</div>`;
    return `
      <div class="prompt-block${expanded ? ' is-open' : ''}">
        <button type="button" class="prompt-toggle${expanded ? ' open' : ''}"${id ? ` data-event-id="${esc(id)}"` : ''} aria-expanded="${expanded ? 'true' : 'false'}">
          <svg class="icon prompt-bubble" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.8L3.5 14v-2.5h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"/></svg>
          <strong class="prompt-title">${esc(title)}</strong>
          ${!expanded && preview ? `<span class="prompt-preview">${esc(preview)}</span>` : ''}
          <svg class="icon prompt-chevron" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
        </button>
        ${bodyHtml}
      </div>
    `;
  }

  function renderDetailPrompt(run) {
    const el = $('detail-prompt');
    if (!el) return;
    const text = String(run?.prompt || '').trim();
    if (!text) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = renderPromptBlockHtml('', text, state.promptOpen);
  }

  function renderThoughtRow(ev) {
    const expanded = isThoughtExpanded(ev);
    const cachedRaw = state.detailsById.get(ev.id) ?? ev.detail ?? ev.subtitle ?? ev.preview ?? '';
    const previewText = cleanPreviewText(cachedRaw);
    const loading = state.loadingIds.has(ev.id);
    const isRunning = String(state.run?.status || '').toUpperCase() === 'RUNNING';
    const significant = DshDetailLogic.thoughtDurationMs(ev) >= 5000;
    const micro = DshDetailLogic.isMicroThought(ev, {
      expandedThoughtIds: state.expandedThoughtIds,
      runningLatestThoughtId: isRunning ? latestThoughtEventId() : '',
    });
    let bodyHtml = '';
    if (expanded) {
      bodyHtml = loading
        ? `<div class="thought-body"><p style="color:var(--sw-fg-muted)">Loading thought…</p></div>`
        : `<div class="thought-body">${renderMarkdownProse(cachedRaw || '(no reasoning text recorded)')}</div>`;
    }
    const rowCls = `tl-row tl-thought${expanded ? ' is-open' : ''}${significant ? ' is-significant' : ''}${micro ? ' is-micro' : ''}`;
    const toggleCls = `tl-main thought-toggle${expanded ? ' open' : ''}${!expanded && previewText ? ' has-preview' : ''}`;
    return `
      <div class="${rowCls}">
        <div class="tl-head tl-thought-head">
          <button type="button" class="${toggleCls}" data-event-id="${esc(ev.id)}" aria-expanded="${expanded ? 'true' : 'false'}">
            <span class="tl-text tl-thought-text">
              <span class="tl-thought-title">${esc(ev.title || 'Thought')}</span>
              ${!expanded && previewText ? `<span class="tl-thought-preview">${esc(previewText)}</span>` : ''}
            </span>
            <svg class="icon thought-chevron" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
          </button>
        </div>
        ${bodyHtml}
      </div>
    `;
  }

  function renderPromptRow(ev) {
    const expanded = !state.collapsedThoughtIds.has(ev.id);
    const text = state.detailsById.get(ev.id) ?? ev.detail ?? ev.subtitle ?? '';
    const loading = state.loadingIds.has(ev.id);
    return `<div class="tl-row tl-prompt">${renderPromptBlockHtml(ev.id, text, expanded, ev.title || 'Message from Parent Agent', loading)}</div>`;
  }

  function renderExploreGroupRow(item) {
    const id = item.id;
    const expanded = state.expandedExploreGroups.has(id);
    const evs = item.events || [];
    const summary = DshDetailLogic.summarizeExploreGroup(evs, state.run?.cwd);
    let childrenHtml = '';
    if (expanded) {
      childrenHtml = `<div class="tl-explore-children">${evs
        .map((ev) => {
          if (!ev) return '';
          if (ev.kind === 'thought') {
            const previewText = cleanPreviewText(ev.subtitle || ev.detail || ev.preview || '');
            return `<button type="button" class="tl-explore-thought" data-event-id="${esc(ev.id)}" title="Open thought"><span class="tl-explore-thought-title">${esc(ev.title || 'Thought')}</span>${previewText ? `<span class="tl-explore-thought-preview">${esc(previewText)}</span>` : ''}</button>`;
          }
          const isGlob = Boolean(ev._globRead || isGlobReadEvent(ev));
          if (isGlob) {
            return `<div class="tl-explore-child is-static"><span class="tl-target">${esc(ev._semanticLabel || globReadLabel(ev))}</span></div>`;
          }
          const { baseName, relPath } = formatFilePathParts(ev.filePath, state.run?.cwd);
          const inner = `${renderFileBadge(ev.filePath)}<span class="tl-filename" title="${esc(relPath)}">${esc(baseName)}</span>${ev.lineRange ? `<span class="tl-range">${esc(ev.lineRange)}</span>` : ''}`;
          return ev.filePath
            ? `<button type="button" class="tl-explore-child" data-open-file="${esc(ev.filePath)}">${inner}</button>`
            : `<div class="tl-explore-child is-static">${inner}</div>`;
        })
        .join('')}</div>`;
    }
    const mainCls = `tl-main tl-explore-toggle${!expanded && summary.preview ? ' has-preview' : ''}`;
    return `
      <div class="tl-row tl-explore-group${expanded ? ' is-open' : ''}">
        <div class="tl-head">
          <button type="button" class="${mainCls}" data-toggle-explore-group="${esc(id)}" aria-expanded="${expanded ? 'true' : 'false'}">
            <span class="tl-text">
              <span class="tl-verb">Explored</span>
              <span class="tl-target">${summary.uniqueFileCount} file${summary.uniqueFileCount === 1 ? '' : 's'}</span>
              ${summary.preview ? `<span class="tl-explore-preview" title="${esc(summary.tooltip)}">${esc(summary.preview)}</span>` : ''}
            </span>
            <svg class="icon chevron${expanded ? ' open' : ''}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
          </button>
        </div>
        ${childrenHtml}
      </div>
    `;
  }

  function renderThoughtGroupRow(item) {
    const expanded = state.expandedThoughtGroups.has(item.id);
    const evs = item.events || [];
    const secs = Math.max(1, Math.round((item.totalDurationMs || 0) / 1000));
    const label = `Thought · ${evs.length} quick notes (${secs}s)`;
    const childrenHtml = expanded
      ? `<div class="tl-thought-children">${evs.map((ev) => renderThoughtRow(ev)).join('')}</div>`
      : '';
    return `
      <div class="tl-row tl-thought tl-thought-group${expanded ? ' is-open' : ''}">
        <div class="tl-head tl-thought-head">
          <button type="button" class="tl-main thought-toggle${expanded ? ' open' : ''}" data-toggle-thought-group="${esc(item.id)}" aria-expanded="${expanded ? 'true' : 'false'}">
            <span class="tl-text tl-thought-text">
              <span class="tl-thought-title">${esc(label)}</span>
            </span>
            <svg class="icon thought-chevron" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
          </button>
        </div>
        ${childrenHtml}
      </div>
    `;
  }

  function renderEditGroupRow(item) {
    const expanded = state.expandedEditGroups.has(item.id);
    const { baseName, relPath } = formatFilePathParts(item.filePath || '', state.run?.cwd);
    const add = Number(item.additions) || 0;
    const del = Number(item.deletions) || 0;
    const childrenHtml = expanded
      ? `<div class="tl-edit-group-children">${(item.events || [])
          .map((ev) => {
            if (!ev) return '';
            if (ev.kind === 'thought') return renderThoughtRow(ev);
            return renderStepRow(ev);
          })
          .join('')}</div>`
      : '';
    return `
      <div class="tl-row tl-step tl-edit-group${expanded ? ' is-open' : ''}">
        <div class="tl-head">
          <button type="button" class="tl-main" data-toggle-edit-group="${esc(item.id)}" aria-expanded="${expanded ? 'true' : 'false'}">
            <span class="tl-text">
              <span class="tl-verb">Edited</span>
              ${renderFileBadge(item.filePath || '')}
              <span class="tl-filename" title="${esc(relPath)}">${esc(baseName)}</span>
              <span class="tl-multi-files">×${item.editCount || 0}</span>
              <span class="tl-diff-stats"><span class="stat-add">+${add}</span><span class="stat-del">-${del}</span></span>
            </span>
            <svg class="icon chevron${expanded ? ' open' : ''}" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>
          </button>
        </div>
        ${childrenHtml}
      </div>
    `;
  }

  function renderCollapsedMiddleRow(item) {
    return `<div class="tl-collapsed-mid"><button type="button" class="tl-collapsed-mid-btn" data-toggle-trace-density>Show ${item.count} intermediate steps</button></div>`;
  }

  function renderTraceItem(item) {
    if (!item) return '';
    if (item.type === 'explore-group') return renderExploreGroupRow(item);
    if (item.type === 'thought') return renderThoughtRow(item.ev);
    if (item.type === 'thought-group') return renderThoughtGroupRow(item);
    if (item.type === 'edit-group') return renderEditGroupRow(item);
    if (item.type === 'collapsed-middle') return renderCollapsedMiddleRow(item);
    if (item.type === 'prompt') return renderPromptRow(item.ev);
    return renderStepRow(item.ev);
  }

  function renderTimeline() {
    const run = state.run;
    const events = state.events;

    renderDetailPrompt(run);
    renderChangedFiles();

    const strip = $('detail-members-strip');
    if (run && ((run.members?.length ?? 0) > 1 || run.teamEnabled || (run.teamTasks?.length ?? 0) > 0)) {
      strip.classList.remove('hidden');
      const pills = (run.members || []).map(
        (m) => `
          <span class="member-pill">
            <span class="${statusDotClass(m.status)}" aria-hidden="true"></span>
            <span>${esc(m.name)}</span>
            <span class="muted">${esc(m.kind === 'subagent' ? 'DSH Subagent' : m.role || 'Executor')}</span>
          </span>
        `,
      );
      if (run.teamTasks?.length) {
        const done = run.teamTasks.filter((t) => t.status === 'completed').length;
        pills.push(`<span class="member-pill"><span class="muted">Team tasks</span> ${done}/${run.teamTasks.length}</span>`);
      }
      strip.innerHTML = pills.join('');
    } else {
      strip.classList.add('hidden');
      strip.innerHTML = '';
    }

    const assistantEvents = events.filter((e) => e.kind === 'assistant');
    const activityEvents = events.filter((e) => e.kind !== 'assistant');
    const visibleActivity = activityEvents.filter((e) => !isPseudoPermissionEvent(e));
    const stepEvents = visibleActivity.filter((e) => e.kind !== 'thought' && e.kind !== 'prompt');
    const editCount = visibleActivity.filter((e) => e.kind === 'edited').length;
    const cmdCount = visibleActivity.filter((e) => e.kind === 'ran').length;
    const isRunning = String(run?.status || '').toUpperCase() === 'RUNNING';
    const traceOpts = {
      expandedThoughtIds: state.expandedThoughtIds,
      runningLatestThoughtId: isRunning ? latestThoughtEventId() : '',
    };
    const traceItemsAll = buildTraceItems(activityEvents, 'all', traceOpts);
    const baseTraceItems =
      state.traceFilter === 'all'
        ? traceItemsAll
        : buildTraceItems(activityEvents, state.traceFilter, traceOpts);
    const canCompact = state.traceFilter === 'all' && !isRunning && baseTraceItems.length > 12;
    const displayTraceItems =
      canCompact && !state.traceShowAll
        ? DshDetailLogic.compactTraceItems(baseTraceItems)
        : baseTraceItems;
    const totalSteps = stepEvents.length;

    const summaryBar = $('summary-bar');
    const hideSummaryOnly = traceItemsAll.length === 0 && assistantEvents.length > 0;
    summaryBar.classList.toggle('hidden', hideSummaryOnly);

    const summaryTextEl = $('summary-text');
    if (summaryTextEl) summaryTextEl.textContent = `Execution Trace · ${totalSteps} step${totalSteps === 1 ? '' : 's'}`;
    const subCount = run?.stats?.subagents ?? 0;
    const summaryStatsEl = $('summary-stats');
    if (summaryStatsEl) summaryStatsEl.textContent = subCount ? `${subCount} DSH subagent${subCount === 1 ? '' : 's'}` : '';

    document.querySelectorAll('#trace-filters [data-trace-filter]').forEach((btn) => {
      const key = btn.dataset.traceFilter;
      const on = key === state.traceFilter;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (key === 'all') btn.textContent = 'All';
      else if (key === 'edits') btn.textContent = `Edits (${editCount})`;
      else if (key === 'commands') btn.textContent = `Commands (${cmdCount})`;
    });
    const densityBtn = $('btn-trace-density');
    if (densityBtn) {
      densityBtn.classList.toggle('hidden', !canCompact);
      densityBtn.textContent = state.traceShowAll ? 'Concise' : 'Show all';
      densityBtn.setAttribute('aria-pressed', state.traceShowAll ? 'true' : 'false');
    }

    const tokenBar = $('detail-token-bar');
    if (tokenBar) {
      const u = run?.usage;
      if (u && Number(u.totalTokens) > 0) {
        const inTok = Number(u.inputTokens) || 0;
        const cacheTok = Number(u.cacheReadTokens) || 0;
        const reasonTok = Number(u.reasoningTokens) || 0;
        const outTok = Number(u.outputTokens) || 0;
        const sum = Math.max(1, inTok + cacheTok + reasonTok + outTok);
        const segPct = (v) => `${((v / sum) * 100).toFixed(2)}%`;
        const cacheHit = Math.round((cacheTok / Math.max(1, inTok + cacheTok)) * 100);
        const segs = [];
        if (inTok > 0) segs.push(`<span class="token-seg token-seg-in" style="width:${segPct(inTok)}" title="Input ${esc(inTok)}"></span>`);
        if (cacheTok > 0) segs.push(`<span class="token-seg token-seg-cache" style="width:${segPct(cacheTok)}" title="Cache read ${esc(cacheTok)}"></span>`);
        if (reasonTok > 0) segs.push(`<span class="token-seg token-seg-reason" style="width:${segPct(reasonTok)}" title="Reasoning ${esc(reasonTok)}"></span>`);
        if (outTok > 0) segs.push(`<span class="token-seg token-seg-out" style="width:${segPct(outTok)}" title="Output ${esc(outTok)}"></span>`);
        const legend = [];
        if (inTok > 0) legend.push(`<span class="token-legend-item">In ${esc(formatCompactTokens(inTok, { unit: false }))}</span>`);
        if (cacheTok > 0) legend.push(`<span class="token-legend-item">Cache ${esc(formatCompactTokens(cacheTok, { unit: false }))}</span>`);
        if (reasonTok > 0) legend.push(`<span class="token-legend-item">Reasoning ${esc(formatCompactTokens(reasonTok, { unit: false }))}</span>`);
        if (outTok > 0) legend.push(`<span class="token-legend-item">Out ${esc(formatCompactTokens(outTok, { unit: false }))}</span>`);
        tokenBar.innerHTML = `
          <span class="token-strip-total">
            <span class="token-total mono">${esc(formatCompactTokens(u.totalTokens))}</span>
            <span class="token-cache-pct">· ${cacheHit}% cache</span>
          </span>
          <span class="token-bar" role="img" aria-label="Token distribution">${segs.join('')}</span>
          <span class="token-legend">${legend.join('<span class="token-legend-sep" aria-hidden="true">·</span>')}</span>
        `;
        tokenBar.classList.remove('hidden');
      } else {
        tokenBar.classList.add('hidden');
        tokenBar.innerHTML = '';
      }
    }

    $('summary-chevron').classList.toggle('open', state.groupOpen);
    const activityEl = $('detail-activity');
    activityEl.classList.toggle('hidden', !state.groupOpen && !hideSummaryOnly);

    const banner = $('waiting-banner');
    if (run && (run.status === 'WAITING_APPROVAL' || run.status === 'WAITING_QUESTION')) {
      banner.classList.remove('hidden');
      const queuedApprovals = (run.pendingApprovals?.length ?? 1) - 1;
      const queuedQuestions = (run.pendingQuestions?.length ?? 1) - 1;
      banner.textContent =
        run.status === 'WAITING_APPROVAL'
          ? `Waiting approval (${run.pendingApproval?.toolName || 'tool'}${queuedApprovals > 0 ? ` · +${queuedApprovals} queued` : ''}) — confirm in the Antigravity chat card.`
          : `Waiting for answer${queuedQuestions > 0 ? ` (+${queuedQuestions} queued)` : ''} — reply in the Antigravity chat card.`;
    } else {
      banner.classList.add('hidden');
      banner.textContent = '';
    }

    const helpBanner = $('help-banner');
    if (helpBanner) {
      if (run && run.status === 'NEEDS_ASSISTANCE' && run.pendingAssistance) {
        const h = run.pendingAssistance;
        helpBanner.className = 'help-banner';
        helpBanner.innerHTML = `
          <div class="help-banner-title">Needs Assistance${h.target ? ` -> @${esc(h.target)}` : ''}${h.seq ? ` · Board #${esc(h.seq)}` : ''}</div>
          <div><strong>Blocker:</strong> ${esc(h.blocker)}</div>
          <div><strong>Tried:</strong> ${esc(h.tried)}</div>
          <div><strong>Need:</strong> ${esc(h.need)}</div>
          <div style="margin-top:4px;color:var(--sw-fg-muted)">Resolve in Antigravity then resume via <code>dsh_send_message</code>.</div>
        `;
      } else if (run && run.status === 'INTERRUPTED') {
        helpBanner.className = 'interrupted-banner';
        helpBanner.innerHTML = `<strong>Interrupted</strong> — Host MCP server exited while active. Resume preserved session <code>${esc(run.dshSessionId)}</code> via <code>dsh_send_message</code> or delete run.`;
      } else {
        helpBanner.className = 'help-banner hidden';
        helpBanner.innerHTML = '';
      }
    }

    let filteredTraceItems = [];
    if (!state.groupOpen && !hideSummaryOnly) {
      activityEl.innerHTML = '';
    } else if (events.length === 0 && !run?.summary && !run?.error) {
      activityEl.innerHTML = `<div class="loading-caption" style="margin:12px 0;text-align:left">Waiting for DSH session events…</div>`;
    } else if (activityEvents.length === 0) {
      activityEl.innerHTML = '';
    } else {
      filteredTraceItems = displayTraceItems;
      if (filteredTraceItems.length === 0) {
        const which = state.traceFilter === 'edits' ? 'edits' : state.traceFilter === 'commands' ? 'commands' : 'trace steps';
        activityEl.innerHTML = `<div class="trace-empty">No ${which} recorded yet.</div>`;
      } else {
        activityEl.innerHTML = `<div class="timeline">${filteredTraceItems.map(renderTraceItem).join('')}</div>`;
      }
    }

    // Render assistant responses & errors cleanly outside the step rail
    const replyEl = $('detail-reply');
    const replyParts = [];
    for (const ev of assistantEvents) {
      const text = ev.detail || ev.title || '';
      if (text.trim()) {
        replyParts.push(`<div class="assistant-reply">${renderMarkdownProse(text)}</div>`);
      }
    }
    if (replyParts.length === 0 && run?.summary && run.status === 'COMPLETED') {
      replyParts.push(`<div class="assistant-reply">${renderMarkdownProse(run.summary)}</div>`);
    }
    if (run?.status === 'FAILED' && run.error) {
      replyParts.push(`<div class="error-callout">${esc(run.error)}</div>`);
    }
    if (replyParts.length > 0) {
      replyEl.innerHTML = replyParts.join('');
      replyEl.classList.remove('hidden');
    } else {
      replyEl.innerHTML = '';
      replyEl.classList.add('hidden');
    }

    const expandedThoughtsToLoad = [];
    const seenLoadIds = new Set();
    const pushDetailLoad = (ev) => {
      if (
        !ev ||
        !ev.hasDetail ||
        ev.detail ||
        state.detailsById.has(ev.id) ||
        state.loadingIds.has(ev.id) ||
        seenLoadIds.has(ev.id)
      ) {
        return;
      }
      seenLoadIds.add(ev.id);
      expandedThoughtsToLoad.push(ev);
    };
    const needsEditedFallbackDetail = (ev) => {
      if (!ev || ev.kind !== 'edited' || !state.expandedIds.has(ev.id)) return false;
      const d = state.diffsById.get(ev.id);
      return !d || d.error || !d.diff || !d.diff.trim();
    };
    const collectExpandedFromItems = (items) => {
      for (const item of items || []) {
        if (!item) continue;
        if (item.type === 'thought' && item.ev && isThoughtExpanded(item.ev)) {
          pushDetailLoad(item.ev);
        } else if (item.type === 'step' && item.ev && needsEditedFallbackDetail(item.ev)) {
          pushDetailLoad(item.ev);
        } else if (item.type === 'thought-group' && state.expandedThoughtGroups.has(item.id)) {
          for (const ev of item.events || []) {
            if (ev && isThoughtExpanded(ev)) pushDetailLoad(ev);
          }
        } else if (item.type === 'edit-group' && state.expandedEditGroups.has(item.id)) {
          for (const ev of item.events || []) {
            if (!ev) continue;
            if (ev.kind === 'thought' && isThoughtExpanded(ev)) pushDetailLoad(ev);
            else if (needsEditedFallbackDetail(ev)) pushDetailLoad(ev);
          }
        } else if (item.type === 'collapsed-middle' && state.traceShowAll) {
          collectExpandedFromItems(item.events);
        }
      }
    };
    collectExpandedFromItems(filteredTraceItems);
    if (expandedThoughtsToLoad.length > 0) {
      setTimeout(() => {
        void loadEventDetails(expandedThoughtsToLoad);
      }, 0);
    }
  }

  async function toggleEvent(ev) {
    if (!ev) return;
    if (ev.kind === 'analyzed' && ev.filePath) {
      if (isGlobReadEvent(ev)) return;
      openWorkspaceFile(ev.filePath);
      return;
    }
    if (ev.kind === 'thought') {
      const expanded = isThoughtExpanded(ev);
      if (expanded) {
        state.expandedThoughtIds.delete(ev.id);
        state.collapsedThoughtIds.add(ev.id);
        renderTimeline();
        return;
      }
      state.collapsedThoughtIds.delete(ev.id);
      state.expandedThoughtIds.add(ev.id);
      if (ev.hasDetail && !ev.detail && !state.detailsById.has(ev.id) && !state.loadingIds.has(ev.id)) {
        await loadEventDetails([ev]);
        return;
      }
      renderTimeline();
      return;
    }
    if (ev.kind === 'prompt') {
      const expanded = !state.collapsedThoughtIds.has(ev.id);
      if (expanded) {
        state.collapsedThoughtIds.add(ev.id);
        renderTimeline();
        return;
      }
      state.collapsedThoughtIds.delete(ev.id);
      if (ev.hasDetail && !ev.detail && !state.detailsById.has(ev.id) && !state.loadingIds.has(ev.id)) {
        await loadEventDetails([ev]);
        return;
      }
      renderTimeline();
      return;
    }
    if (!ev.hasDetail && ev.kind !== 'edited') return;

    if (state.expandedIds.has(ev.id)) {
      state.expandedIds.delete(ev.id);
      renderTimeline();
      return;
    }
    state.expandedIds.add(ev.id);
    if (ev.kind === 'edited') {
      const primaryPath = ev.filePath || ev.changedFiles?.[0]?.path || '';
      if (primaryPath && !state.diffsById.has(ev.id)) {
        state.loadingIds.add(ev.id);
        renderTimeline();
        try {
          const res = await getJson(
            `/api/diff?taskId=${encodeURIComponent(state.selectedTaskId)}&filePath=${encodeURIComponent(primaryPath)}&eventId=${encodeURIComponent(ev.id)}`,
          );
          state.diffsById.set(ev.id, res);
        } catch (err) {
          state.diffsById.set(ev.id, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      const d = state.diffsById.get(ev.id);
      const needsFallback = Boolean(ev.hasDetail) && (!d || d.error || !d.diff || !d.diff.trim());
      if (needsFallback && !state.detailsById.has(ev.id)) {
        state.loadingIds.add(ev.id);
        renderTimeline();
        try {
          const res = await getJson(
            `/api/event?taskId=${encodeURIComponent(state.selectedTaskId)}&eventId=${encodeURIComponent(ev.id)}`,
          );
          state.detailsById.set(ev.id, res.event?.detail || ev.subtitle || '(no additional detail)');
        } catch (err) {
          state.detailsById.set(ev.id, `Failed to load detail: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      state.loadingIds.delete(ev.id);
      renderTimeline();
      return;
    }
    if (ev.hasDetail && !state.detailsById.has(ev.id)) {
      state.loadingIds.add(ev.id);
      renderTimeline();
      try {
        const res = await getJson(
          `/api/event?taskId=${encodeURIComponent(state.selectedTaskId)}&eventId=${encodeURIComponent(ev.id)}`,
        );
        state.detailsById.set(ev.id, res.event?.detail || ev.subtitle || '(no additional detail)');
      } catch (err) {
        state.detailsById.set(ev.id, `Failed to load detail: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        state.loadingIds.delete(ev.id);
        renderTimeline();
      }
      return;
    }
    renderTimeline();
  }

  function openRun(taskId) {
    const run = state.runs.find((r) => r.taskId === taskId) || null;
    state.mode = 'detail';
    state.selectedTaskId = taskId;
    state.run = run;
    state.events = [];
    state.afterSeq = -1;
    state.timelineEtag = '';
    state.confirmKind = '';
    state.expandedIds.clear();
    state.collapsedThoughtIds.clear();
    state.expandedThoughtIds.clear();
    state.expandedExploreGroups.clear();
    state.traceFilter = 'all';
    state.traceShowAll = false;
    state.promptOpen = false;
    state.changedFilesOpen = true;
    state.changedFilesShowAll = false;
    state.expandedThoughtGroups.clear();
    state.expandedEditGroups.clear();
    state.expandedChangedPaths.clear();
    state.diffsByPath.clear();
    state.loadingPaths.clear();
    state.detailsById.clear();
    state.diffsById.clear();
    state.loadingIds.clear();
    renderHeaderAndTabs();
    renderTimeline();
    void poll(true);
  }

  function backToList() {
    state.mode = 'list';
    state.selectedTaskId = '';
    state.run = null;
    state.events = [];
    state.confirmKind = '';
    if (state.runs.length === 0 && !state.workspace) {
      setView('empty');
    } else {
      setView('board');
      renderHeaderAndTabs();
      renderOverviewTab();
      renderGraphTab();
      renderRunsList();
      renderMembersList();
      renderTasksList();
      renderBoardTab();
    }
    void poll(true);
  }

  let pollTimer;
  let pollController = null;
  let pollGen = 0;
  let errorStreak = 0;

  function stopPoll() {
    pollGen += 1;
    clearTimeout(pollTimer);
    if (pollController) {
      try { pollController.abort(); } catch {}
      pollController = null;
    }
  }

  async function poll(force = false, longPoll = false) {
    if (isHidden() && !force) {
      stopPoll();
      return;
    }

    const convNow = currentConv();
    if (convNow !== state.conversationId) {
      state.conversationId = convNow;
      state.graphBoardId = '';
      state.boardFromGraph = false;
      state.boardTabSaved = null;
      state.boardDataKey = '';
      state.runsEtag = '';
      state.selectMode = false;
      state.selectedTaskIds.clear();
      state.confirmKind = '';
      if (state.mode === 'detail') {
        state.mode = 'list';
        state.selectedTaskId = '';
        state.run = null;
        state.events = [];
      }
      force = true;
      longPoll = false;
    }

    if (force) {
      stopPoll();
      longPoll = false;
    } else if (pollController) {
      return;
    }

    const gen = ++pollGen;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    pollController = controller;
    const reqMode = state.mode;
    const reqTaskId = state.selectedTaskId;
    const reqConv = state.conversationId;
    const waitMs = longPoll ? LONG_POLL_MS : 0;
    let shouldContinueImmediately = false;

    try {
      if (reqMode === 'detail' && reqTaskId) {
        const qs = new URLSearchParams({
          taskId: reqTaskId,
          afterSeq: String(state.afterSeq),
          ...(state.timelineEtag && !force ? { etag: state.timelineEtag } : {}),
          ...(waitMs > 0 ? { waitMs: String(waitMs) } : {}),
        });
        const res = await getJson(`/api/timeline?${qs.toString()}`, controller?.signal);
        if (gen !== pollGen || state.mode !== reqMode || state.selectedTaskId !== reqTaskId || state.conversationId !== reqConv) return;
        $('live').classList.remove('stale');
        errorStreak = 0;
        if (!res.unchanged) {
          state.timelineEtag = res.etag || '';
          applyConversationWidth(res.conversationWidth);
          if (res.run) state.run = res.run;
          const incoming = Array.isArray(res.events) ? res.events : [];
          if (incoming.length > 0) {
            const seen = new Set(state.events.map((e) => e.id));
            for (const item of incoming) {
              if (!seen.has(item.id)) state.events.push(item);
            }
            state.afterSeq = state.events[state.events.length - 1].seq;
          }
          setView('board');
          renderHeaderAndTabs();
          renderTimeline();
        }
        shouldContinueImmediately = true;
      } else {
        const boardFlowActive =
          (state.activeTab === 'board' && Boolean(state.selectedBoardId)) ||
          (state.activeTab === 'graph' && state.graphView === 'board');
        const qs = new URLSearchParams({
          ...(reqConv ? { conversationId: reqConv } : {}),
          ...(state.workspace ? { cwd: state.workspace } : {}),
          ...(state.runsEtag && !force ? { etag: state.runsEtag } : {}),
          ...(waitMs > 0 && !boardFlowActive ? { waitMs: String(waitMs) } : {}),
        });
        const res = await getJson(`/api/runs?${qs.toString()}`, controller?.signal);
        if (gen !== pollGen || state.mode !== reqMode || state.conversationId !== reqConv) return;
        $('live').classList.remove('stale');
        errorStreak = 0;
        if (!res.unchanged) {
          state.runsEtag = res.etag || '';
          applyConversationWidth(res.conversationWidth);
          state.scope = res.scope === 'session' ? 'session' : 'global';
          state.conversationTitle = res.conversationTitle || '';
          state.sessionLocked = Boolean(res.sessionLocked);
          state.totalGlobalRuns = typeof res.totalGlobalRuns === 'number' ? res.totalGlobalRuns : 0;
          state.runs = Array.isArray(res.runs) ? res.runs : [];
          state.members = Array.isArray(res.members) ? res.members : [];
          state.teamTasks = Array.isArray(res.teamTasks) ? res.teamTasks : [];
          state.boards = Array.isArray(res.boards) ? res.boards : [];
          state.workspaces = Array.isArray(res.workspaces) ? res.workspaces : [];
          state.sessionPlan = res.sessionPlan || null;
          state.planSig = res.planSig || '';
          state.projects = Array.isArray(res.projects) ? res.projects : [];
          state.sessions = Array.isArray(res.sessions) ? res.sessions : [];

          if (!state.tabChosen) {
            if (Boolean(state.sessionPlan) || state.runs.length >= 2) {
              state.activeTab = 'overview';
              state.tabChosen = true;
            } else {
              state.activeTab = 'runs';
            }
          }

          if (state.boards.length === 0) {
            state.selectedBoardId = '';
            state.graphBoardId = '';
            state.boardFromGraph = false;
            state.boardTabSaved = null;
            state.boardData = null;
            state.boardDataKey = '';
            state.boardEtag = '';
            state.boardLastSeq = 0;
          } else {
            if (state.graphBoardId && !state.boards.some((b) => b.boardId === state.graphBoardId)) {
              state.graphBoardId = '';
            }
            if (state.selectedBoardId && !state.boards.some((b) => b.boardId === state.selectedBoardId)) {
              state.selectedBoardId = state.scope === 'session' ? state.boards[0].boardId : '';
              state.boardChannel = '';
              state.boardEtag = '';
              state.boardData = null;
              state.boardDataKey = '';
              state.boardLastSeq = 0;
            } else if (!state.selectedBoardId && state.scope === 'session' && !state.boardFromGraph) {
              state.selectedBoardId = state.boards[0].boardId;
              state.boardChannel = '';
              state.boardEtag = '';
              state.boardData = null;
              state.boardDataKey = '';
              state.boardLastSeq = 0;
            }
          }

          const validIds = new Set(state.runs.map((r) => r.taskId));
          for (const id of [...state.selectedTaskIds]) {
            if (!validIds.has(id)) state.selectedTaskIds.delete(id);
          }

          setView('board');
          renderWorkspaces();
          renderHeaderAndTabs();
          renderOverviewTab();
          renderGraphTab();
          renderRunsList();
          renderMembersList();
          renderTasksList();
          renderBoardTab();
          const lockChanged = state.lastSessionLocked !== state.sessionLocked;
          if (state.activeTab !== 'models' || lockChanged) {
            renderModelsTab();
          }
          const suppressModelReload =
            pendingModelsSave ||
            modelsSaveInFlight ||
            (Date.now() < modelsEchoSuppressUntil && !lockChanged);
          if (
            !suppressModelReload &&
            (!state.sessionModels ||
              state.modelsLoadedForConv !== state.conversationId ||
              (res.policySig && res.policySig !== state.lastPolicySig) ||
              lockChanged)
          ) {
            void loadModels(false);
          }
          state.lastPolicySig = res.policySig || '';
          state.lastSessionLocked = state.sessionLocked;
        }

        const pollTarget = DshBoardTreeLogic.resolveBoardPollTarget(state);
        if (pollTarget.wantBoardData && pollTarget.targetBoardId) {
          if (pollTarget.cacheKey !== state.boardDataKey) {
            state.boardEtag = '';
          }
          const bqs = new URLSearchParams({
            boardId: pollTarget.targetBoardId,
            ...(pollTarget.channel ? { channel: pollTarget.channel } : {}),
            ...(state.boardEtag && !force ? { etag: state.boardEtag } : {}),
            ...(waitMs > 0 ? { waitMs: String(waitMs) } : {}),
          });
          const bRes = await getJson(`/api/board?${bqs.toString()}`, controller?.signal);
          if (gen !== pollGen || state.mode !== reqMode || state.conversationId !== reqConv) return;
          if (!bRes.unchanged) {
            state.boardEtag = bRes.etag || '';
            state.boardData = bRes;
            state.boardDataKey = pollTarget.cacheKey;
            renderBoardTab();
            if (state.activeTab === 'graph') renderGraphTab();
          }
        }
        shouldContinueImmediately = true;
      }
    } catch (err) {
      if (gen !== pollGen || err?.name === 'AbortError') return;
      $('live')?.classList.add('stale');
      errorStreak = Math.min(errorStreak + 1, BACKOFF_MS.length);
      const delay = BACKOFF_MS[errorStreak - 1] || 5000;
      clearTimeout(pollTimer);
      pollTimer = setTimeout(() => {
        if (!isHidden()) void poll(false, true);
      }, delay);
    } finally {
      if (pollController === controller) {
        pollController = null;
      }
      if (shouldContinueImmediately && gen === pollGen && !isHidden()) {
        clearTimeout(pollTimer);
        pollTimer = setTimeout(() => {
          if (!isHidden()) void poll(false, true);
        }, 0);
      }
    }
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (isHidden()) {
      stopPoll();
      return;
    }
    if (!pollController) {
      void poll(false, true);
    }
  }

  $('tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab[data-tab]');
    if (!btn || btn.classList.contains('hidden')) return;
    if (state.activeTab === 'models' && btn.dataset.tab !== 'models') {
      void flushSessionModelSave();
      state.modelsProviderOrder = [];
    }
    const restored = restoreBoardTabFromGraph();
    state.activeTab = btn.dataset.tab;
    state.tabChosen = true;
    renderHeaderAndTabs();
    if (state.activeTab === 'overview') renderOverviewTab();
    if (state.activeTab === 'graph') renderGraphTab();
    if (state.activeTab === 'board') {
      if (restored) renderBoardTab();
      void poll(true);
    }
    if (state.activeTab === 'graph' && state.graphView === 'board') void poll(true);
    if (state.activeTab === 'models') void loadModels(false);
  });

  $('tabs').addEventListener('keydown', (e) => {
    const tabs = [...document.querySelectorAll('#tabs .tab')].filter((t) => !t.classList.contains('hidden'));
    const idx = tabs.findIndex((t) => t.dataset.tab === state.activeTab);
    if (idx < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    tabs[next].focus();
    if (state.activeTab === 'models' && tabs[next].dataset.tab !== 'models') {
      void flushSessionModelSave();
      state.modelsProviderOrder = [];
    }
    const restored = restoreBoardTabFromGraph();
    state.activeTab = tabs[next].dataset.tab;
    state.tabChosen = true;
    renderHeaderAndTabs();
    if (state.activeTab === 'overview') renderOverviewTab();
    if (state.activeTab === 'graph') renderGraphTab();
    if (state.activeTab === 'board') {
      if (restored) renderBoardTab();
      void poll(true);
    }
    if (state.activeTab === 'graph' && state.graphView === 'board') void poll(true);
    if (state.activeTab === 'models') void loadModels(false);
  });

  $('f-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderRunsList();
  });

  $('f-toggle').addEventListener('click', () => {
    const open = $('filters').classList.toggle('hidden');
    $('f-toggle').setAttribute('aria-expanded', open ? 'false' : 'true');
  });

  $('f-status').addEventListener('change', (e) => {
    state.statusFilter = e.target.value;
    renderWorkspaces();
    renderRunsList();
  });

  $('f-workspace').addEventListener('change', (e) => {
    state.workspace = e.target.value;
    state.runsEtag = '';
    renderWorkspaces();
    void poll(true);
  });

  $('runs-list').addEventListener('click', (e) => {
    const projHead = e.target.closest('[data-toggle-project]');
    if (projHead) {
      const pid = projHead.dataset.toggleProject;
      if (pid) {
        if (state.collapsedProjects.has(pid)) state.collapsedProjects.delete(pid);
        else state.collapsedProjects.add(pid);
        renderRunsList();
      }
      return;
    }
    const sessHead = e.target.closest('[data-toggle-session]');
    if (sessHead) {
      const sid = sessHead.dataset.toggleSession;
      if (sid) {
        if (state.collapsedSessions.has(sid)) state.collapsedSessions.delete(sid);
        else state.collapsedSessions.add(sid);
        renderRunsList();
      }
      return;
    }
    const check = e.target.closest('input[data-check-task]');
    if (check) {
      e.stopPropagation();
      const id = check.dataset.checkTask;
      if (id) {
        if (check.checked) state.selectedTaskIds.add(id);
        else state.selectedTaskIds.delete(id);
        renderRunsList();
      }
      return;
    }
    const row = e.target.closest('.run-row[data-task-id]');
    if (!row) return;
    const taskId = row.dataset.taskId;
    if (!taskId) return;
    if (state.selectMode) {
      const run = state.runs.find((r) => r.taskId === taskId);
      if (run && !isActiveStatus(run.status)) {
        if (state.selectedTaskIds.has(taskId)) state.selectedTaskIds.delete(taskId);
        else state.selectedTaskIds.add(taskId);
        renderRunsList();
      }
      return;
    }
    openRun(taskId);
  });

  $('runs-list').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const row = e.target.closest('.run-row[data-task-id]');
      if (!row) return;
      e.preventDefault();
      const taskId = row.dataset.taskId;
      if (!taskId) return;
      if (state.selectMode) {
        const run = state.runs.find((r) => r.taskId === taskId);
        if (run && !isActiveStatus(run.status)) {
          if (state.selectedTaskIds.has(taskId)) state.selectedTaskIds.delete(taskId);
          else state.selectedTaskIds.add(taskId);
          renderRunsList();
        }
      } else {
        openRun(taskId);
      }
    }
  });

  const bindListClick = (el) => {
    el.addEventListener('click', (e) => {
      const row = e.target.closest('.run-row[data-task-id], .mem-row[data-task-id]');
      if (row) openRun(row.dataset.taskId);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const row = e.target.closest('.run-row[data-task-id], .mem-row[data-task-id]');
        if (row) {
          e.preventDefault();
          openRun(row.dataset.taskId);
        }
      }
    });
  };
  bindListClick($('members-list'));
  $('members-list')?.addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-toggle-retired]');
    if (!toggle) return;
    const activeCount = aggregateMembers().filter((m) => isActiveMemberEntry(m)).length;
    const current =
      state.retiredMembersOpen === null ? activeCount === 0 : Boolean(state.retiredMembersOpen);
    state.retiredMembersOpen = !current;
    renderMembersList();
  });
  bindListClick($('tasks-list'));

  $('overview-panel')?.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-open-tab]');
    if (tabBtn) {
      const tab = tabBtn.dataset.openTab;
      if (['overview', 'runs', 'members', 'graph', 'models', 'tasks', 'board'].includes(tab)) {
        if (state.activeTab === 'models' && tab !== 'models') state.modelsProviderOrder = [];
        state.activeTab = tab;
        state.tabChosen = true;
        renderHeaderAndTabs();
        if (tab === 'graph') renderGraphTab();
        if (tab === 'board') void poll(true);
        if (tab === 'graph' && state.graphView === 'board') void poll(true);
        if (tab === 'models') void loadModels(false);
      }
      return;
    }
    const progBtn = e.target.closest('[data-toggle-prog]');
    if (progBtn) {
      state.overviewProgOpen = !state.overviewProgOpen;
      renderOverviewTab();
      return;
    }
    const threadHead = e.target.closest('[data-toggle-thread]');
    if (threadHead) {
      const id = threadHead.dataset.toggleThread;
      if (id) {
        if (state.expandedThreads.has(id)) state.expandedThreads.delete(id);
        else state.expandedThreads.add(id);
        renderOverviewTab();
      }
      return;
    }
    const card = e.target.closest('[data-task-id]');
    if (card) {
      const taskId = card.dataset.taskId;
      if (taskId) openRun(taskId);
    }
  });
  $('overview-panel')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.ov-th-task-row[data-task-id]');
    if (!row) return;
    e.preventDefault();
    if (row.dataset.taskId) openRun(row.dataset.taskId);
  });

  $('graph-controls')?.addEventListener('click', (e) => {
    const scopeBtn = e.target.closest('[data-gscope]');
    if (scopeBtn) {
      const scope = scopeBtn.dataset.gscope === 'all' ? 'all' : 'latest';
      if (state.graphScope === scope) return;
      state.graphScope = scope;
      if (state.graphView !== 'board') renderGraphTab();
      return;
    }
    const hideBtn = e.target.closest('[data-ghide-failed]');
    if (hideBtn) {
      state.graphHideFailed = !state.graphHideFailed;
      if (state.graphView !== 'board') renderGraphTab();
      return;
    }
    const btn = e.target.closest('[data-gview]');
    if (!btn || btn.disabled) return;
    const rawView = btn.dataset.gview;
    const view = rawView === 'board' ? 'board' : rawView === 'lineage' ? 'lineage' : 'sonar';
    if (state.graphView === view) return;
    state.graphView = view;
    renderGraphTab();
    if (view === 'board' && state.boards.length > 0) void poll(true);
  });

  $('graph-controls')?.addEventListener('change', (e) => {
    const sel = e.target.closest?.('[data-graph-board-select]');
    if (!sel) return;
    state.graphBoardId = sel.value || '';
    state.boardEtag = '';
    state.boardData = null;
    state.boardDataKey = '';
    state.boardLastSeq = 0;
    state.pendingBoardJump = 0;
    state.boardGraphZoom = 1;
    state.boardGraphPanX = 0;
    state.boardGraphPanY = 0;
    renderGraphTab();
    void poll(true);
  });

  $('graph-panel')?.addEventListener('click', (e) => {
    if (sonarSuppressClick) {
      sonarSuppressClick = false;
      return;
    }
    const switchAllBtn = e.target.closest?.('[data-sonar-switch-all]');
    if (switchAllBtn) {
      state.graphScope = 'all';
      state.sonarZoom = 1;
      state.sonarPanX = 0;
      state.sonarPanY = 0;
      state.sonarLod = DshSonarLogic.getSonarLod(1);
      renderGraphTab();
      return;
    }
    const zoomBtn = e.target.closest?.('[data-sonar-zoom]');
    if (zoomBtn) {
      const stage = zoomBtn.closest?.('.graph-canvas-stage') || getGraphStageEl();
      const kind = stage?.dataset?.graphKind || state.graphView || 'sonar';
      const vp = getGraphViewport(kind);
      const action = zoomBtn.dataset.sonarZoom;
      if (action === 'in') setGraphZoom(vp.zoom * 1.12, { stage });
      else if (action === 'out') setGraphZoom(vp.zoom / 1.12, { stage });
      else if (action === 'reset') applyGraphViewState(1, vp.panX, vp.panY, stage);
      else if (action === 'fit') applyGraphViewState(1, 0, 0, stage);
      return;
    }
    const expandBtn = e.target.closest?.('[data-sonar-expand-archive]');
    if (expandBtn) {
      state.sonarExpandArchive = !state.sonarExpandArchive;
      if (state.sonarExpandArchive && state.sonarSelectedPodId === 'overflow:archive') {
        state.sonarSelectedPodId = '';
      }
      renderGraphTab();
      return;
    }
    const closeBtn = e.target.closest?.('[data-close-inspector]');
    if (closeBtn) {
      selectSonarPodInPlace('');
      return;
    }
    const bossEl = e.target.closest?.('[data-boss-hub]');
    if (bossEl) {
      const nextId =
        state.sonarSelectedPodId === DshSonarLogic.BOSS_NODE_ID ? '' : DshSonarLogic.BOSS_NODE_ID;
      selectSonarPodInPlace(nextId);
      return;
    }
    const podEl = e.target.closest?.('[data-pod-id]');
    if (podEl) {
      const podId = podEl.dataset.podId || '';
      if (podId) selectSonarPodInPlace(podId);
      return;
    }
    const jumpPill = e.target.closest?.('[data-board-jump-seq]');
    if (jumpPill) {
      const seq = Number(jumpPill.dataset.boardJumpSeq);
      enterBoardFromGraph({ boardId: activeGraphBoardId(), author: '', jumpSeq: seq });
      return;
    }
    const openBoardEl = e.target.closest?.('[data-board-open]');
    if (openBoardEl) {
      const bid = openBoardEl.dataset.boardOpen || activeGraphBoardId();
      enterBoardFromGraph({ boardId: bid, author: '' });
      return;
    }
    const authorNode = e.target.closest('[data-board-author]');
    if (authorNode) {
      enterBoardFromGraph({
        boardId: activeGraphBoardId(),
        author: authorNode.dataset.boardAuthor || '',
      });
      return;
    }
    const node = e.target.closest('[data-task-id]');
    if (node) {
      const taskId = node.dataset.taskId;
      if (taskId) openRun(taskId);
      return;
    }
    const tabJump = e.target.closest('[data-open-tab]');
    if (tabJump) {
      const tab = tabJump.dataset.openTab;
      if (['overview', 'runs', 'members', 'graph', 'models', 'tasks', 'board'].includes(tab)) {
        if (state.activeTab === 'models' && tab !== 'models') state.modelsProviderOrder = [];
        const restored = restoreBoardTabFromGraph();
        state.activeTab = tab;
        state.tabChosen = true;
        renderHeaderAndTabs();
        if (tab === 'board') {
          if (restored) renderBoardTab();
          void poll(true);
        }
        if (tab === 'models') void loadModels(false);
      }
      return;
    }
    if (
      state.sonarSelectedPodId &&
      e.target.closest?.('.graph-canvas-stage') &&
      !e.target.closest?.(
        '.sonar-inspector-slot, .sonar-zoom-bar, .sonar-wave-hint, [data-pod-id], [data-boss-hub], [data-task-id], [data-board-author], [data-board-jump-seq], [data-board-open]',
      )
    ) {
      selectSonarPodInPlace('');
    }
  });

  $('graph-panel')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const node = e.target.closest('[data-board-author], [data-board-jump-seq], [data-board-open], [data-task-id], [data-open-tab], [data-pod-id], [data-boss-hub]');
    if (!node) return;
    e.preventDefault();
    node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  $('graph-panel')?.addEventListener(
    'wheel',
    (e) => {
      if (e.target.closest?.('.sonar-inspector-slot')) return;
      const stage = e.target.closest?.('.graph-canvas-stage');
      if (!stage) return;
      const svg = stage.querySelector('.graph-canvas-svg');
      if (!svg) return;
      const base = getGraphBaseVb(stage);
      if (!base) return;
      const kind = stage.dataset.graphKind || state.graphView || 'sonar';
      const vp = getGraphViewport(kind);
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const fx = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
      const fy = Math.max(0, Math.min(1, (e.clientY - rect.top) / (rect.height || 1)));
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextZoom = DshSonarLogic.clampSonarZoom(vp.zoom * factor);
      setGraphZoom(nextZoom, { fx, fy, base, stage });
    },
    { passive: false },
  );

  $('graph-panel')?.addEventListener('mousedown', (e) => {
    if (e.target.closest?.('.sonar-inspector-slot')) return;
    if (
      e.button === 1 &&
      e.target.closest?.('.graph-canvas-stage') &&
      !e.target.closest?.('.sonar-zoom-bar, .sonar-wave-hint')
    ) {
      e.preventDefault();
    }
  });

  $('graph-panel')?.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest?.('[data-insp-resize]');
    if (handle) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const card = handle.closest('.sonar-inspector');
      const stage = handle.closest('.graph-canvas-stage');
      if (!card || !stage) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = card.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      inspResizeState = {
        pointerId: e.pointerId,
        startY: e.clientY,
        startH: Math.round(rect.height) || 248,
        stageH: Math.round(stageRect.height) || 540,
        card,
        handle,
      };
      card.classList.add('is-resizing');
      try {
        handle.setPointerCapture?.(e.pointerId);
      } catch {}
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    if (e.target.closest?.('.sonar-inspector-slot')) return;
    if (e.button === 1) e.preventDefault();
    const stage = e.target.closest?.('.graph-canvas-stage');
    if (!stage) return;
    if (e.target.closest?.('.sonar-zoom-bar, .sonar-wave-hint')) return;
    const svg = stage.querySelector('.graph-canvas-svg');
    const base = getGraphBaseVb(stage);
    if (!svg || !base) return;
    const kind = stage.dataset.graphKind || state.graphView || 'sonar';
    const vp = getGraphViewport(kind);
    const bounds = getGraphPanBounds(kind, base);
    const zoom = DshSonarLogic.clampSonarZoom(vp.zoom);
    sonarDragState = {
      pointerId: e.pointerId,
      view: kind,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: DshSonarLogic.clampSonarPan(vp.panX, bounds.x),
      startPanY: DshSonarLogic.clampSonarPan(vp.panY, bounds.y),
      moved: false,
      canPan: true,
      stage,
      svg,
      base,
      zoom,
    };
  });

  $('graph-panel')?.addEventListener('auxclick', (e) => {
    if (e.target.closest?.('.sonar-inspector-slot')) return;
    if (e.button === 1 && e.target.closest?.('.graph-canvas-stage')) {
      e.preventDefault();
    }
  });

  $('graph-panel')?.addEventListener('pointermove', (e) => {
    const drag = sonarDragState;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      if (!drag.canPan) return;
      drag.moved = true;
      drag.stage.classList.add('is-panning');
      try {
        drag.stage.setPointerCapture?.(drag.pointerId);
      } catch {}
    }
    if (!drag.canPan) return;
    const vbWidth = drag.base.width / drag.zoom;
    const vbHeight = drag.base.height / drag.zoom;
    const rect = drag.svg.getBoundingClientRect();
    const worldPerPx = Math.max(vbWidth / (rect.width || 1), vbHeight / (rect.height || 1));
    setGraphViewportFields(
      drag.view,
      drag.zoom,
      drag.startPanX - dx * worldPerPx,
      drag.startPanY - dy * worldPerPx,
      drag.base,
    );
    updateGraphViewBoxDom(drag.stage);
  });

  const endSonarDrag = (e) => {
    const drag = sonarDragState;
    if (!drag) return;
    if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
    sonarDragState = null;
    try {
      drag.stage.classList.remove('is-panning');
    } catch {}
    if (drag.moved) {
      sonarSuppressClick = true;
      setTimeout(() => {
        sonarSuppressClick = false;
      }, 80);
    }
    try {
      drag.stage.releasePointerCapture?.(drag.pointerId);
    } catch {}
  };
  $('graph-panel')?.addEventListener('pointerup', endSonarDrag);
  $('graph-panel')?.addEventListener('pointercancel', endSonarDrag);
  window.addEventListener('pointerup', endSonarDrag);
  window.addEventListener('pointercancel', endSonarDrag);

  const moveInspResize = (e) => {
    const rz = inspResizeState;
    if (!rz || e.pointerId !== rz.pointerId) return;
    const deltaY = rz.startY - e.clientY;
    const nextH = DshSonarLogic.clampInspectorHeight(rz.startH + deltaY, rz.stageH);
    state.inspectorHeight = nextH;
    rz.card.style.setProperty('--insp-max-h', `${nextH}px`);
  };
  const endInspResize = (e) => {
    const rz = inspResizeState;
    if (!rz) return;
    if (e && e.pointerId !== undefined && e.pointerId !== rz.pointerId) return;
    inspResizeState = null;
    try {
      rz.card.classList.remove('is-resizing');
      rz.handle.releasePointerCapture?.(rz.pointerId);
    } catch {}
  };
  window.addEventListener('pointermove', moveInspResize);
  $('graph-panel')?.addEventListener('pointerup', endInspResize);
  $('graph-panel')?.addEventListener('pointercancel', endInspResize);
  window.addEventListener('pointerup', endInspResize);
  window.addEventListener('pointercancel', endInspResize);

  $('graph-panel')?.addEventListener('dblclick', (e) => {
    const handle = e.target.closest?.('[data-insp-resize]');
    if (handle) {
      e.preventDefault();
      e.stopPropagation();
      const card = handle.closest('.sonar-inspector');
      const stage = handle.closest('.graph-canvas-stage');
      if (!card || !stage) return;
      const stageH = Math.round(stage.getBoundingClientRect().height) || 540;
      const halfH = DshSonarLogic.clampInspectorHeight(9999, stageH);
      if (state.inspectorHeight > 0 && state.inspectorHeight >= halfH - 8) {
        state.inspectorHeight = 0;
        card.style.removeProperty('--insp-max-h');
      } else {
        state.inspectorHeight = halfH;
        card.style.setProperty('--insp-max-h', `${halfH}px`);
      }
      return;
    }
    if (e.target.closest?.('.sonar-inspector-slot')) return;
    const stage = e.target.closest?.('.graph-canvas-stage');
    if (!stage) return;
    if (e.target.closest?.('.sonar-zoom-bar')) return;
    const kind = stage.dataset.graphKind || state.graphView || 'sonar';
    if (e.target.closest?.('[data-boss-hub]')) {
      applyGraphViewState(1, 0, 0, stage);
      return;
    }
    if (kind === 'sonar') {
      const podEl = e.target.closest?.('[data-pod-id]');
      if (podEl) {
        const podId = podEl.dataset.podId || '';
        const node =
          podId && sonarLastLayout && Array.isArray(sonarLastLayout.nodes)
            ? sonarLastLayout.nodes.find((n) => n.id === podId) || null
            : null;
        if (!node) return;
        state.sonarSelectedPodId = podId;
        state.sonarZoom = 1.75;
        state.sonarPanX = clampSonarPan(node.x);
        state.sonarPanY = clampSonarPan(node.y);
        state.sonarLod = DshSonarLogic.getSonarLod(1.75);
        renderGraphTab();
        return;
      }
    }
    applyGraphViewState(1, 0, 0, stage);
  });

  $('board-toolbar')?.addEventListener('input', (e) => {
    if (e.target?.id === 'b-search') {
      state.boardFromGraph = false;
      state.boardTabSaved = null;
      state.boardSearch = e.target.value;
      renderBoardTab();
    } else if (e.target?.id === 'b-dir-search') {
      state.boardDirSearch = e.target.value;
      renderBoardTab();
    }
  });
  $('board-toolbar')?.addEventListener('change', (e) => {
    const id = e.target?.id;
    if (id === 'b-author') {
      state.boardFromGraph = false;
      state.boardTabSaved = null;
      state.boardAuthor = e.target.value;
      renderBoardTab();
    } else if (id === 'b-channel') {
      state.boardFromGraph = false;
      state.boardTabSaved = null;
      state.boardChannel = e.target.value;
      state.boardEtag = '';
      state.boardDataKey = '';
      state.boardLastSeq = 0;
      void poll(true);
    } else if (id === 'b-select') {
      state.boardFromGraph = false;
      state.boardTabSaved = null;
      state.selectedBoardId = e.target.value;
      state.boardChannel = '';
      state.boardAuthor = '';
      state.boardSearch = '';
      state.boardEtag = '';
      state.boardData = null;
      state.boardDataKey = '';
      state.boardLastSeq = 0;
      state.pendingBoardJump = 0;
      void poll(true);
    }
  });
  $('board-toolbar')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-back-board-list]')) {
      state.boardFromGraph = false;
      state.boardTabSaved = null;
      state.selectedBoardId = '';
      state.boardChannel = '';
      state.boardAuthor = '';
      state.boardSearch = '';
      state.boardEtag = '';
      state.boardData = null;
      state.boardDataKey = '';
      state.boardLastSeq = 0;
      state.pendingBoardJump = 0;
      renderBoardTab();
      return;
    }
    const follow = e.target.closest('#b-follow');
    if (!follow) return;
    state.boardFollow = !state.boardFollow;
    updateBoardFollowUi();
    if (state.boardFollow) scrollBoardToBottom(true);
  });
  $('board-feed')?.addEventListener('click', (e) => {
    const projHead = e.target.closest('[data-toggle-project]');
    if (projHead) {
      const pid = projHead.dataset.toggleProject;
      if (pid) {
        if (state.collapsedProjects.has(pid)) state.collapsedProjects.delete(pid);
        else state.collapsedProjects.add(pid);
        renderBoardTab();
      }
      return;
    }
    const sessHead = e.target.closest('[data-toggle-session]');
    if (sessHead) {
      const sid = sessHead.dataset.toggleSession;
      if (sid) {
        if (state.collapsedSessions.has(sid)) state.collapsedSessions.delete(sid);
        else state.collapsedSessions.add(sid);
        renderBoardTab();
      }
      return;
    }
    const openBoard = e.target.closest('[data-open-board]');
    if (openBoard) {
      const bid = openBoard.dataset.openBoard;
      if (bid) {
        state.boardFromGraph = false;
        state.boardTabSaved = null;
        state.selectedBoardId = bid;
        state.boardChannel = '';
        state.boardAuthor = '';
        state.boardSearch = '';
        state.boardEtag = '';
        state.boardData = null;
        state.boardDataKey = '';
        state.boardLastSeq = 0;
        state.pendingBoardJump = 0;
        renderBoardTab();
        void poll(true);
      }
      return;
    }
    const fileLink = e.target.closest('[data-open-file]');
    if (fileLink) {
      e.preventDefault();
      e.stopPropagation();
      openWorkspaceFile(fileLink.dataset.openFile, fileLink.dataset.fileUri || undefined);
      return;
    }
    const jump = e.target.closest('.seq-ref[data-jump-seq]');
    if (jump) {
      jumpToBoardSeq(Number(jump.dataset.jumpSeq));
      return;
    }
    const more = e.target.closest('[data-toggle-board-seq]');
    if (more) {
      const seq = Number(more.dataset.toggleBoardSeq);
      if (Number.isFinite(seq)) {
        if (state.expandedBoardSeqs.has(seq)) state.expandedBoardSeqs.delete(seq);
        else state.expandedBoardSeqs.add(seq);
        renderBoardTab();
      }
      return;
    }
    if (e.target.closest('#clear-board-filters-btn')) {
      state.boardFromGraph = false;
      state.boardTabSaved = null;
      state.boardSearch = '';
      state.boardAuthor = '';
      if (state.boardChannel) {
        state.boardChannel = '';
        state.boardEtag = '';
        state.boardDataKey = '';
        state.boardLastSeq = 0;
        renderBoardTab();
        void poll(true);
      } else {
        renderBoardTab();
      }
    }
  });
  $('btn-board-latest')?.addEventListener('click', () => {
    state.boardFollow = true;
    updateBoardFollowUi();
    scrollBoardToBottom(true);
  });
  window.addEventListener(
    'scroll',
    () => {
      if (state.mode !== 'list' || state.activeTab !== 'board') return;
      if (Date.now() < boardFollowGuardUntil) return;
      if (state.boardFollow && !isNearBoardBottom()) {
        state.boardFollow = false;
        updateBoardFollowUi();
      }
    },
    { passive: true },
  );

  $('btn-back').addEventListener('click', backToList);
  $('btn-model-cfg')?.addEventListener('click', () => {
    if (state.activeTab === 'models') {
      void flushSessionModelSave();
      state.modelsProviderOrder = [];
    }
    state.activeTab = state.activeTab === 'models' ? 'runs' : 'models';
    state.tabChosen = true;
    renderHeaderAndTabs();
    if (state.activeTab === 'models') void loadModels(false);
  });
  const runtimeButton = $('btn-runtime-check');
  if (runtimeButton) {
    if (runtimeZh) {
      $('runtime-title').textContent = 'DSH 运行环境';
      $('runtime-status').textContent = '尚未检测 SDK';
      runtimeButton.textContent = '检测 SDK';
    }
    runtimeButton.title = runtimeZh
      ? '使用侧边栏的环境检测本机 SDK，不向模型发送请求'
      : 'Check the local SDK in the sidecar environment without sending a model request';
    runtimeButton.addEventListener('click', checkRuntime);
  }
  $('models-panel')?.addEventListener('input', (e) => {
    if (e.target?.id === 'm-search') {
      state.modelsSearch = e.target.value;
      renderModelsTab();
    }
  });
  $('models-panel')?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-models-checked-only')) {
      state.modelsCheckedOnly = !state.modelsCheckedOnly;
      renderModelsTab();
      return;
    }
    if (e.target.closest('#btn-models-refresh')) {
      void flushSessionModelSave().then(() => loadModels(true));
      return;
    }
    if (e.target.closest('#btn-models-retry')) {
      void flushSessionModelSave().then(() => loadModels(true));
      return;
    }
    if (e.target.closest('#btn-models-save-global')) {
      const sm = state.sessionModels;
      const entries = (sm?.policy?.models || []).map((m) => ({ ...m }));
      const defKey = sm?.policy?.defaultModelKey || entries[0]?.modelKey;
      queueSessionModelSave(entries, defKey, { immediate: true, saveAsGlobalDefault: true });
      return;
    }
    const starBtn = e.target.closest('[data-default-model]');
    if (starBtn) {
      const targetKey = starBtn.dataset.defaultModel;
      const sm = state.sessionModels;
      const entries = (sm?.policy?.models || []).map((m) => ({ ...m }));
      if (targetKey && entries.some((m) => m.modelKey === targetKey)) {
        queueSessionModelSave(entries, targetKey, { anchorModelKey: targetKey });
      }
    }
  });
  $('models-panel')?.addEventListener('change', (e) => {
    const toggle = e.target.closest('input[data-toggle-model]');
    if (toggle) {
      const key = toggle.dataset.toggleModel;
      const sm = state.sessionModels;
      const currentEntries = (sm?.policy?.models || []).map((m) => ({ ...m }));
      const allModels = sm?.models || [];
      const spec = allModels.find((m) => m.modelKey === key);
      if (!key || !spec) return;
      if (toggle.checked) {
        if (!currentEntries.some((m) => m.modelKey === key)) {
          currentEntries.push({
            modelKey: spec.modelKey,
            provider: spec.provider,
            model: spec.id,
            ...(spec.supportsReasoning && spec.reasoning?.defaultEffort
              ? { reasoningEffort: spec.reasoning.defaultEffort }
              : { reasoningEffort: 'off' }),
          });
        }
        const defKey = sm?.policy?.defaultModelKey || key;
        queueSessionModelSave(currentEntries, defKey, { anchorModelKey: key });
      } else {
        const nextEntries = currentEntries.filter((m) => m.modelKey !== key);
        if (nextEntries.length === 0) {
          toggle.checked = true;
          showToast('至少保留 1 个可用模型');
          return;
        }
        const nextDef =
          sm?.policy?.defaultModelKey && nextEntries.some((m) => m.modelKey === sm.policy.defaultModelKey)
            ? sm.policy.defaultModelKey
            : nextEntries[0].modelKey;
        queueSessionModelSave(nextEntries, nextDef, { anchorModelKey: key, uncheckedKey: key });
      }
      return;
    }
    const effortSel = e.target.closest('select[data-effort-model]');
    if (effortSel) {
      const key = effortSel.dataset.effortModel;
      const sm = state.sessionModels;
      const currentEntries = (sm?.policy?.models || []).map((m) =>
        m.modelKey === key ? { ...m, reasoningEffort: effortSel.value } : { ...m },
      );
      const defKey = sm?.policy?.defaultModelKey || currentEntries[0]?.modelKey;
      queueSessionModelSave(currentEntries, defKey, { anchorModelKey: key });
    }
  });
  $('btn-refresh').addEventListener('click', () => {
    state.runsEtag = '';
    void flushSessionModelSave().then(() => loadModels(true));
    void poll(true);
  });
  $('btn-detail-refresh').addEventListener('click', () => {
    state.timelineEtag = '';
    state.afterSeq = -1;
    state.events = [];
    void poll(true);
  });

  $('detail-prompt').addEventListener('click', (e) => {
    const fileLink = e.target.closest('[data-open-file]');
    if (fileLink) {
      e.preventDefault();
      e.stopPropagation();
      openWorkspaceFile(fileLink.dataset.openFile, fileLink.dataset.fileUri || undefined);
      return;
    }
    if (e.target.closest('.prompt-body')) return;
    state.promptOpen = !state.promptOpen;
    renderTimeline();
  });

  $('detail-reply')?.addEventListener('click', (e) => {
    const fileLink = e.target.closest('[data-open-file]');
    if (fileLink) {
      e.preventDefault();
      e.stopPropagation();
      openWorkspaceFile(fileLink.dataset.openFile, fileLink.dataset.fileUri || undefined);
    }
  });

  $('summary-toggle').addEventListener('click', () => {
    state.groupOpen = !state.groupOpen;
    $('summary-toggle').setAttribute('aria-expanded', state.groupOpen ? 'true' : 'false');
    renderTimeline();
  });

  $('trace-filters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-trace-filter]');
    if (!btn) return;
    const next = btn.dataset.traceFilter;
    if (next !== 'all' && next !== 'edits' && next !== 'commands') return;
    if (state.traceFilter === next) return;
    state.traceFilter = next;
    renderTimeline();
  });

  $('detail-changed-files')?.addEventListener('click', (e) => {
    const openBtn = e.target.closest('[data-open-file]');
    if (openBtn) {
      e.stopPropagation();
      openWorkspaceFile(openBtn.dataset.openFile, openBtn.dataset.fileUri || undefined);
      return;
    }
    const headBtn = e.target.closest('[data-toggle-changed-files]');
    if (headBtn) {
      state.changedFilesOpen = !state.changedFilesOpen;
      renderChangedFiles();
      return;
    }
    const showAllBtn = e.target.closest('[data-changed-show-all]');
    if (showAllBtn) {
      state.changedFilesShowAll = true;
      renderChangedFiles();
      return;
    }
    const rowBtn = e.target.closest('[data-toggle-changed-path]');
    if (!rowBtn) return;
    const relPath = rowBtn.dataset.toggleChangedPath || '';
    if (!relPath) return;
    if (state.expandedChangedPaths.has(relPath)) {
      state.expandedChangedPaths.delete(relPath);
      renderChangedFiles();
      return;
    }
    state.expandedChangedPaths.add(relPath);
    if (state.diffsByPath.has(relPath)) {
      renderChangedFiles();
      return;
    }
    const file = collectChangedFiles(state.run, state.events).find((f) => f.relPath === relPath);
    if (!file) {
      renderChangedFiles();
      return;
    }
    const taskId = state.selectedTaskId;
    state.loadingPaths.add(relPath);
    renderChangedFiles();
    void (async () => {
      try {
        const qs = new URLSearchParams({
          taskId,
          filePath: file.filePath,
        });
        const res = await getJson(`/api/diff?${qs.toString()}`);
        if (state.selectedTaskId !== taskId) return;
        state.diffsByPath.set(relPath, res);
      } catch (err) {
        if (state.selectedTaskId !== taskId) return;
        state.diffsByPath.set(relPath, { error: err instanceof Error ? err.message : String(err) });
      } finally {
        state.loadingPaths.delete(relPath);
        if (state.selectedTaskId === taskId) renderChangedFiles();
      }
    })();
  });

  $('detail-activity').addEventListener('click', (e) => {
    const fileBtn = e.target.closest('[data-open-file]');
    if (fileBtn) {
      e.preventDefault();
      e.stopPropagation();
      openWorkspaceFile(fileBtn.dataset.openFile, fileBtn.dataset.fileUri || undefined);
      return;
    }
    const groupBtn = e.target.closest('[data-toggle-explore-group]');
    if (groupBtn) {
      const id = groupBtn.dataset.toggleExploreGroup;
      if (id) {
        if (state.expandedExploreGroups.has(id)) state.expandedExploreGroups.delete(id);
        else state.expandedExploreGroups.add(id);
        renderTimeline();
      }
      return;
    }
    const thoughtGroupBtn = e.target.closest('[data-toggle-thought-group]');
    if (thoughtGroupBtn) {
      const id = thoughtGroupBtn.dataset.toggleThoughtGroup;
      if (id) {
        if (state.expandedThoughtGroups.has(id)) state.expandedThoughtGroups.delete(id);
        else state.expandedThoughtGroups.add(id);
        renderTimeline();
      }
      return;
    }
    const editGroupBtn = e.target.closest('[data-toggle-edit-group]');
    if (editGroupBtn) {
      const id = editGroupBtn.dataset.toggleEditGroup;
      if (id) {
        if (state.expandedEditGroups.has(id)) state.expandedEditGroups.delete(id);
        else state.expandedEditGroups.add(id);
        renderTimeline();
      }
      return;
    }
    const densityBtn = e.target.closest('[data-toggle-trace-density]');
    if (densityBtn) {
      state.traceShowAll = true;
      renderTimeline();
      return;
    }
    const rowBtn = e.target.closest('[data-event-id]');
    if (rowBtn) {
      const ev = state.events.find((item) => item.id === rowBtn.dataset.eventId);
      if (ev) void toggleEvent(ev);
    }
  });

  $('summary-bar')?.addEventListener('click', (e) => {
    const densityBtn = e.target.closest('[data-toggle-trace-density]');
    if (!densityBtn) return;
    state.traceShowAll = !state.traceShowAll;
    renderTimeline();
  });

  $('btn-select').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    state.confirmKind = '';
    if (state.selectMode) {
      if (state.activeTab === 'models') state.modelsProviderOrder = [];
      state.activeTab = 'runs';
      state.tabChosen = true;
    } else {
      state.selectedTaskIds.clear();
    }
    renderHeaderAndTabs();
    renderRunsList();
  });

  $('select-all-check').addEventListener('change', (e) => {
    const deletable = filteredRuns().filter((r) => !isActiveStatus(r.status));
    if (e.target.checked) {
      for (const r of deletable) state.selectedTaskIds.add(r.taskId);
    } else {
      for (const r of deletable) state.selectedTaskIds.delete(r.taskId);
    }
    renderRunsList();
  });

  $('btn-delete-selected').addEventListener('click', () => {
    if (state.selectedTaskIds.size === 0) return;
    state.confirmKind = 'selected';
    renderSelectBar();
  });

  $('btn-clean-completed').addEventListener('click', () => {
    state.confirmKind = 'completed';
    renderSelectBar();
  });

  $('btn-select-done').addEventListener('click', () => {
    state.selectMode = false;
    state.confirmKind = '';
    state.selectedTaskIds.clear();
    renderHeaderAndTabs();
    renderRunsList();
  });

  $('select-confirm-no').addEventListener('click', () => {
    state.confirmKind = '';
    renderSelectBar();
  });

  $('select-confirm-yes').addEventListener('click', async () => {
    const kind = state.confirmKind;
    state.confirmKind = '';
    try {
      if (kind === 'selected') {
        const ids = [...state.selectedTaskIds];
        if (ids.length === 0) return;
        await postJson('/api/delete', { taskIds: ids });
        state.selectedTaskIds.clear();
        state.selectMode = false;
        showToast(`Deleted ${ids.length} run${ids.length === 1 ? '' : 's'}`);
      } else if (kind === 'completed') {
        if (state.scope === 'session') {
          const ids = state.runs.filter((r) => !isActiveStatus(r.status)).map((r) => r.taskId);
          if (ids.length > 0) await postJson('/api/delete', { taskIds: ids });
        } else {
          await postJson('/api/delete', { mode: 'completed' });
        }
        state.selectedTaskIds.clear();
        state.selectMode = false;
        showToast('Completed runs cleaned');
      }
      state.runsEtag = '';
      await poll(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  });

  $('btn-delete').addEventListener('click', () => {
    state.confirmKind = 'delete';
    renderHeaderAndTabs();
  });
  $('delete-no').addEventListener('click', () => {
    state.confirmKind = '';
    renderHeaderAndTabs();
  });
  $('delete-yes').addEventListener('click', async () => {
    const taskId = state.selectedTaskId;
    state.confirmKind = '';
    try {
      await postJson('/api/delete', { taskIds: [taskId] });
      state.runs = state.runs.filter((r) => r.taskId !== taskId);
      state.runsEtag = '';
      showToast('Run deleted');
      backToList();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  });

  let wasHidden = isHidden();
  function onViewportVisibilityChange() {
    const nowHidden = isHidden();
    if (wasHidden && !nowHidden) {
      const wake = () => {
        if (!isHidden()) {
          void poll(true);
          if (!state.sessionModels) void loadModels(false);
        }
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(wake);
      else setTimeout(wake, 0);
    } else if (!wasHidden && nowHidden) {
      stopPoll();
    }
    wasHidden = nowHidden;
  }
  if (typeof ResizeObserver !== 'undefined') {
    const visibilityObserver = new ResizeObserver(onViewportVisibilityChange);
    visibilityObserver.observe(document.documentElement);
  }
  if (typeof ResizeObserver !== 'undefined') {
    const graphPanelEl = $('graph-panel');
    if (graphPanelEl) {
      const graphResizeObserver = new ResizeObserver(() => {
        if (state.view !== 'board' || state.mode !== 'list' || state.activeTab !== 'graph') return;
        if (isHidden()) return;
        if (state.graphView === 'board') return;
        const w = Math.round(graphPanelEl.clientWidth || 0);
        if (!w || Math.abs(w - graphRenderedWidth) < 8) return;
        renderGraphTab();
      });
      graphResizeObserver.observe(graphPanelEl);
    }
  }
  window.addEventListener('resize', onViewportVisibilityChange);

  document.addEventListener('visibilitychange', () => {
    if (!isHidden()) {
      wasHidden = false;
      void poll(true);
      if (!state.sessionModels) void loadModels(false);
    } else {
      wasHidden = true;
      stopPoll();
    }
  });

  window.addEventListener('focus', () => {
    if (!isHidden()) void poll(true);
  });

  void loadModels();
  void poll(true);
})();
}
