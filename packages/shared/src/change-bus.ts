import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAntigravityConfigPath } from './antigravity-settings.js';
import { ensureCollabDirs, getCollabPaths, resolveCollabHome } from './paths.js';

export type ChangeScope = 'runs' | 'boards' | 'all';

export interface CollabChangeEvent {
  rev: number;
  scope: ChangeScope;
  ts: number;
}

export interface WaitForChangeResult {
  changed: boolean;
  rev: number;
  scope: ChangeScope | 'timeout';
}

const DEBOUNCE_MS = 40;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30_000;

function canonicalizeDir(dirPath: string): string {
  try {
    return fs.realpathSync.native(dirPath);
  } catch {
    return dirPath;
  }
}

function mergeScopes(a: ChangeScope | undefined, b: ChangeScope): ChangeScope {
  if (!a || a === b) return b;
  return 'all';
}

export class CollabChangeBus {
  private readonly emitter = new EventEmitter();
  private readonly watchers: fs.FSWatcher[] = [];
  private rev = 0;
  private pendingScope: ChangeScope | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(collabHome?: string) {
    this.emitter.setMaxListeners(128);
    const paths = ensureCollabDirs(collabHome);
    fs.mkdirSync(paths.boardsDir, { recursive: true });
    fs.mkdirSync(paths.sessionsDir, { recursive: true });
    this.watchDir(paths.runsDir, 'runs');
    this.watchDir(paths.boardsDir, 'boards');
    this.watchTree(paths.sessionsDir, 'runs');
    this.watchConfigFile(paths.configPath);
    this.watchConfigFile(resolveAntigravityConfigPath());
  }

  private watchTree(dirPath: string, scope: 'runs' | 'boards'): void {
    try {
      const watchTarget = canonicalizeDir(dirPath);
      const watcher = fs.watch(watchTarget, { recursive: true }, () => {
        this.scheduleBump(scope);
      });
      watcher.on('error', () => {
        // Ignore transient watch errors on Windows/teardown
      });
      watcher.unref?.();
      this.watchers.push(watcher);
    } catch {
      this.watchDir(dirPath, scope);
    }
  }

  private watchConfigFile(filePath: string): void {
    try {
      const dir = path.dirname(filePath);
      const base = path.basename(filePath).toLowerCase();
      if (!fs.existsSync(dir)) return;
      const watchTarget = canonicalizeDir(dir);
      const watcher = fs.watch(watchTarget, { recursive: false }, (_eventType, filename) => {
        if (!filename || String(filename).toLowerCase() === base) {
          this.scheduleBump('runs');
        }
      });
      watcher.on('error', () => {
        // Ignore transient watch errors on Windows/teardown
      });
      watcher.unref?.();
      this.watchers.push(watcher);
    } catch {
      // Fallback: unchanged if config parent dir cannot be watched
    }
  }

  private watchDir(dirPath: string, scope: 'runs' | 'boards'): void {
    try {
      // Canonicalize with realpathSync.native to prevent libuv fs-event.c 8.3 short-path assertion crash on Windows
      const watchTarget = canonicalizeDir(dirPath);
      const watcher = fs.watch(watchTarget, { recursive: false }, () => {
        this.scheduleBump(scope);
      });
      watcher.on('error', () => {
        // Ignore transient watch errors on Windows/teardown
      });
      watcher.unref?.();
      this.watchers.push(watcher);
    } catch {
      // Fallback: in-process notify() still wakes listeners even if OS watch unavailable
    }
  }

  private scheduleBump(scope: 'runs' | 'boards'): void {
    if (this.closed) return;
    this.pendingScope = mergeScopes(this.pendingScope, scope);
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      const merged = this.pendingScope ?? scope;
      this.pendingScope = undefined;
      this.bump(merged);
    }, DEBOUNCE_MS);
    this.debounceTimer.unref?.();
  }

  private bump(scope: ChangeScope): number {
    if (this.closed) return this.rev;
    this.rev += 1;
    const ev: CollabChangeEvent = {
      rev: this.rev,
      scope,
      ts: Date.now(),
    };
    this.emitter.emit('change', ev);
    return this.rev;
  }

  getRev(): number {
    return this.rev;
  }

  notify(scope: ChangeScope = 'all'): number {
    if (this.closed) return this.rev;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
      const merged = mergeScopes(this.pendingScope, scope);
      this.pendingScope = undefined;
      return this.bump(merged);
    }
    return this.bump(scope);
  }

  subscribe(listener: (ev: CollabChangeEvent) => void): () => void {
    if (this.closed) return () => {};
    this.emitter.on('change', listener);
    return () => {
      this.emitter.off('change', listener);
    };
  }

  waitForChange(
    sinceRev: number,
    timeoutMs = 25_000,
    signal?: AbortSignal,
  ): Promise<WaitForChangeResult> {
    if (this.rev > sinceRev) {
      return Promise.resolve({
        changed: true,
        rev: this.rev,
        scope: 'all',
      });
    }
    if (this.closed || signal?.aborted) {
      return Promise.resolve({
        changed: false,
        rev: this.rev,
        scope: 'timeout',
      });
    }

    const clamped = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.trunc(timeoutMs || 25_000)));

    return new Promise<WaitForChangeResult>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        this.emitter.off('change', onChange);
        this.emitter.off('close', onClose);
        signal?.removeEventListener('abort', onAbort);
      };

      const finish = (res: WaitForChangeResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };

      const onChange = (ev: CollabChangeEvent) => {
        if (ev.rev > sinceRev) {
          finish({ changed: true, rev: ev.rev, scope: ev.scope });
        }
      };

      const onClose = () => {
        finish({ changed: false, rev: this.rev, scope: 'timeout' });
      };

      const onAbort = () => {
        finish({ changed: false, rev: this.rev, scope: 'timeout' });
      };

      this.emitter.on('change', onChange);
      this.emitter.once('close', onClose);
      signal?.addEventListener('abort', onAbort, { once: true });

      timer = setTimeout(() => {
        finish({ changed: false, rev: this.rev, scope: 'timeout' });
      }, clamped);
      timer.unref?.();
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    this.pendingScope = undefined;
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers.length = 0;
    this.emitter.emit('close');
    this.emitter.removeAllListeners();
  }
}

const busesByRoot = new Map<string, CollabChangeBus>();

function busKeyForHome(collabHome?: string): string {
  const paths = getCollabPaths(resolveCollabHome(collabHome));
  try {
    fs.mkdirSync(paths.root, { recursive: true });
    return canonicalizeDir(paths.root).toLowerCase();
  } catch {
    return paths.root.toLowerCase();
  }
}

export function getCollabChangeBus(collabHome?: string): CollabChangeBus {
  const key = busKeyForHome(collabHome);
  let bus = busesByRoot.get(key);
  if (!bus) {
    bus = new CollabChangeBus(collabHome);
    busesByRoot.set(key, bus);
  }
  return bus;
}

export function notifyCollabChange(collabHome?: string, scope: ChangeScope = 'all'): void {
  if (busesByRoot.size === 0) return;
  const key = busKeyForHome(collabHome);
  const bus = busesByRoot.get(key);
  bus?.notify(scope);
}

export function closeCollabChangeBus(collabHome?: string): void {
  const key = busKeyForHome(collabHome);
  const bus = busesByRoot.get(key);
  if (bus) {
    bus.close();
    busesByRoot.delete(key);
  }
}
