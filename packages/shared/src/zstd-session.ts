import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { encodeSegment, isStrictlyInsideDir } from './paths.js';
import { emptyTokenUsage, type TokenUsageSummary } from './schema.js';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export interface TurnTokenBreakdown {
  turn: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface SessionTokenReport {
  filePath: string;
  frames: number;
  eventCount: number;
  usage: TokenUsageSummary;
  turns: TurnTokenBreakdown[];
}

export interface RawSessionEvent {
  type?: string;
  time?: number;
  seq?: number;
  data?: Record<string, unknown>;
}

/**
 * Decode a multi-frame zstd JSONL file (`session.v4.jsonl.zstd`) or plain `session.v4.jsonl`.
 */
export function readDshSessionEvents(filePath: string): { events: RawSessionEvent[]; frames: number } {
  const buf = fs.readFileSync(filePath);
  let text = '';
  let frames = 0;

  if (filePath.endsWith('.zstd') || (buf.length >= 4 && buf.compare(ZSTD_MAGIC, 0, 4, 0, 4) === 0)) {
    const offsets: number[] = [];
    for (let i = 0; i <= buf.length - 4; i++) {
      if (buf.compare(ZSTD_MAGIC, 0, 4, i, i + 4) === 0) {
        offsets.push(i);
      }
    }
    frames = offsets.length;
    const parts: string[] = [];
    for (let i = 0; i < offsets.length; i++) {
      const start = offsets[i]!;
      const end = i + 1 < offsets.length ? offsets[i + 1]! : buf.length;
      try {
        parts.push(zlib.zstdDecompressSync(buf.subarray(start, end)).toString('utf8'));
      } catch {
        // Ignore trailing partial/corrupt frame just like reports/session-tokens.mjs
      }
    }
    text = parts.join('');
  } else {
    frames = 1;
    text = buf.toString('utf8');
  }

  const events: RawSessionEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed) as RawSessionEvent);
    } catch {
      // Skip malformed JSONL lines
    }
  }
  return { events, frames };
}

/**
 * Locate `session.v4.jsonl.zstd` or `session.v4.jsonl` for a sessionId inside `dshSessionsDir`.
 */
export function findSessionLogFile(dshSessionsDir: string, sessionId: string): string | undefined {
  if (!fs.existsSync(dshSessionsDir) || !sessionId) return undefined;
  const candidates = new Set([sessionId, encodeSegment(sessionId)]);
  const workspaces = fs.readdirSync(dshSessionsDir, { withFileTypes: true });
  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue;
    const wsDir = path.join(dshSessionsDir, ws.name);
    if (!isStrictlyInsideDir(dshSessionsDir, wsDir)) continue;
    for (const seg of candidates) {
      const sessionDir = path.join(wsDir, seg);
      if (!isStrictlyInsideDir(dshSessionsDir, sessionDir) || !fs.existsSync(sessionDir)) continue;
      for (const fileName of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
        const candidate = path.join(sessionDir, fileName);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

/**
 * Compute aggregate and per-turn token usage from a DSH session persistence file.
 */
export function readSessionTokenUsage(filePath: string): SessionTokenReport {
  const { events, frames } = readDshSessionEvents(filePath);
  const usage = emptyTokenUsage();
  const perTurn = new Map<number, TurnTokenBreakdown>();

  for (const event of events) {
    if (event.type !== 'assistant/message') continue;
    const data = event.data as { turn?: number; usage?: Record<string, unknown> } | undefined;
    const u = data?.usage;
    if (!u || typeof u !== 'object') continue;

    const turnNum = typeof data.turn === 'number' ? data.turn : 0;
    const turnRow = perTurn.get(turnNum) ?? {
      turn: turnNum,
      steps: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    };

    const inTok = numberField(u.inputTokens);
    const outTok = numberField(u.outputTokens);
    const cacheRead = numberField(u.cacheReadTokens);
    const cacheWrite = numberField(u.cacheWriteTokens);
    const reasoning = numberField(u.reasoningTokens);
    const total = typeof u.totalTokens === 'number'
      ? u.totalTokens
      : inTok + outTok + cacheRead + cacheWrite;

    turnRow.steps += 1;
    turnRow.inputTokens += inTok;
    turnRow.outputTokens += outTok;
    turnRow.cacheReadTokens += cacheRead;
    turnRow.cacheWriteTokens += cacheWrite;
    turnRow.reasoningTokens += reasoning;
    turnRow.totalTokens += total;
    perTurn.set(turnNum, turnRow);

    usage.steps += 1;
    usage.inputTokens += inTok;
    usage.outputTokens += outTok;
    usage.cacheReadTokens += cacheRead;
    usage.cacheWriteTokens += cacheWrite;
    usage.reasoningTokens += reasoning;
    usage.totalTokens += total;
  }

  const turns = [...perTurn.values()].sort((a, b) => a.turn - b.turn);
  usage.turns = turns.length;

  return {
    filePath,
    frames,
    eventCount: events.length,
    usage,
    turns,
  };
}

function numberField(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}
