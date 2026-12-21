import React from 'react';
import {
  WHALE_DEPT_LABELS,
  appendDeptToRoleLabel,
  matchSpecificWhaleDept,
  resolveSupervisorDept,
  resolveWhaleRole,
  type WhaleDept,
} from '@agy-dsh-collab/shared/ui-logic';

export {
  WHALE_DEPT_LABELS,
  appendDeptToRoleLabel,
  matchSpecificWhaleDept,
  resolveSupervisorDept,
  resolveWhaleRole,
};

export const WHALE_HUES = [152, 8, 198, 268, 36, 332, 174, 224, 98, 350, 212, 24];

export type WhaleVisualState =
  | 'boss'
  | 'supervisor'
  | 'failed'
  | 'waiting'
  | 'running'
  | 'asleep';

export type WhaleDotState = 'running' | 'waiting' | 'help' | 'failed' | 'completed';

export type SupervisorDept = WhaleDept;

export function whaleKindFor(
  name?: string,
  role?: string,
  lineageRole?: string,
  kind?: string,
): string {
  return resolveWhaleRole({ name, role, kind, lineageRole }).whaleKind;
}

export interface WhalePalette {
  hi: string;
  mid: string;
  sh: string;
  ol: string;
  belly: string;
  blush: string;
  tileBg: string;
  visualState: WhaleVisualState;
  isBoss: boolean;
  isSupervisor: boolean;
  supervisorDept?: SupervisorDept;
  dotState: WhaleDotState;
}

const SUPERVISOR_PALETTES: Record<
  SupervisorDept,
  { hi: string; mid: string; sh: string; ol: string; belly: string; blush: string; tint: string }
> = {
  dispatch: {
    hi: '#FEF08A',
    mid: '#EAB308',
    sh: '#A16207',
    ol: '#2D240B',
    belly: '#FEFCE8',
    blush: '#FDA4AF',
    tint: '#eab308',
  },
  eng: {
    hi: '#FDBA74',
    mid: '#F97316',
    sh: '#C2410C',
    ol: '#2C1810',
    belly: '#FFF7ED',
    blush: '#FDA4AF',
    tint: '#f97316',
  },
  design: {
    hi: '#FDA4AF',
    mid: '#F43F5E',
    sh: '#BE123C',
    ol: '#33121E',
    belly: '#FFF1F2',
    blush: '#FDE68A',
    tint: '#f43f5e',
  },
  qa: {
    hi: '#6EE7B7',
    mid: '#10B981',
    sh: '#047857',
    ol: '#0B2B22',
    belly: '#ECFDF5',
    blush: '#FDA4AF',
    tint: '#10b981',
  },
  research: {
    hi: '#D8B4FE',
    mid: '#9333EA',
    sh: '#6B21A8',
    ol: '#26123B',
    belly: '#FAF5FF',
    blush: '#FDA4AF',
    tint: '#9333ea',
  },
  ops: {
    hi: '#7DD3FC',
    mid: '#0284C7',
    sh: '#0369A1',
    ol: '#0C2438',
    belly: '#F0F9FF',
    blush: '#FDA4AF',
    tint: '#0284c7',
  },
  security: {
    hi: '#CBD5E1',
    mid: '#64748B',
    sh: '#334155',
    ol: '#0F172A',
    belly: '#F8FAFC',
    blush: '#FDA4AF',
    tint: '#64748b',
  },
  data: {
    hi: '#D9F99D',
    mid: '#84CC16',
    sh: '#4D7C0F',
    ol: '#1A2E05',
    belly: '#F7FEE7',
    blush: '#FDA4AF',
    tint: '#84cc16',
  },
  perf: {
    hi: '#A5B4FC',
    mid: '#6366F1',
    sh: '#4338CA',
    ol: '#1E1B4B',
    belly: '#EEF2FF',
    blush: '#FDA4AF',
    tint: '#6366f1',
  },
  docs: {
    hi: '#DEC2AA',
    mid: '#B07D5B',
    sh: '#7D5136',
    ol: '#2D1C12',
    belly: '#FFFBF7',
    blush: '#FDA4AF',
    tint: '#b07d5b',
  },
  general: {
    hi: '#9AD4CF',
    mid: '#4EA3A0',
    sh: '#2F6F6D',
    ol: '#102C2B',
    belly: '#F3FCFB',
    blush: '#FDA4AF',
    tint: '#4ea3a0',
  },
};

interface PixelRun {
  x: number;
  y: number;
  w: number;
  fill: string;
}

