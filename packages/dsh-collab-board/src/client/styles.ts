const STYLE_TAG_ID = 'dsh-agy-collab-board/board.css';

const BOARD_CSS = `
.agcb-root {
  --agcb-bg: var(--dsw-alias-bg-base, #ffffff);
  --agcb-surface: var(--dsw-alias-bg-layer-1, #f8fafc);
  --agcb-surface-2: var(--dsw-alias-bg-layer-2, #f1f5f9);
  --agcb-card: var(--dsw-alias-card-fill, #ffffff);
  --agcb-card-hover: var(--dsw-alias-card-fill-hover, var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.055)));
  --agcb-hover: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.075));
  --agcb-border: var(--dsw-alias-border-l2, rgba(15,23,42,0.08));
  --agcb-border-strong: var(--dsw-alias-border-l3, rgba(15,23,42,0.15));
  --agcb-fg: var(--dsw-alias-label-primary, #111827);
  --agcb-fg-2: var(--dsw-alias-label-secondary, #475569);
  --agcb-fg-3: var(--dsw-alias-label-tertiary, #64748b);
  --agcb-accent: var(--dsw-alias-brand-primary, #2563eb);
  --agcb-success: var(--dsw-alias-state-success-primary, #16a34a);
  --agcb-warn: var(--dsw-alias-state-warn-primary, #d97706);
  --agcb-error: var(--dsw-alias-state-error-primary, #dc2626);
  --agcb-mono: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  --agcb-r-panel: var(--dsw-radius-panel, 16px);
  --agcb-r-xl: var(--dsw-radius-xl, 12px);
  --agcb-r-lg: var(--dsw-radius-lg, 10px);
  --agcb-r-md: var(--dsw-radius-md, 8px);
  --agcb-r-sm: var(--dsw-radius-sm, 6px);
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--agcb-bg);
  color: var(--agcb-fg);
  font-size: 13px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
.agcb-root * { box-sizing: border-box; }
.agcb-root button, .agcb-root select, .agcb-root input { font: inherit; color: inherit; }

/* Minimal 52px Header */
.agcb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 52px;
  padding: 8px 18px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  background: var(--agcb-bg);
  border-bottom: 1px solid var(--agcb-border);
  flex: none;
  flex-wrap: wrap;
}
.agcb-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 0 1 auto;
}
.agcb-emblem {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--agcb-accent) 14%, var(--agcb-card));
  border: 1px solid color-mix(in srgb, var(--agcb-accent) 16%, transparent);
  flex: none;
}
.agcb-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--agcb-fg);
  margin: 0;
  letter-spacing: -0.015em;
  white-space: nowrap;
}
.agcb-home-chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 0;
  background: var(--agcb-surface-2);
  color: var(--agcb-fg-3);
  font-size: 11px;
  font-family: var(--agcb-mono);
  cursor: pointer;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.agcb-home-chip:hover { background: var(--agcb-hover); color: var(--agcb-fg-2); }

/* Segmented Nav */
.agcb-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: var(--agcb-surface-2);
  flex: none;
}
.agcb-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--agcb-fg-2);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}
.agcb-tab:hover { color: var(--agcb-fg); }
.agcb-tab.active {
  background: var(--agcb-card);
  color: var(--agcb-fg);
  font-weight: 600;
  box-shadow: var(--dsw-shadow-lv1, 0 1px 2px rgba(15,23,42,0.08));
}
.agcb-tab-icon { display: inline-flex; align-items: center; opacity: 0.72; }
.agcb-tab.active .agcb-tab-icon { opacity: 0.95; }
.agcb-tab-count {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 0 5px;
  height: 17px;
  min-width: 17px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--agcb-fg) 7%, transparent);
  color: var(--agcb-fg-2);
}
.agcb-tab.active .agcb-tab-count {
  background: color-mix(in srgb, var(--agcb-fg) 9%, transparent);
  color: var(--agcb-fg);
}
.agcb-help-dot { width: 6px; height: 6px; border-radius: 50%; background: #9333ea; }

/* Borderless Header Actions */
.agcb-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  flex: 0 1 auto;
  margin-left: auto;
  max-width: 100%;
}

.agcb-live-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 9px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--agcb-fg-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.agcb-live-pill:hover { background: var(--agcb-hover); color: var(--agcb-fg); }
.agcb-live-dot {
  position: relative;
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  background: var(--agcb-success);
  flex: none;
}
.agcb-live-dot.paused { background: var(--agcb-fg-3); }
.agcb-live-dot:not(.paused)::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  background: inherit;
  opacity: 0.4;
  animation: agcb-pulse 2s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}
@keyframes agcb-pulse {
  0% { transform: scale(1); opacity: 0.5; }
  75%, 100% { transform: scale(2.2); opacity: 0; }
}

.agcb-ghost-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--agcb-fg-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.agcb-ghost-action:hover:not(:disabled) { background: var(--agcb-hover); color: var(--agcb-fg); }
.agcb-ghost-action:disabled { opacity: 0.45; cursor: default; }
.agcb-ghost-action.active {
  background: color-mix(in srgb, var(--agcb-accent) 11%, transparent);
  color: var(--agcb-accent);
}
.agcb-ghost-action.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--agcb-error) 10%, transparent);
  color: var(--agcb-error);
}
.agcb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--agcb-fg-2);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.agcb-icon-btn:hover:not(:disabled) { background: var(--agcb-hover); color: var(--agcb-fg); }
.agcb-icon-btn:disabled { opacity: 0.45; cursor: default; }
.agcb-icon-btn.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--agcb-error) 10%, transparent);
  color: var(--agcb-error);
}

.agcb-btn-solid-danger {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--agcb-r-sm);
  background: var(--agcb-error);
  color: #fff;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.agcb-btn-solid-danger:disabled { opacity: 0.45; cursor: default; }
.agcb-btn-ghost {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--agcb-r-sm);
  background: transparent;
  color: var(--agcb-fg-2);
  font-size: 12px;
  cursor: pointer;
}
.agcb-btn-ghost:hover { background: var(--agcb-hover); color: var(--agcb-fg); }

/* 38px Inline KPI Bar */
.agcb-kpi-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-items: center;
  min-height: 38px;
  background: var(--agcb-surface);
  border-bottom: 1px solid var(--agcb-border);
  flex: none;
}
@media (max-width: 760px) {
  .agcb-kpi-bar { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.agcb-kpi-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  padding: 5px 12px;
  min-width: 0;
  border-right: 1px solid var(--agcb-border);
}
.agcb-kpi-item:last-child { border-right: 0; }
.agcb-kpi-label {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--agcb-fg-3);
  line-height: 1.2;
  white-space: nowrap;
}
.agcb-kpi-val {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--agcb-fg);
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.agcb-kpi-sep { color: var(--agcb-fg-3); font-weight: 400; margin: 0 3px; }

/* Whale Pod Avatars */
.agcb-whale-tile {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  border: 1px solid color-mix(in srgb, var(--agcb-fg) 6%, transparent);
  image-rendering: pixelated;
}
.agcb-whale-tile svg { display: block; }
.agcb-whale-dot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px var(--agcb-bg);
}
.agcb-whale-dot.running { background: #16a34a; animation: agcb-pulse 2s infinite; }
.agcb-whale-dot.waiting { background: #d97706; }
.agcb-whale-dot.help { background: #9333ea; }
.agcb-whale-dot.failed { background: #dc2626; }
@keyframes agcb-spout-0 { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }
@keyframes agcb-spout-1 { 0%, 49% { opacity: 0; } 50%, 100% { opacity: 1; } }
.agcb-whale-f0 { animation: agcb-spout-0 1.15s steps(1, end) infinite; }
.agcb-whale-f1 { opacity: 0; animation: agcb-spout-1 1.15s steps(1, end) infinite; }
@media (prefers-reduced-motion: reduce) {
  .agcb-whale-f0 { animation: none; opacity: 1; }
  .agcb-whale-f1 { animation: none; opacity: 0; }
  .agcb-whale-dot.running, .agcb-live-dot::after { animation: none; }
}

/* Status Dots & Soft 3-Tier Capsules */
.agcb-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--agcb-fg-3);
}
.agcb-dot.running { background: #16a34a; }
.agcb-dot.waiting { background: #d97706; }
.agcb-dot.help { background: #9333ea; }
.agcb-dot.completed { background: #4d8a3a; }
.agcb-dot.failed { background: #dc2626; }
.agcb-dot.interrupted { background: #64748b; }

.agcb-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 19px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: var(--agcb-surface-2);
  color: var(--agcb-fg-2);
  border: 1px solid color-mix(in srgb, var(--agcb-fg) 8%, transparent);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* Status semantics (sage green / vibrant green / amber / purple / coral) */
.agcb-pill.completed {
  color: #3f6f33;
  background: color-mix(in srgb, #6ba353 14%, transparent);
  border-color: color-mix(in srgb, #6ba353 24%, transparent);
}
.agcb-pill.running {
  color: #15803d;
  background: color-mix(in srgb, #16a34a 14%, transparent);
  border-color: color-mix(in srgb, #16a34a 24%, transparent);
}
.agcb-pill.waiting {
  color: #9a5b0c;
  background: color-mix(in srgb, #d97706 14%, transparent);
  border-color: color-mix(in srgb, #d97706 24%, transparent);
}
.agcb-pill.help {
  color: #7e22ce;
  background: color-mix(in srgb, #9333ea 13%, transparent);
  border-color: color-mix(in srgb, #9333ea 22%, transparent);
}
.agcb-pill.interrupted {
  color: #475569;
  background: color-mix(in srgb, #64748b 14%, transparent);
  border-color: color-mix(in srgb, #64748b 22%, transparent);
}
.agcb-pill.failed {
  color: #b91c1c;
  background: color-mix(in srgb, #dc2626 12%, transparent);
  border-color: color-mix(in srgb, #dc2626 22%, transparent);
}
/* Permission semantics (neutral cool slate for default ws-write) */
.agcb-pill.perm-ws {
  color: var(--agcb-fg-2);
  background: color-mix(in srgb, var(--agcb-fg) 5.5%, transparent);
  border-color: color-mix(in srgb, var(--agcb-fg) 10%, transparent);
}
.agcb-pill.perm-read {
  color: #2563eb;
  background: color-mix(in srgb, #3b82f6 11%, transparent);
  border-color: color-mix(in srgb, #3b82f6 20%, transparent);
}
.agcb-pill.perm-auto {
  color: #6d28d9;
  background: color-mix(in srgb, #7c3aed 11%, transparent);
  border-color: color-mix(in srgb, #7c3aed 20%, transparent);
}
.agcb-pill.perm-full {
  color: #b91c1c;
  background: color-mix(in srgb, #dc2626 13%, transparent);
  border-color: color-mix(in srgb, #dc2626 24%, transparent);
  font-weight: 600;
}
/* Model · Effort dedicated sky-indigo pill */
.agcb-pill.model {
  color: #1d4ed8;
  background: color-mix(in srgb, #3b82f6 11%, transparent);
  border-color: color-mix(in srgb, #3b82f6 20%, transparent);
}
.agcb-pill.wt { color: #0369a1; background: color-mix(in srgb, #0284c7 10%, transparent); border-color: color-mix(in srgb, #0284c7 20%, transparent); }
.agcb-pill.lineage { color: #4338ca; background: color-mix(in srgb, #4f46e5 10%, transparent); border-color: color-mix(in srgb, #4f46e5 18%, transparent); }
.agcb-pill.team { color: #0e7490; background: color-mix(in srgb, #0891b2 10%, transparent); border-color: color-mix(in srgb, #0891b2 18%, transparent); }
.agcb-pill.executor { color: #2563eb; background: color-mix(in srgb, #2563eb 10%, transparent); }
.agcb-pill.subagent { color: #7c3aed; background: color-mix(in srgb, #7c3aed 10%, transparent); }

@media (prefers-color-scheme: dark) {
  .agcb-pill.completed { color: #9ad18b; }
  .agcb-pill.running { color: #4ade80; }
  .agcb-pill.waiting { color: #fbbf24; }
  .agcb-pill.help { color: #c084fc; }
  .agcb-pill.failed { color: #f87171; }
  .agcb-pill.model, .agcb-pill.perm-read { color: #93c5fd; }
  .agcb-stat-add { color: #4ade80 !important; }
  .agcb-stat-del { color: #f87171 !important; }
}

/* Hero Empty State */
.agcb-empty-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28px 20px;
  overflow-y: auto;
}
.agcb-empty-hero {
  max-width: 660px;
  width: 100%;
  padding: 32px 28px;
  border-radius: var(--agcb-r-panel);
  border: 1px solid var(--agcb-border);
  background: var(--agcb-surface);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 12px;
}
.agcb-empty-icon {
  width: 68px;
  height: 68px;
  border-radius: 18px;
  background: var(--agcb-card);
  border: 1px solid var(--agcb-border);
  box-shadow: var(--dsw-shadow-lv1, 0 2px 10px rgba(0,0,0,0.06));
  display: flex;
  align-items: center;
  justify-content: center;
}
.agcb-empty-title { margin: 4px 0 0; font-size: 18px; font-weight: 600; color: var(--agcb-fg); }
.agcb-empty-sub { margin: 0; max-width: 490px; font-size: 13px; color: var(--agcb-fg-2); line-height: 1.6; }
.agcb-feature-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  width: 100%;
  margin-top: 8px;
  text-align: left;
}
@media (max-width: 640px) { .agcb-feature-grid { grid-template-columns: 1fr; } }
.agcb-feature-card {
  padding: 12px 14px;
  border-radius: var(--agcb-r-lg);
  background: var(--agcb-card);
  border: 1px solid var(--agcb-border);
}
.agcb-feature-title { font-size: 12.5px; font-weight: 600; color: var(--agcb-fg); margin-bottom: 3px; }
.agcb-feature-desc { font-size: 11.5px; color: var(--agcb-fg-3); line-height: 1.5; }
.agcb-watching { display: inline-flex; align-items: center; gap: 7px; margin-top: 4px; font-size: 12px; color: var(--agcb-fg-3); }

/* Master-Detail Runs Layout */
.agcb-split {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  flex: 1;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 0;
}
@media (max-width: 900px) {
  .agcb-split {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(180px, 34vh) minmax(0, 1fr);
  }
  .agcb-rail {
    border-right: 0;
    border-bottom: 1px solid var(--agcb-border);
  }
}
.agcb-rail {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--agcb-border);
  background: var(--agcb-bg);
  min-width: 0;
  max-width: 100%;
  min-height: 0;
  overflow: hidden;
}
.agcb-rail-controls {
  padding: 12px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--agcb-bg);
}
.agcb-search-box {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  background: var(--agcb-surface);
  border: 1px solid var(--agcb-border);
  transition: border-color 0.12s ease, background-color 0.12s ease;
}
.agcb-search-box:focus-within {
  border-color: color-mix(in srgb, var(--agcb-accent) 55%, transparent);
  background: var(--agcb-bg);
}
.agcb-search-box input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 12.5px;
}
.agcb-search-icon { color: var(--agcb-fg-3); flex: none; display: inline-flex; }
.agcb-filter-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.agcb-select {
  height: 29px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--agcb-border);
  background: var(--agcb-surface);
  color: var(--agcb-fg-2);
  font-size: 12px;
  width: 100%;
  cursor: pointer;
}
.agcb-select-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--agcb-border);
  border-bottom: 1px solid var(--agcb-border);
  background: color-mix(in srgb, var(--agcb-accent) 6%, var(--agcb-bg));
  font-size: 12px;
}
.agcb-list-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 6px 8px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.agcb-run-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 10px;
  margin: 0;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}
.agcb-run-card:hover { background: var(--agcb-hover); }
.agcb-run-card.active {
  background: color-mix(in srgb, var(--agcb-accent) 8.5%, var(--agcb-card));
  border-color: color-mix(in srgb, var(--agcb-accent) 18%, transparent);
}
.agcb-run-card-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.agcb-run-card-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.agcb-run-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--agcb-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agcb-run-card.active .agcb-run-title { font-weight: 600; }
.agcb-run-dur {
  font-size: 11px;
  color: var(--agcb-fg-3);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.agcb-run-sub1, .agcb-run-sub2 {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--agcb-fg-3);
  font-variant-numeric: tabular-nums;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agcb-run-sub2 { font-size: 11px; }
.agcb-run-meta-flags { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; flex: none; }
.agcb-mini-flag {
  font-size: 10px;
  font-weight: 500;
  padding: 0 5px;
  height: 16px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
}
.agcb-mini-flag.waiting { color: #9a5b0c; background: color-mix(in srgb, #d97706 14%, transparent); }
.agcb-mini-flag.failed { color: #b91c1c; background: color-mix(in srgb, #dc2626 12%, transparent); }
.agcb-mini-flag.perm { color: var(--agcb-fg-2); background: color-mix(in srgb, var(--agcb-fg) 7%, transparent); }
.agcb-mini-flag.wt { color: #0369a1; background: color-mix(in srgb, #0284c7 11%, transparent); }

/* Resizable Content-Width Host (Native DSH edge handles) */
.agcb-width-host {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.agcb-width-host > .agcb-detail,
.agcb-width-host > .agcb-page-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}
.agcb-width-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 4;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}
.agcb-width-handle[data-side="left"] {
  right: calc(50% + var(--agcb-content-width, 900px) / 2 + 16px);
  width: max(0px, min(12px, calc((100% - var(--agcb-content-width, 900px)) / 2 - 20px)));
}
.agcb-width-handle[data-side="right"] {
  left: calc(50% + var(--agcb-content-width, 900px) / 2 + 16px);
  width: max(0px, min(12px, calc((100% - var(--agcb-content-width, 900px)) / 2 - 20px)));
}
.agcb-width-handle::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  border-radius: 2px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.14s ease;
  background: linear-gradient(
    to bottom,
    transparent calc(var(--dsh-width-handle-pointer-y, 50%) - 36px),
    var(--dsw-alias-scrollbar-bg-l1, rgba(100, 116, 139, 0.55)) calc(var(--dsh-width-handle-pointer-y, 50%) - 8px),
    var(--dsw-alias-scrollbar-bg-l1, rgba(100, 116, 139, 0.55)) calc(var(--dsh-width-handle-pointer-y, 50%) + 8px),
    transparent calc(var(--dsh-width-handle-pointer-y, 50%) + 36px)
  );
}
.agcb-width-handle[data-side="left"]::after { right: 5px; }
.agcb-width-handle[data-side="right"]::after { left: 5px; }
.agcb-width-handle[data-dragging]::after { opacity: 1; }
@media (hover: hover) {
  .agcb-width-handle:hover::after { opacity: 1; }
}

/* Detail Canvas */
.agcb-detail {
  overflow-y: auto;
  overflow-x: hidden;
  padding: 20px 28px 36px;
  background: var(--agcb-bg);
  min-width: 0;
  max-width: 100%;
}
.agcb-detail-inner {
  width: 100%;
  max-width: min(var(--agcb-content-width, 900px), 100%);
  min-width: 0;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.agcb-detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.agcb-detail-head-left { display: flex; align-items: flex-start; gap: 12px; min-width: 0; flex: 1; }
.agcb-detail-head-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; }
.agcb-detail-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--agcb-fg);
  line-height: 1.3;
  letter-spacing: -0.015em;
}
.agcb-detail-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 7px;
  font-size: 12px;
  color: var(--agcb-fg-3);
}
.agcb-detail-mention { color: var(--agcb-fg-2); font-weight: 500; }
.agcb-detail-sep { color: var(--agcb-fg-3); opacity: 0.65; }
.agcb-detail-dur { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--agcb-fg-3); }
.agcb-ids-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--agcb-border);
  background: var(--agcb-surface);
  color: var(--agcb-fg-3);
  font-size: 11px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.agcb-ids-toggle:hover, .agcb-ids-toggle.open { background: var(--agcb-hover); color: var(--agcb-fg-2); }
.agcb-ids-drawer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--agcb-surface);
  border: 1px solid var(--agcb-border);
  font-size: 11.5px;
  color: var(--agcb-fg-2);
}
.agcb-id-chip {
  font-family: var(--agcb-mono);
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--agcb-card);
  color: var(--agcb-fg-2);
  border: 1px solid var(--agcb-border);
  cursor: pointer;
}
.agcb-id-chip:hover { border-color: var(--agcb-border-strong); color: var(--agcb-fg); }

/* Folded Parent Prompt Strip */
.agcb-prompt-bar {
  border-radius: 10px;
  border: 1px solid var(--agcb-border);
  background: var(--agcb-surface);
  overflow: hidden;
}
.agcb-prompt-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background-color 0.12s ease;
}
.agcb-prompt-toggle:hover { background: var(--agcb-hover); }
.agcb-prompt-icon { color: var(--agcb-fg-3); display: inline-flex; flex: none; }
.agcb-prompt-label { font-size: 12.5px; font-weight: 600; color: var(--agcb-fg); flex: none; }
.agcb-prompt-preview {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--agcb-fg-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agcb-prompt-chev { color: var(--agcb-fg-3); flex: none; transition: transform 0.14s ease; }
.agcb-prompt-chev.open { transform: rotate(180deg); }
.agcb-prompt-body {
  padding: 10px 14px 12px;
  border-top: 1px solid var(--agcb-border);
  border-left: 2px solid color-mix(in srgb, var(--agcb-accent) 40%, transparent);
  background: var(--agcb-card);
  font-size: 12.5px;
  color: var(--agcb-fg-2);
  overflow-wrap: anywhere;
}

/* Borderless Single-Line Token Strip */
.agcb-token-wrap { display: flex; flex-direction: column; gap: 6px; padding: 2px 2px 0; }
.agcb-token-strip {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--agcb-fg-2);
  font-variant-numeric: tabular-nums;
}
.agcb-token-total { font-weight: 600; color: var(--agcb-fg); font-family: var(--agcb-mono); white-space: nowrap; }
.agcb-token-cache { color: var(--agcb-fg-3); white-space: nowrap; }
.agcb-token-bar {
  display: flex;
  flex: 1 1 130px;
  min-width: 80px;
  max-width: 240px;
  height: 5px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--agcb-surface-2);
}
.agcb-token-seg-in { background: #3b82f6; }
.agcb-token-seg-cache { background: #14b8a6; }
.agcb-token-seg-reason { background: #8b5cf6; }
.agcb-token-seg-out { background: #f59e0b; }
.agcb-token-legend-inline {
  font-family: var(--agcb-mono);
  font-size: 11px;
  color: var(--agcb-fg-3);
  white-space: nowrap;
}
.agcb-turns-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--agcb-fg-3);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.agcb-turns-btn:hover { background: var(--agcb-hover); color: var(--agcb-fg); }
.agcb-turns-panel {
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--agcb-surface);
  border: 1px solid var(--agcb-border);
  font-family: var(--agcb-mono);
  font-size: 11.5px;
  color: var(--agcb-fg-2);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

/* Callouts */
.agcb-callout {
  padding: 11px 14px;
  border-radius: 10px;
  border: 1px solid var(--agcb-border);
  font-size: 12.5px;
  line-height: 1.55;
}
.agcb-callout.waiting {
  border-color: color-mix(in srgb, #d97706 38%, transparent);
  background: color-mix(in srgb, #d97706 8%, transparent);
}
.agcb-callout.help {
  border-color: color-mix(in srgb, #9333ea 40%, transparent);
  background: color-mix(in srgb, #9333ea 8%, transparent);
}
.agcb-callout.interrupted {
  border-color: var(--agcb-border-strong);
  background: var(--agcb-surface);
  color: var(--agcb-fg-2);
}
.agcb-callout-title { font-weight: 600; margin-bottom: 4px; color: var(--agcb-fg); }

/* Generic Card (for empty / board / legacy sections) */
.agcb-card {
  padding: 14px 16px;
  border-radius: var(--agcb-r-xl);
  border: 1px solid var(--agcb-border);
  background: var(--agcb-card);
}
.agcb-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.agcb-card-title { font-size: 13px; font-weight: 600; color: var(--agcb-fg); }
.agcb-badge-row { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }

/* Changed N Files Light Card */
.agcb-changed-card {
  border-radius: 12px;
  border: 1px solid var(--agcb-border);
  background: var(--agcb-card);
  overflow: hidden;
  min-width: 0;
  max-width: 100%;
}
.agcb-changed-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.agcb-changed-head:hover { background: var(--agcb-hover); }
.agcb-changed-title { font-size: 13px; font-weight: 600; color: var(--agcb-fg); }
.agcb-changed-totals { display: inline-flex; align-items: center; gap: 8px; }
.agcb-changed-list { border-top: 1px solid var(--agcb-border); display: flex; flex-direction: column; }
.agcb-file-row { border-bottom: 1px solid color-mix(in srgb, var(--agcb-border) 70%, transparent); }
.agcb-file-row:last-child { border-bottom: 0; }
.agcb-file-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease;
}
.agcb-file-btn:hover { background: var(--agcb-hover); }
.agcb-file-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.agcb-file-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  flex: none;
}
.agcb-file-base { font-size: 12.5px; font-weight: 600; color: var(--agcb-fg); white-space: nowrap; flex: none; }
.agcb-file-rel {
  font-family: var(--agcb-mono);
  font-size: 11.5px;
  color: var(--agcb-fg-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.agcb-diff-stats {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-family: var(--agcb-mono);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.agcb-stat-add { color: #16a34a; font-family: var(--agcb-mono); font-size: 11.5px; font-weight: 500; font-variant-numeric: tabular-nums; }
.agcb-stat-del { color: #dc2626; font-family: var(--agcb-mono); font-size: 11.5px; font-weight: 500; font-variant-numeric: tabular-nums; }
.agcb-changed-more {
  width: 100%;
  padding: 7px 14px;
  border: 0;
  border-top: 1px solid var(--agcb-border);
  background: var(--agcb-surface);
  color: var(--agcb-fg-2);
  font-size: 12px;
  cursor: pointer;
}
.agcb-changed-more:hover { background: var(--agcb-hover); color: var(--agcb-fg); }

.agcb-diff-frame {
  margin: 0 12px 10px;
  border-radius: 8px;
  border: 1px solid var(--agcb-border);
  background: var(--agcb-surface);
  overflow: hidden;
  min-width: 0;
  max-width: 100%;
}
.agcb-diff-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--agcb-border);
  background: color-mix(in srgb, var(--agcb-fg) 2.5%, var(--agcb-surface));
  font-family: var(--agcb-mono);
  font-size: 11px;
  color: var(--agcb-fg-3);
}
.agcb-diff-scroll {
  max-height: 280px;
  overflow: auto;
  font-family: var(--agcb-mono);
  font-size: 11.5px;
  line-height: 1.55;
}
.agcb-diff-ln { padding: 1px 10px; white-space: pre; }
.agcb-diff-add { background: var(--dsw-alias-file-diff-added-bg, rgba(22,163,74,0.12)); color: #15803d; }
.agcb-diff-del { background: var(--dsw-alias-file-diff-deleted-bg, rgba(220,38,38,0.12)); color: #b91c1c; }
.agcb-diff-hunk { background: color-mix(in srgb, var(--agcb-accent) 9%, transparent); color: var(--agcb-accent); }
.agcb-diff-meta { color: var(--agcb-fg-3); }

/* Continuous Vertical Rail Timeline (ZERO boxes around thoughts) */
.agcb-trace-sec { margin-top: 4px; display: flex; flex-direction: column; gap: 8px; min-width: 0; max-width: 100%; }
.agcb-trace-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.agcb-trace-title-row { display: inline-flex; align-items: center; gap: 6px; }
.agcb-trace-title { font-size: 13.5px; font-weight: 600; color: var(--agcb-fg); }
.agcb-trace-count { font-size: 12px; color: var(--agcb-fg-3); font-variant-numeric: tabular-nums; }
.agcb-trace-filters { display: inline-flex; align-items: center; gap: 3px; }
.agcb-filter-pill {
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--agcb-fg-2);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.agcb-filter-pill:hover { background: var(--agcb-hover); color: var(--agcb-fg); }
.agcb-filter-pill.active {
  background: var(--agcb-card);
  border-color: var(--agcb-border-strong);
  color: var(--agcb-fg);
  font-weight: 500;
}

.agcb-timeline {
  position: relative;
  display: flex;
  flex-direction: column;
  padding-left: 18px;
  min-width: 0;
  max-width: 100%;
}
.agcb-timeline::before {
  content: "";
  position: absolute;
  left: 5px;
  top: 10px;
  bottom: 10px;
  width: 1px;
  background: var(--agcb-border-strong);
}
.agcb-tl-row { position: relative; display: flex; flex-direction: column; min-width: 0; max-width: 100%; }
.agcb-tl-row::before {
  content: "";
  position: absolute;
  left: -16px;
  top: 10px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--agcb-bg);
  border: 1.5px solid var(--agcb-fg-3);
  z-index: 1;
}
.agcb-tl-row.is-micro::before { border-color: color-mix(in srgb, var(--agcb-fg-3) 60%, transparent); }
.agcb-tl-row.is-error::before { border-color: var(--agcb-error); background: var(--agcb-error); }
.agcb-tl-row.is-nested { padding-left: 2px; }
.agcb-tl-row.is-nested::before { display: none; }

.agcb-tl-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 4px 6px;
  margin: 0 -6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  font-size: 12.5px;
  color: var(--agcb-fg);
  cursor: pointer;
}
.agcb-tl-btn.is-static { cursor: default; }
.agcb-tl-btn:not(.is-static):hover { background: var(--agcb-hover); }
.agcb-tl-verb { color: var(--agcb-fg-3); font-weight: 400; flex: none; }
.agcb-tl-strong {
  color: var(--agcb-fg);
  font-weight: 500;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agcb-tl-preview {
  color: var(--agcb-fg-3);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 0 1 auto;
}
.agcb-tl-chev { color: var(--agcb-fg-3); opacity: 0.65; flex: none; font-size: 12px; line-height: 1; }
.agcb-tl-btn:hover .agcb-tl-chev { opacity: 1; color: var(--agcb-fg-2); }
.agcb-tl-cmd {
  font-family: var(--agcb-mono);
  font-size: 11.5px;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--agcb-surface-2);
  color: var(--agcb-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.agcb-tl-range { font-family: var(--agcb-mono); font-size: 11px; color: var(--agcb-fg-3); flex: none; }
.agcb-tl-children {
  margin: 2px 0 6px 4px;
  padding-left: 10px;
  border-left: 1px solid var(--agcb-border);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  max-width: 100%;
}
.agcb-tl-thought-body {
  margin: 2px 0 8px 4px;
  padding: 6px 12px;
  border-left: 2px solid color-mix(in srgb, var(--agcb-fg) 14%, transparent);
  font-size: 12.5px;
  color: var(--agcb-fg-2);
  line-height: 1.6;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.agcb-tl-mid { margin: 4px 0; }
.agcb-tl-mid-btn {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px dashed var(--agcb-border-strong);
  background: transparent;
  color: var(--agcb-fg-3);
  font-size: 11.5px;
  cursor: pointer;
}
.agcb-tl-mid-btn:hover { background: var(--agcb-hover); color: var(--agcb-fg); }
.agcb-detail-pre {
  margin: 4px 0 8px;
  padding: 8px 10px;
  border-radius: var(--agcb-r-md);
  background: var(--agcb-surface);
  border: 1px solid var(--agcb-border);
  font-family: var(--agcb-mono);
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 260px;
  overflow: auto;
}

/* Summary / Assistant Prose */
.agcb-summary-sec {
  margin-top: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--agcb-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}
.agcb-summary-head { font-size: 13.5px; font-weight: 600; color: var(--agcb-fg); }
.agcb-prose { font-size: 13.5px; line-height: 1.68; color: var(--agcb-fg); overflow-wrap: anywhere; }
.agcb-prose p { margin: 0 0 8px; }
.agcb-prose p:last-child { margin-bottom: 0; }
.agcb-prose ul, .agcb-prose ol { margin: 4px 0 8px; padding-left: 20px; }
.agcb-prose li { margin: 2.5px 0; }
.agcb-prose h1, .agcb-prose h2, .agcb-prose h3, .agcb-prose h4 { margin: 12px 0 6px; font-weight: 600; font-size: 14px; }
.agcb-prose code { font-family: var(--agcb-mono); font-size: 12px; padding: 1px 5px; border-radius: 4px; background: var(--agcb-surface-2); }
.agcb-prose a { color: var(--agcb-accent); text-decoration: none; }
.agcb-prose a:hover { text-decoration: underline; }
.agcb-file-link { color: var(--agcb-accent); }
.agcb-prose pre {
  margin: 6px 0 8px;
  padding: 10px 12px;
  border-radius: var(--agcb-r-md);
  background: var(--agcb-surface);
  border: 1px solid var(--agcb-border);
  font-family: var(--agcb-mono);
  font-size: 12px;
  max-width: 100%;
  overflow-x: auto;
}
.agcb-prose pre code { padding: 0; background: transparent; }
.agcb-md-table-wrap {
  margin: 8px 0 10px;
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--agcb-border);
  border-radius: 8px;
}
.agcb-md-table { width: 100%; border-collapse: collapse; font-size: 12.5px; line-height: 1.5; }
.agcb-md-table th {
  background: var(--agcb-surface);
  font-weight: 600;
  color: var(--agcb-fg);
  text-align: left;
  padding: 6px 10px;
  border-bottom: 1px solid var(--agcb-border);
}
.agcb-md-table td { padding: 6px 10px; border-bottom: 1px solid var(--agcb-border); vertical-align: top; }
.agcb-md-table tbody tr:last-child td { border-bottom: 0; }

/* Members & Team Tasks Grid */
.agcb-page-scroll { flex: 1; overflow-y: auto; padding: 20px 24px; min-width: 0; max-width: 100%; }
.agcb-members-wrap {
  width: 100%;
  max-width: min(var(--agcb-content-width, 1140px), 100%);
  min-width: 0;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.agcb-proj-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.agcb-proj-sec {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.agcb-proj-head {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  margin: 0;
  border: 0;
  border-bottom: 1px solid var(--agcb-border);
  border-radius: 8px 8px 0 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
  min-width: 0;
  transition: background-color 0.12s ease;
}
.agcb-proj-head:hover { background: var(--agcb-hover); }
.agcb-proj-icon { color: var(--agcb-fg-3); display: inline-flex; flex: none; }
.agcb-proj-name { font-size: 13.5px; font-weight: 600; color: var(--agcb-fg); white-space: nowrap; flex: none; }
.agcb-proj-path {
  font-family: var(--agcb-mono);
  font-size: 11px;
  color: var(--agcb-fg-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1 1 auto;
}
.agcb-proj-meta {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--agcb-fg-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex: none;
}
.agcb-proj-chev {
  color: var(--agcb-fg-3);
  display: inline-flex;
  flex: none;
  transition: transform 0.14s ease;
}
.agcb-proj-chev.collapsed { transform: rotate(-90deg); }
.agcb-proj-sec .agcb-grid {
  width: 100%;
  max-width: 100%;
  margin: 0;
  grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
}
.agcb-grid {
  max-width: 1140px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 10px;
}
.agcb-member-run-count {
  font-family: var(--agcb-mono);
  font-size: 10.5px;
  color: var(--agcb-fg-3);
  padding: 0 5px;
  height: 16px;
  border-radius: 999px;
  background: var(--agcb-surface-2);
  display: inline-flex;
  align-items: center;
  flex: none;
}
.agcb-member-card {
  padding: 13px 14px;
  border-radius: 12px;
  border: 1px solid var(--agcb-border);
  background: var(--agcb-card);
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}
.agcb-member-card:hover {
  background: var(--agcb-card-hover);
  border-color: var(--agcb-border-strong);
}
.agcb-member-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
.agcb-member-info { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.agcb-member-name { font-size: 13px; font-weight: 600; color: var(--agcb-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agcb-member-sub { font-size: 11.5px; color: var(--agcb-fg-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* Shared Board View */
.agcb-board-wrap { width: 100%; max-width: min(var(--agcb-content-width, 900px), 100%); min-width: 0; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
.agcb-board-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: 12px;
  background: var(--agcb-surface);
  border: 1px solid var(--agcb-border);
}
.agcb-channel-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.agcb-ch-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--agcb-border);
  background: var(--agcb-card);
  color: var(--agcb-fg-2);
  font-size: 12px;
  cursor: pointer;
}
.agcb-ch-btn.active {
  border-color: var(--agcb-accent);
  background: color-mix(in srgb, var(--agcb-accent) 12%, transparent);
  color: var(--agcb-accent);
  font-weight: 600;
}
.agcb-board-stream {
  display: flex;
  flex-direction: column;
}
.agcb-board-row {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: 0 10px;
  padding: 11px 4px;
  align-items: start;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--agcb-border);
  border-radius: 0;
}
.agcb-board-row:last-child { border-bottom: 0; }
.agcb-board-row.is-help {
  box-shadow: inset 2px 0 0 color-mix(in srgb, #9333ea 55%, transparent);
  background: color-mix(in srgb, #9333ea 5%, transparent);
  padding-left: 8px;
}
.agcb-board-avatar { width: 32px; height: 32px; }
.agcb-board-main { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.agcb-board-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  color: var(--agcb-fg-3);
}
.agcb-board-who {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
}
.agcb-board-author { color: var(--agcb-fg); font-weight: 600; font-size: 12.5px; }
.agcb-board-recipients { color: var(--agcb-fg-3); font-size: 12px; }
.agcb-board-recipient { color: var(--agcb-accent); font-weight: 500; }
.agcb-board-ch {
  font-family: var(--agcb-mono);
  font-size: 11px;
  color: var(--agcb-fg-3);
}
.agcb-board-meta {
  margin-left: auto;
  flex: none;
  white-space: nowrap;
  font-family: var(--agcb-mono);
  font-size: 11px;
  color: var(--agcb-fg-3);
  font-variant-numeric: tabular-nums;
}
.agcb-board-body {
  font-size: 13px;
  line-height: 1.55;
  color: var(--agcb-fg-2);
  white-space: pre-wrap;
  word-break: break-word;
}
.agcb-board-body.clamped {
  max-height: 7.8em;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 72%, transparent);
  mask-image: linear-gradient(to bottom, #000 72%, transparent);
}
.agcb-board-more-btn {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  margin-top: 2px;
  padding: 1px 6px;
  border: 0;
  border-radius: var(--agcb-r-sm);
  background: transparent;
  color: var(--agcb-accent);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.agcb-board-more-btn:hover { background: var(--agcb-hover); }
.agcb-jump-latest {
  position: sticky;
  bottom: 14px;
  align-self: flex-end;
  margin-top: -8px;
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--agcb-border-strong);
  background: var(--agcb-card);
  color: var(--agcb-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  box-shadow: var(--dsw-shadow-lv1, 0 4px 12px rgba(15,23,42,0.12));
  transition: background-color 0.12s ease, border-color 0.12s ease;
}
.agcb-jump-latest:hover {
  background: var(--agcb-surface);
  border-color: var(--agcb-accent);
  color: var(--agcb-accent);
}
.agcb-mention { color: var(--agcb-accent); font-weight: 600; }
.agcb-toast {
  position: fixed;
  right: 22px;
  bottom: 20px;
  z-index: 60;
  padding: 8px 14px;
  border-radius: var(--agcb-r-lg);
  background: var(--agcb-fg);
  color: var(--agcb-bg);
  font-size: 12px;
  box-shadow: 0 6px 20px rgba(0,0,0,0.18);
}
`;

export function ensureCollabStyles(): void {
  if (typeof document === 'undefined' || !document.head) return;
  const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_TAG_ID)}]`);
  if (existing) {
    if (existing.textContent !== BOARD_CSS) existing.textContent = BOARD_CSS;
    return;
  }
  const tag = document.createElement('style');
  tag.dataset.plugin = 'dsh-agy-collab-board';
  tag.dataset.pluginCss = STYLE_TAG_ID;
  tag.textContent = BOARD_CSS;
  document.head.appendChild(tag);
}
