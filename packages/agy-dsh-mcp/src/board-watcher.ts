import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import {
  advanceMemberDeliveredSeq,
  getCollabPaths,
  readBoardMessages,
  readBoardRoster,
  shouldWakeMember,
  type BoardMember,
  type BoardMessage,
  type BoardMessageKind,
} from '@agy-dsh-collab/shared';

export interface BoardWatcherOptions {
  collabHome?: string;
  pollIntervalMs?: number;
  onWakeDshMember: (member: BoardMember, message: BoardMessage) => Promise<void>;
  onHelpSignal: (member: BoardMember | undefined, message: BoardMessage) => Promise<void>;
}

export interface WaitBoardOptions {
  boardId: string;
  afterSeq?: number;
  forMember?: string;
  channel?: string;
  kinds?: BoardMessageKind[];
  timeoutMs?: number;
}

/**
 * Pure 0-token local event router for Cross-Engine Shared Message Boards.
 * Watches `<AGY_DSH_COLLAB_HOME>/boards/<boardId>/` via `fs.watch` (+ unref'd fallback timer),
 * auto-wakes `@<dshMember>` / `@all` / `@#<channel>` via `dsh_send_message`, and escalates `help` signals.
 */
export class BoardWatcher {
  private readonly collabHome?: string;
  private readonly pollIntervalMs: number;
  private readonly onWakeDshMember: BoardWatcherOptions['onWakeDshMember'];
  private readonly onHelpSignal: BoardWatcherOptions['onHelpSignal'];
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly scanning = new Set<string>();
  private readonly scanPromises = new Map<string, Promise<void>>();
  private readonly rescanNeeded = new Set<string>();
  private readonly handledHelpSeqs = new Set<string>();
  private readonly emitter = new EventEmitter();

  constructor(options: BoardWatcherOptions) {
    this.collabHome = options.collabHome;
    this.pollIntervalMs = options.pollIntervalMs ?? 700;
    this.onWakeDshMember = options.onWakeDshMember;
    this.onHelpSignal = options.onHelpSignal;
    this.emitter.setMaxListeners(100);
  }

  watchBoard(boardId: string): void {
    const cleanId = boardId.trim();
    if (!cleanId || this.timers.has(cleanId)) return;

    const paths = getCollabPaths(this.collabHome);
    const boardDir = paths.boardDir(cleanId);
    fs.mkdirSync(boardDir, { recursive: true });

    try {
      const watchDir =
        typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(boardDir) : fs.realpathSync(boardDir);
      const watcher = fs.watch(watchDir, () => {
        void this.scanBoard(cleanId);
      });
      watcher.on('error', () => undefined);
      this.watchers.set(cleanId, watcher);
    } catch {
      // Fallback interval still drives scans on platforms where fs.watch fails
    }

    const timer = setInterval(() => {
      void this.scanBoard(cleanId);
    }, this.pollIntervalMs);
    timer.unref?.();
    this.timers.set(cleanId, timer);

    void this.scanBoard(cleanId);
  }

  // A running SDK queues each prompt as another billable turn. Wait until it is idle so
  // its own board_read calls can consume messages first. Deliver one unread directive
  // at a time, giving the next turn a chance to read other outstanding messages.
  async deliverAtIdle(boardId: string, name: string, taskId: string): Promise<boolean> {
    const member = readBoardRoster(boardId, this.collabHome).members[name];
    if (!member || member.taskId !== taskId || member.status !== 'active') return false;
    const messages = readBoardMessages(boardId, { since: member.deliveredSeq, limit: Number.MAX_SAFE_INTEGER }, this.collabHome);
    for (const msg of messages) {
      if (!shouldWakeMember(member, msg)) continue;
      if (!advanceMemberDeliveredSeq(boardId, name, msg.seq, this.collabHome, taskId)) continue;
      await this.onWakeDshMember(member, msg);
      return true;
    }
    return false;
  }