const WHALE_W = 22;
const WHALE_H = 18;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function shiftHue(hue: number, target: number, amount: number): number {
  const h = ((hue % 360) + 360) % 360;
  const t = ((target % 360) + 360) % 360;
  const diff = ((t - h + 540) % 360) - 180;
  return (h + diff * amount + 360) % 360;
}

function hsl2hex(hue: number, sat: number, light: number): string {
  const h = ((hue % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, sat)) / 100;
  const l = Math.max(0, Math.min(100, light)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const toHex = (v: number): string =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

type StatusKey = 'running' | 'waiting' | 'help' | 'failed' | 'asleep';

function normalizeStatusKey(status?: string): StatusKey {
  const s = String(status ?? '').trim().toUpperCase();
  if (!s) return 'asleep';
  if (s === 'FAILED' || s === 'CANCELLED' || s === 'INTERRUPTED' || s === 'ERROR') return 'failed';
  if (s === 'RUNNING' || s === 'IN_PROGRESS' || s === 'ACTIVE') return 'running';
  if (s === 'NEEDS_ASSISTANCE' || s === 'HELP') return 'help';
  if (
    s === 'WAITING' ||
    s === 'WAITING_APPROVAL' ||
    s === 'WAITING_QUESTION' ||
    s === 'PENDING' ||
    s === 'APPROVAL' ||
    s === 'QUESTION'
  ) {
    return 'waiting';
  }
  return 'asleep';
}

export function whalePalette(name: string, kind?: string, status?: string): WhalePalette {
  const rawName = String(name ?? '').trim();
  const k = String(kind ?? '').trim().toLowerCase();
  const lowName = rawName.toLowerCase();
  const roleProbe = `${lowName} ${k}`.trim();
  const isBoss =
    k === 'boss' ||
    k === 'lead' ||
    lowName === 'coordinator' ||
    k === 'coordinator' ||
    /(?:^|[-_@\s])(?:boss|lead|coordinator|main-session)/.test(roleProbe);
  const isSupervisor =
    !isBoss &&
    (k === 'supervisor' ||
      /^supervisor[-_\s:]/.test(k) ||
      /supervisor/.test(lowName) ||
      /supervisor/.test(k));
  const isSubordinate =
    !isBoss && !isSupervisor && (k === 'subagent' || k === 'swarm-worker');
  const explicitDeptMatch = /^dept[-_\s:](dispatch|eng|design|qa|research|ops|security|data|perf|docs)\b/.exec(k);
  const dept: SupervisorDept | undefined = isSupervisor
    ? resolveSupervisorDept(rawName, kind)
    : !isBoss && !isSubordinate
      ? ((explicitDeptMatch?.[1] as SupervisorDept | undefined) ?? matchSpecificWhaleDept(rawName))
      : undefined;

  const statusKey = normalizeStatusKey(status);
  const dotState: WhaleDotState =
    statusKey === 'running'
      ? 'running'
      : statusKey === 'help'
        ? 'help'
        : statusKey === 'waiting'
          ? 'waiting'
          : statusKey === 'failed'
            ? 'failed'
            : 'completed';

  if (isBoss) {
    return {
      hi: '#93C5FD',
      mid: '#3B82F6',
      sh: '#1D4ED8',
      ol: '#0F172A',
      belly: '#EFF6FF',
      blush: '#FDA4AF',
      tileBg: '#181D2E',
      visualState: 'boss',
      isBoss: true,
      isSupervisor: false,
      dotState,
    };
  }

  if (dept) {
    if (statusKey === 'failed') {
      return {
        hi: '#D5C8CE',
        mid: '#B09FA7',
        sh: '#84747C',
        ol: '#292128',
        belly: '#F3ECEF',
        blush: '#E5A3AD',
        tileBg: 'color-mix(in srgb, #b88b94 18%, var(--agcb-card, #ffffff))',
        visualState: 'failed',
        isBoss: false,
        isSupervisor,
        supervisorDept: dept,
        dotState,
      };
    }
    const sp = SUPERVISOR_PALETTES[dept];
    return {
      hi: sp.hi,
      mid: sp.mid,
      sh: sp.sh,
      ol: sp.ol,
      belly: sp.belly,
      blush: sp.blush,
      tileBg: `color-mix(in srgb, ${sp.tint} 18%, var(--agcb-card, #ffffff))`,
      visualState: statusKey === 'waiting' || statusKey === 'help' ? 'waiting' : 'supervisor',
      isBoss: false,
      isSupervisor,
      supervisorDept: dept,
      dotState,
    };
  }

  if (statusKey === 'failed') {
    return {
      hi: '#D5C8CE',
      mid: '#B09FA7',
      sh: '#84747C',
      ol: '#292128',
      belly: '#F3ECEF',
      blush: '#E5A3AD',
      tileBg: 'color-mix(in srgb, #b88b94 18%, var(--agcb-card, #ffffff))',
      visualState: 'failed',
      isBoss: false,
      isSupervisor: false,
      dotState,
    };
  }

  const h = WHALE_HUES[hashString(rawName || 'dsh') % WHALE_HUES.length]!;
  const hi = hsl2hex(shiftHue(h, 60, 0.16), 80, 82);
  const mid = hsl2hex(h, 68, 63);
  const sh = hsl2hex(shiftHue(h, 245, 0.18), 54, 46);
  const ol = hsl2hex(shiftHue(h, 232, 0.35), 42, 20);
  const visualState: WhaleVisualState =
    statusKey === 'waiting' || statusKey === 'help'
      ? 'waiting'
      : statusKey === 'running'
        ? 'running'
        : 'asleep';

  return {
    hi,
    mid,
    sh,
    ol,
    belly: '#F0F9FF',
    blush: '#FDA4AF',
    tileBg: `color-mix(in srgb, ${hsl2hex(h, 76, 60)} 17%, var(--agcb-card, #ffffff))`,
    visualState,
    isBoss: false,
    isSupervisor: false,
    dotState,
  };
}

type PixelGrid = Array<Array<string | undefined>>;

function makeGrid(): PixelGrid {
  return Array.from({ length: WHALE_H }, () => Array<string | undefined>(WHALE_W).fill(undefined));
}

function paintRun(grid: PixelGrid, color: string, x1: number, x2: number, y: number): void {
  if (y < 0 || y >= WHALE_H) return;
  const row = grid[y]!;
  const from = Math.max(0, Math.min(x1, x2));
  const to = Math.min(WHALE_W - 1, Math.max(x1, x2));
  for (let x = from; x <= to; x += 1) row[x] = color;
}

function paintPixel(grid: PixelGrid, color: string, x: number, y: number): void {
  paintRun(grid, color, x, x, y);
}

function gridToRuns(grid: PixelGrid): PixelRun[] {
  const runs: PixelRun[] = [];
  for (let y = 0; y < grid.length; y += 1) {
    const row = grid[y]!;
    let x = 0;
    while (x < WHALE_W) {
      const fill = row[x];
      if (!fill) {
        x += 1;
        continue;
      }
      let end = x + 1;
      while (end < WHALE_W && row[end] === fill) end += 1;
      runs.push({ x, y, w: end - x, fill });
      x = end;
    }
  }
  return runs;
}

function paintSilhouette(grid: PixelGrid, p: WhalePalette): void {
  paintRun(grid, p.ol, 9, 16, 6);

  paintRun(grid, p.ol, 2, 3, 7);
  paintRun(grid, p.ol, 5, 6, 7);
  paintPixel(grid, p.ol, 8, 7);
  paintPixel(grid, p.ol, 17, 7);
  paintRun(grid, p.hi, 9, 14, 7);
  paintRun(grid, p.mid, 15, 16, 7);

  paintPixel(grid, p.ol, 1, 8);
  paintPixel(grid, p.ol, 4, 8);
  paintPixel(grid, p.ol, 7, 8);
  paintPixel(grid, p.ol, 18, 8);
  paintRun(grid, p.mid, 2, 3, 8);
  paintRun(grid, p.mid, 5, 6, 8);
  paintRun(grid, p.hi, 8, 12, 8);
  paintRun(grid, p.mid, 13, 17, 8);

  paintPixel(grid, p.ol, 2, 9);
  paintPixel(grid, p.ol, 6, 9);
  paintPixel(grid, p.ol, 18, 9);
  paintRun(grid, p.mid, 3, 5, 9);
  paintRun(grid, p.hi, 7, 10, 9);
  paintRun(grid, p.mid, 11, 17, 9);

  paintPixel(grid, p.ol, 3, 10);
  paintPixel(grid, p.ol, 18, 10);
  paintRun(grid, p.sh, 4, 5, 10);
  paintRun(grid, p.mid, 6, 17, 10);

  paintPixel(grid, p.ol, 4, 11);
  paintPixel(grid, p.ol, 18, 11);
  paintRun(grid, p.sh, 5, 6, 11);
  paintRun(grid, p.mid, 7, 17, 11);

  paintPixel(grid, p.ol, 5, 12);
  paintPixel(grid, p.ol, 18, 12);
  paintRun(grid, p.sh, 6, 8, 12);
  paintRun(grid, p.mid, 9, 17, 12);
  paintRun(grid, p.blush, 12, 13, 12);

  paintPixel(grid, p.ol, 6, 13);
  paintPixel(grid, p.ol, 18, 13);
  paintRun(grid, p.sh, 7, 8, 13);
  paintRun(grid, p.belly, 9, 16, 13);
  paintRun(grid, p.ol, 16, 17, 13);

  paintPixel(grid, p.ol, 7, 14);
  paintPixel(grid, p.ol, 17, 14);
  paintPixel(grid, p.sh, 8, 14);
  paintRun(grid, p.belly, 9, 16, 14);

  paintRun(grid, p.ol, 8, 16, 15);
}

function paintEyes(grid: PixelGrid, p: WhalePalette): void {
  if (p.visualState === 'asleep') {
    paintPixel(grid, p.ol, 13, 11);
    paintPixel(grid, p.ol, 14, 10);
    paintPixel(grid, p.ol, 15, 10);
    paintPixel(grid, p.ol, 16, 11);
    return;
  }
  if (p.visualState === 'failed') {
    paintPixel(grid, p.ol, 13, 10);
    paintPixel(grid, p.ol, 15, 10);
    paintPixel(grid, p.ol, 14, 11);
    paintPixel(grid, p.ol, 13, 12);
    paintPixel(grid, p.ol, 15, 12);
    return;
  }
  paintPixel(grid, '#FFFFFF', 14, 10);
  paintPixel(grid, '#111827', 15, 10);
  paintPixel(grid, '#111827', 14, 11);
  paintPixel(grid, '#111827', 15, 11);
}

function paintCrown(grid: PixelGrid): void {
  paintRun(grid, '#F7CE5B', 10, 14, 5);
  paintPixel(grid, '#C98A2B', 10, 5);
  paintPixel(grid, '#C98A2B', 14, 5);
  paintPixel(grid, '#E4566A', 12, 5);
  paintRun(grid, '#F7CE5B', 10, 14, 4);
  paintPixel(grid, '#FFE9A6', 10, 3);
  paintPixel(grid, '#FFE9A6', 12, 2);
  paintPixel(grid, '#FFE9A6', 12, 3);
  paintPixel(grid, '#FFE9A6', 14, 3);
}

function paintSupervisorAccessory(grid: PixelGrid, dept: SupervisorDept): void {
  if (dept === 'eng') {
    paintRun(grid, '#92400E', 11, 14, 1);
    paintPixel(grid, '#92400E', 10, 2); paintPixel(grid, '#FACC15', 11, 2); paintRun(grid, '#FEF08A', 12, 13, 2); paintPixel(grid, '#FACC15', 14, 2); paintPixel(grid, '#92400E', 15, 2);
    paintPixel(grid, '#92400E', 9, 3); paintRun(grid, '#FDE047', 10, 11, 3); paintRun(grid, '#FEF9C3', 12, 13, 3); paintRun(grid, '#FACC15', 14, 15, 3); paintPixel(grid, '#92400E', 16, 3);
    paintPixel(grid, '#92400E', 9, 4); paintRun(grid, '#FACC15', 10, 14, 4); paintPixel(grid, '#D97706', 15, 4); paintPixel(grid, '#92400E', 16, 4);
    paintPixel(grid, '#FDE047', 12, 4);
    paintRun(grid, '#78350F', 8, 17, 5); paintRun(grid, '#F59E0B', 9, 16, 5);
    return;
  }
  if (dept === 'design') {
    paintPixel(grid, '#FBCFE8', 11, 1); paintPixel(grid, '#831843', 12, 1);
    paintRun(grid, '#831843', 9, 14, 2);
    paintPixel(grid, '#831843', 7, 3); paintRun(grid, '#F472B6', 8, 12, 3); paintRun(grid, '#DB2777', 13, 15, 3); paintPixel(grid, '#831843', 16, 3);
    paintPixel(grid, '#FBCFE8', 10, 3);
    paintPixel(grid, '#831843', 7, 4); paintRun(grid, '#EC4899', 8, 11, 4); paintRun(grid, '#BE185D', 12, 15, 4); paintPixel(grid, '#831843', 16, 4);
    paintRun(grid, '#831843', 8, 15, 5); paintRun(grid, '#9D174D', 9, 14, 5);
    return;
  }
  if (dept === 'qa') {
    paintRun(grid, '#064E3B', 10, 14, 2);
    paintPixel(grid, '#064E3B', 9, 3); paintRun(grid, '#6EE7B7', 10, 12, 3); paintRun(grid, '#10B981', 13, 14, 3); paintPixel(grid, '#064E3B', 15, 3);
    paintPixel(grid, '#064E3B', 9, 4); paintRun(grid, '#059669', 10, 14, 4); paintPixel(grid, '#064E3B', 15, 4);
    paintRun(grid, '#064E3B', 9, 17, 5); paintRun(grid, '#A7F3D0', 10, 13, 5); paintPixel(grid, '#047857', 14, 5); paintRun(grid, '#10B981', 15, 16, 5);
    paintRun(grid, '#FACC15', 14, 15, 9);
    paintPixel(grid, '#FACC15', 13, 10); paintPixel(grid, '#FACC15', 16, 10);
    paintPixel(grid, '#FACC15', 13, 11); paintPixel(grid, '#FACC15', 16, 11);
    paintRun(grid, '#FACC15', 14, 15, 12); paintPixel(grid, '#D97706', 13, 12);
    return;
  }
  if (dept === 'research') {
    paintRun(grid, '#1E1B4B', 11, 14, 1);
    paintPixel(grid, '#1E1B4B', 8, 2); paintRun(grid, '#312E81', 9, 16, 2); paintPixel(grid, '#1E1B4B', 17, 2);
    paintPixel(grid, '#1E1B4B', 7, 3); paintRun(grid, '#4338CA', 8, 12, 3); paintRun(grid, '#312E81', 13, 17, 3); paintPixel(grid, '#1E1B4B', 18, 3);
    paintPixel(grid, '#FACC15', 12, 2); paintPixel(grid, '#FEF08A', 13, 2);
    paintRun(grid, '#1E1B4B', 10, 15, 4);
    paintPixel(grid, '#1E1B4B', 9, 5); paintRun(grid, '#312E81', 10, 14, 5); paintPixel(grid, '#1E1B4B', 15, 5);
    paintPixel(grid, '#FACC15', 8, 4); paintPixel(grid, '#FACC15', 8, 5); paintPixel(grid, '#F59E0B', 7, 6); paintPixel(grid, '#FACC15', 8, 6);
    return;
  }
  if (dept === 'ops') {
    paintRun(grid, '#334155', 9, 16, 1);
    paintPixel(grid, '#334155', 8, 2); paintRun(grid, '#FFFFFF', 9, 13, 2); paintRun(grid, '#E2E8F0', 14, 16, 2); paintPixel(grid, '#334155', 17, 2);
    paintPixel(grid, '#334155', 9, 3); paintRun(grid, '#F8FAFC', 10, 14, 3); paintPixel(grid, '#CBD5E1', 15, 3); paintPixel(grid, '#334155', 16, 3);
    paintPixel(grid, '#FACC15', 12, 2); paintPixel(grid, '#F59E0B', 12, 3); paintPixel(grid, '#FEF08A', 13, 2);
    paintRun(grid, '#0F172A', 9, 16, 4); paintRun(grid, '#0EA5E9', 10, 14, 4);
    paintRun(grid, '#0F172A', 9, 18, 5); paintRun(grid, '#334155', 14, 17, 5);
    return;
  }
  if (dept === 'dispatch') {
    paintRun(grid, '#1E293B', 10, 14, 4); paintRun(grid, '#CBD5E1', 11, 13, 4);
    paintPixel(grid, '#1E293B', 9, 5); paintPixel(grid, '#64748B', 10, 5); paintPixel(grid, '#38BDF8', 11, 5); paintPixel(grid, '#1E293B', 15, 5);
    paintRun(grid, '#1E293B', 8, 10, 8);
    paintPixel(grid, '#1E293B', 7, 9); paintPixel(grid, '#38BDF8', 8, 9); paintPixel(grid, '#E0F2FE', 9, 9); paintPixel(grid, '#1E293B', 10, 9);
    paintPixel(grid, '#1E293B', 7, 10); paintPixel(grid, '#0284C7', 8, 10); paintPixel(grid, '#38BDF8', 9, 10); paintPixel(grid, '#1E293B', 10, 10);
    paintRun(grid, '#1E293B', 8, 10, 11);
    paintPixel(grid, '#1E293B', 9, 12); paintPixel(grid, '#1E293B', 10, 12); paintPixel(grid, '#38BDF8', 11, 12);
    paintPixel(grid, '#38BDF8', 16, 2); paintPixel(grid, '#7DD3FC', 17, 1); paintPixel(grid, '#7DD3FC', 17, 3); paintPixel(grid, '#BAE6FD', 18, 2);
    return;
  }
  if (dept === 'security') {
    paintPixel(grid, '#EF4444', 12, 0); paintPixel(grid, '#FCA5A5', 13, 0);
    paintRun(grid, '#0F172A', 10, 15, 1);
    paintPixel(grid, '#0F172A', 9, 2); paintRun(grid, '#475569', 10, 11, 2); paintRun(grid, '#FACC15', 12, 13, 2); paintPixel(grid, '#334155', 14, 2); paintPixel(grid, '#1E293B', 15, 2); paintPixel(grid, '#0F172A', 16, 2);
    paintPixel(grid, '#0F172A', 9, 3); paintRun(grid, '#334155', 10, 11, 3); paintPixel(grid, '#F59E0B', 12, 3); paintPixel(grid, '#FEF08A', 13, 3); paintRun(grid, '#1E293B', 14, 15, 3); paintPixel(grid, '#0F172A', 16, 3);
    paintRun(grid, '#0F172A', 9, 16, 4); paintRun(grid, '#EF4444', 10, 11, 4); paintRun(grid, '#3B82F6', 14, 15, 4);
    paintRun(grid, '#0F172A', 8, 17, 5); paintRun(grid, '#475569', 9, 15, 5);
    return;
  }
  if (dept === 'data') {
    paintPixel(grid, '#38BDF8', 7, 1); paintPixel(grid, '#A5F3FC', 6, 2); paintPixel(grid, '#38BDF8', 8, 2); paintPixel(grid, '#0EA5E9', 7, 3);
    paintRun(grid, '#1E293B', 8, 17, 5);
    paintRun(grid, '#451A03', 9, 11, 2); paintRun(grid, '#451A03', 13, 15, 2);
    paintPixel(grid, '#451A03', 8, 3); paintPixel(grid, '#E0F2FE', 9, 3); paintPixel(grid, '#22D3EE', 10, 3); paintPixel(grid, '#0891B2', 11, 3); paintPixel(grid, '#92400E', 12, 3); paintPixel(grid, '#E0F2FE', 13, 3); paintPixel(grid, '#22D3EE', 14, 3); paintPixel(grid, '#0891B2', 15, 3); paintPixel(grid, '#451A03', 16, 3);
    paintPixel(grid, '#451A03', 8, 4); paintPixel(grid, '#22D3EE', 9, 4); paintPixel(grid, '#06B6D4', 10, 4); paintPixel(grid, '#0891B2', 11, 4); paintPixel(grid, '#B45309', 12, 4); paintPixel(grid, '#22D3EE', 13, 4); paintPixel(grid, '#06B6D4', 14, 4); paintPixel(grid, '#0891B2', 15, 4); paintPixel(grid, '#451A03', 16, 4);
    paintRun(grid, '#78350F', 9, 11, 5); paintPixel(grid, '#451A03', 12, 5); paintRun(grid, '#78350F', 13, 15, 5);
    return;
  }
  if (dept === 'perf') {
    paintRun(grid, '#991B1B', 8, 17, 5); paintRun(grid, '#EF4444', 9, 16, 5);
    paintPixel(grid, '#F87171', 10, 5); paintPixel(grid, '#F87171', 14, 5);
    paintPixel(grid, '#EF4444', 7, 4); paintPixel(grid, '#DC2626', 6, 3); paintPixel(grid, '#F87171', 5, 3);
    paintPixel(grid, '#B91C1C', 7, 5); paintPixel(grid, '#EF4444', 6, 5); paintPixel(grid, '#DC2626', 4, 4);
    paintPixel(grid, '#B45309', 14, 0); paintPixel(grid, '#FEF08A', 13, 0);
    paintPixel(grid, '#FEF08A', 12, 1); paintPixel(grid, '#FACC15', 13, 1);
    paintPixel(grid, '#FACC15', 11, 2); paintPixel(grid, '#FEF08A', 12, 2); paintPixel(grid, '#F59E0B', 13, 2); paintPixel(grid, '#FACC15', 14, 2);
    paintPixel(grid, '#F59E0B', 12, 3); paintPixel(grid, '#FACC15', 13, 3);
    paintPixel(grid, '#D97706', 12, 4);
    return;
  }
  if (dept === 'docs') {
    paintPixel(grid, '#475569', 12, 1); paintPixel(grid, '#475569', 13, 1);
    paintPixel(grid, '#475569', 11, 2); paintPixel(grid, '#FFFFFF', 12, 2); paintPixel(grid, '#E2E8F0', 13, 2); paintPixel(grid, '#475569', 14, 2);
    paintPixel(grid, '#475569', 10, 3); paintRun(grid, '#FFFFFF', 11, 12, 3); paintRun(grid, '#E2E8F0', 13, 14, 3); paintPixel(grid, '#475569', 15, 3);
    paintRun(grid, '#475569', 8, 9, 4); paintRun(grid, '#F8FAFC', 10, 12, 4); paintRun(grid, '#CBD5E1', 13, 15, 4); paintRun(grid, '#475569', 16, 17, 4);
    paintPixel(grid, '#475569', 9, 5); paintRun(grid, '#E2E8F0', 10, 12, 5); paintRun(grid, '#94A3B8', 13, 15, 5); paintPixel(grid, '#475569', 16, 5);
    paintPixel(grid, '#F43F5E', 11, 5);
    return;
  }
  paintRun(grid, '#334155', 9, 16, 5);
  paintRun(grid, '#E2E8F0', 10, 15, 5);
  paintPixel(grid, '#334155', 11, 4); paintPixel(grid, '#FACC15', 12, 4); paintPixel(grid, '#FEF08A', 13, 4); paintPixel(grid, '#334155', 14, 4);
  paintPixel(grid, '#F59E0B', 12, 5); paintPixel(grid, '#FACC15', 13, 5);
  paintPixel(grid, '#FDE68A', 12, 3);
}

function paintCompactWaitingMark(grid: PixelGrid, isHelp: boolean): void {
  const color = isHelp ? '#9333EA' : '#D97706';
  paintRun(grid, color, 20, 21, 1);
  paintRun(grid, color, 20, 21, 2);
  paintRun(grid, color, 20, 21, 3);
  paintRun(grid, color, 20, 21, 5);
}

function paintWaitingMark(grid: PixelGrid, isHelp: boolean): void {
  const color = isHelp ? '#9333EA' : '#D97706';
  paintRun(grid, color, 15, 16, 1);
  paintRun(grid, color, 15, 16, 2);
  paintRun(grid, color, 15, 16, 3);
  paintRun(grid, color, 15, 16, 5);
  paintRun(grid, color, 18, 20, 1);
  paintPixel(grid, color, 20, 2);
  paintPixel(grid, color, 19, 3);
  paintPixel(grid, color, 19, 5);
}

function paintSleepingMark(grid: PixelGrid): void {
  const color = '#8C90A6';
  paintRun(grid, color, 17, 20, 0);
  paintPixel(grid, color, 19, 1);
  paintPixel(grid, color, 18, 2);
  paintPixel(grid, color, 17, 3);
  paintRun(grid, color, 17, 20, 4);
  paintRun(grid, color, 14, 16, 3);
  paintPixel(grid, color, 15, 4);
  paintRun(grid, color, 14, 16, 5);
}

interface WhaleLayers {
  base: PixelRun[];
  frame0: PixelRun[];
  frame1: PixelRun[];
}

const layerCache = new Map<string, WhaleLayers>();

function buildWhaleLayers(p: WhalePalette, status?: string): WhaleLayers {
  const isHelp = p.dotState === 'help';
  const cacheKey = [
    p.visualState,
    p.supervisorDept ?? '',
    p.hi,
    p.mid,
    p.sh,
    p.ol,
    p.belly,
    p.blush,
    isHelp ? 'help' : 'std',
  ].join('|');
  const cached = layerCache.get(cacheKey);
  if (cached) return cached;

  const grid = makeGrid();
  paintSilhouette(grid, p);
  paintEyes(grid, p);

  let frame0: PixelRun[] = [];
  let frame1: PixelRun[] = [];

  if (p.visualState === 'boss') {
    paintCrown(grid);
  } else if (p.supervisorDept) {
    paintSupervisorAccessory(grid, p.supervisorDept);
    if (p.visualState === 'waiting') paintCompactWaitingMark(grid, isHelp);
  } else if (p.visualState === 'running') {
    paintPixel(grid, '#38BDF8', 12, 5);
    paintPixel(grid, '#38BDF8', 12, 4);
    const f0 = makeGrid();
    paintPixel(f0, '#7DD3FC', 10, 3);
    paintPixel(f0, '#7DD3FC', 14, 3);
    paintPixel(f0, '#E0F2FE', 11, 2);
    paintPixel(f0, '#E0F2FE', 13, 2);

    const f1 = makeGrid();
    paintPixel(f1, '#7DD3FC', 9, 2);
    paintPixel(f1, '#7DD3FC', 15, 2);
    paintPixel(f1, '#E0F2FE', 10, 1);
    paintPixel(f1, '#E0F2FE', 14, 1);

    frame0 = gridToRuns(f0);
    frame1 = gridToRuns(f1);
  } else if (p.visualState === 'waiting') {
    paintWaitingMark(grid, isHelp);
  } else if (p.visualState === 'asleep') {
    paintSleepingMark(grid);
  }

  const layers: WhaleLayers = { base: gridToRuns(grid), frame0, frame1 };
  layerCache.set(cacheKey, layers);
  return layers;
}

export function PixelWhaleSvg({
  name,
  kind,
  status,
  width = WHALE_W,
  height = WHALE_H,
  className,
}: {
  name: string;
  kind?: string;
  status?: string;
  width?: number;
  height?: number;
  className?: string;
}) {
  const palette = whalePalette(name, kind, status);
  const layers = buildWhaleLayers(palette, status);
  const cls = ['agcb-whale', `agcb-whale-${palette.visualState}`, className || ''].filter(Boolean).join(' ');
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${WHALE_W} ${WHALE_H}`}
      shapeRendering="crispEdges"
      style={{ imageRendering: 'pixelated' }}
      className={cls}
      aria-hidden="true"
      data-whale-state={palette.visualState}
      data-supervisor-dept={palette.supervisorDept}
    >
      {layers.base.map((r, i) => (
        <rect key={`b${i}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
      ))}
      {layers.frame0.length > 0 && (
        <g className="agcb-whale-f0">
          {layers.frame0.map((r, i) => (
            <rect key={`f0${i}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
          ))}
        </g>
      )}
      {layers.frame1.length > 0 && (
        <g className="agcb-whale-f1">
          {layers.frame1.map((r, i) => (
            <rect key={`f1${i}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
          ))}
        </g>
      )}
    </svg>
  );
}