  async scanBoard(boardId: string): Promise<void> {
    const cleanId = boardId.trim();
    if (!cleanId) return;
    if (this.scanning.has(cleanId)) {
      this.rescanNeeded.add(cleanId);
      const activeScan = this.scanPromises.get(cleanId);
      if (activeScan) {
        await activeScan.catch(() => undefined);
      }
      return;
    }

    this.scanning.add(cleanId);
    const runPromise = (async () => {
      try {
        const roster = readBoardRoster(cleanId, this.collabHome);
        const members = Object.values(roster.members);
        const dshMembers = members.filter((m) => m.kind === 'dsh' && Boolean(m.taskId));
        const minCursor =
          dshMembers.length > 0 ? Math.min(...dshMembers.map((m) => m.deliveredSeq || 0)) : 0;

        const messages = readBoardMessages(cleanId, { since: minCursor, limit: 100 }, this.collabHome);
        for (const msg of messages) {
          if (msg.kind === 'help' && msg.authorKind === 'dsh') {
            const key = `${cleanId}:${msg.seq}`;
            if (!this.handledHelpSeqs.has(key)) {
              this.handledHelpSeqs.add(key);
              const authorMember = roster.members[msg.author];
              await this.onHelpSignal(authorMember, msg).catch(() => undefined);
            }
          }

          for (const member of dshMembers) {
            if (msg.seq <= (member.deliveredSeq || 0)) continue;
            if (member.status === 'active' || !shouldWakeMember(member, msg)) continue;
            const claimed = advanceMemberDeliveredSeq(cleanId, member.name, msg.seq, this.collabHome, member.taskId);
            if (!claimed) continue;
            member.deliveredSeq = msg.seq;
            // A successful resume owns the remaining messages until its next idle boundary.
            member.status = 'active';
            await this.onWakeDshMember(member, msg).catch(() => undefined);
          }

          this.emitter.emit(`msg:${cleanId}`, msg);
        }
      } finally {
        this.scanning.delete(cleanId);
        this.scanPromises.delete(cleanId);
        if (this.rescanNeeded.has(cleanId)) {
          this.rescanNeeded.delete(cleanId);
          queueMicrotask(() => void this.scanBoard(cleanId));
        }
      }
    })();
    this.scanPromises.set(cleanId, runPromise);
    await runPromise;
  }

  /**
   * Wait (with 0 LLM tokens) until a board message matching the filter arrives or `timeoutMs` elapses.
   */
  async waitForBoardMessage(opts: WaitBoardOptions): Promise<{
    timedOut: boolean;
    messages: BoardMessage[];
    lastSeq: number;
  }> {
    const cleanId = opts.boardId.trim();
    const afterSeq = opts.afterSeq ?? 0;
    const timeoutMs = Math.max(50, opts.timeoutMs ?? 60_000);

    const check = () =>
      readBoardMessages(
        cleanId,
        {
          since: afterSeq,
          channel: opts.channel,
          forMember: opts.forMember,
          kinds: opts.kinds,
          limit: 50,
        },
        this.collabHome,
      );

    const immediate = check();
    if (immediate.length > 0) {
      return {
        timedOut: false,
        messages: immediate,
        lastSeq: immediate[immediate.length - 1]!.seq,
      };
    }

    this.watchBoard(cleanId);

    return new Promise((resolve) => {
      let settled = false;
      const done = (timedOut: boolean, msgs: BoardMessage[]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.emitter.off(`msg:${cleanId}`, onMessage);
        resolve({
          timedOut,
          messages: msgs,
          lastSeq: msgs.length > 0 ? msgs[msgs.length - 1]!.seq : afterSeq,
        });
      };

      const onMessage = () => {
        const hit = check();
        if (hit.length > 0) {
          done(false, hit);
        }
      };

      const timer = setTimeout(() => {
        const hit = check();
        done(hit.length === 0, hit);
      }, timeoutMs);
      timer.unref?.();

      this.emitter.on(`msg:${cleanId}`, onMessage);
      // Re-check once after listener registration to prevent lost wakeups
      onMessage();
    });
  }

  stopAll(): void {
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
    this.emitter.removeAllListeners();
  }
}