export function PixelWhaleTile({
  name,
  kind,
  status,
  size = 34,
  showDot,
}: {
  name: string;
  kind?: string;
  status?: string;
  size?: number;
  showDot?: boolean;
}) {
  const palette = whalePalette(name, kind, status);
  const innerW = Math.max(14, Math.round(size * 0.78));
  const innerH = Math.max(11, Math.round((innerW * WHALE_H) / WHALE_W));
  const radius = size >= 36 ? 10 : 9;
  const shouldShowDot =
    showDot !== undefined
      ? showDot
      : palette.dotState === 'running' ||
        palette.dotState === 'waiting' ||
        palette.dotState === 'help' ||
        palette.dotState === 'failed';
  return (
    <span
      className={`agcb-whale-tile agcb-whale-tile-${palette.visualState}`}
      style={{ width: size, height: size, borderRadius: radius, background: palette.tileBg }}
      aria-hidden="true"
    >
      <PixelWhaleSvg name={name} kind={kind} status={status} width={innerW} height={innerH} />
      {shouldShowDot && <span className={`agcb-whale-dot ${palette.dotState}`} />}
    </span>
  );
}

export function BrandWhaleEmblem({ size = 28 }: { size?: number }) {
  const brandGrid = makeGrid();
  const p: WhalePalette = {
    hi: '#A5F3FC',
    mid: '#06B6D4',
    sh: '#0284C7',
    ol: '#0F172A',
    belly: '#F0F9FF',
    blush: '#FDA4AF',
    tileBg: '#0F2537',
    visualState: 'running',
    isBoss: false,
    isSupervisor: false,
    dotState: 'completed',
  };
  paintSilhouette(brandGrid, p);
  paintEyes(brandGrid, p);
  paintPixel(brandGrid, '#38BDF8', 12, 5);
  paintPixel(brandGrid, '#38BDF8', 12, 4);
  paintPixel(brandGrid, '#7DD3FC', 10, 4);
  paintPixel(brandGrid, '#7DD3FC', 14, 4);
  paintPixel(brandGrid, '#FEF08A', 12, 0);
  paintPixel(brandGrid, '#FEF08A', 11, 1);
  paintPixel(brandGrid, '#FACC15', 12, 1);
  paintPixel(brandGrid, '#FEF08A', 13, 1);
  paintPixel(brandGrid, '#F59E0B', 12, 2);
  paintPixel(brandGrid, '#34D399', 8, 2);
  paintPixel(brandGrid, '#FB7185', 16, 2);
  paintPixel(brandGrid, '#BAE6FD', 7, 4);
  paintPixel(brandGrid, '#BAE6FD', 17, 4);
  const runs = gridToRuns(brandGrid);
  const radius = Math.max(7, Math.round(size * 0.24));
  return (
    <span
      className="agcb-emblem"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: '#0F2537',
        border: '1px solid #164E63',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        shapeRendering="crispEdges"
        style={{ imageRendering: 'pixelated' }}
      >
        <rect x="4" y="4" width="1" height="1" fill="#FEF08A" />
        <rect x="19" y="5" width="1" height="1" fill="#BAE6FD" />
        <rect x="4" y="19" width="1" height="1" fill="#64748B" />
        <rect x="19" y="18" width="1" height="1" fill="#94A3B8" />
        {runs.map((r, i) => (
          <rect key={i} x={r.x + 1} y={r.y + 3} width={r.w} height={1} fill={r.fill} />
        ))}
      </svg>
    </span>
  );
}
