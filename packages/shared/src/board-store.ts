import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getCollabPaths } from './paths.js';
import { writeFileAtomicSync } from './store.js';
import type {
  BoardHelpPayload,
  BoardMember,
  BoardMessage,
  BoardMessageKind,
  BoardRosterFile,
  BoardSummary,
} from './schema.js';

const MAX_BODY_CHARS = 16_000;
const LOCK_STALE_MS = 10_000;
const LOCK_TIMEOUT_MS = 3_000;

export function normalizeBoardChannel(raw?: string): string {
  return String(raw ?? '').trim().replace(/^#+/, '') || 'main';
}

export function withBoardLockSync<T>(boardDir: string, fn: () => T): T {
  fs.mkdirSync(boardDir, { recursive: true });
  const lockPath = path.join(boardDir, '.lock');
  const start = Date.now();
  let fd: number | undefined;

  while (fd === undefined) {
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        // Lock was released concurrently
      }
      if (Date.now() - start > LOCK_TIMEOUT_MS) {
        throw new Error(`Timed out acquiring board lock at ${lockPath}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12);
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Extract `@name`, `@all`, and `@#channel` mentions from body text + explicit list.
 */
export function parseMentions(body: string, explicit?: readonly string[]): string[] {
  const out = new Set<string>();
  const addMention = (raw: string) => {
    const t = raw.trim();
    if (!t) return;
    out.add(t.startsWith('@') ? t : `@${t}`);
  };
  for (const m of explicit ?? []) addMention(m);
  const re = /(?:^|[\s,;(])(@(?:#?[A-Za-z0-9][A-Za-z0-9._-]{0,63}))/g;
  for (const match of body.matchAll(re)) {
    if (match[1]) out.add(match[1]);
  }
  return [...out];
}

function readRosterUnlocked(rosterPath: string, boardId: string): BoardRosterFile {
  if (!fs.existsSync(rosterPath)) {
    return { version: 1, boardId, updatedAt: new Date(0).toISOString(), members: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(rosterPath, 'utf8')) as Partial<BoardRosterFile>;
    return {
      version: 1,
      boardId,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      members: raw.members && typeof raw.members === 'object' ? raw.members : {},
    };
  } catch {
    return { version: 1, boardId, updatedAt: new Date(0).toISOString(), members: {} };
  }
}

export function readBoardRoster(boardId: string, homeOverride?: string): BoardRosterFile {
  const paths = getCollabPaths(homeOverride);
  return readRosterUnlocked(paths.boardMembersPath(boardId), boardId);
}

export function upsertBoardMember(
  boardId: string,
  memberInput: Omit<BoardMember, 'updatedAt' | 'deliveredSeq'> & { deliveredSeq?: number },
  homeOverride?: string,
): BoardMember {
  const paths = getCollabPaths(homeOverride);
  const boardDir = paths.boardDir(boardId);
  const rosterPath = paths.boardMembersPath(boardId);

  return withBoardLockSync(boardDir, () => {
    const roster = readRosterUnlocked(rosterPath, boardId);
    const prev = roster.members[memberInput.name];
    const nowIso = new Date().toISOString();
    const member: BoardMember = {
      ...(prev ?? {}),
      ...memberInput,
      channel: normalizeBoardChannel(memberInput.channel || prev?.channel),
      deliveredSeq: memberInput.deliveredSeq ?? prev?.deliveredSeq ?? 0,
      updatedAt: nowIso,
    };
    if (prev?.taskId !== member.taskId) delete member.readSeqs;
    roster.members[member.name] = member;
    roster.updatedAt = nowIso;
    writeFileAtomicSync(rosterPath, JSON.stringify(roster, null, 2) + '\n');
    return member;
  });
}

/** Reports are visible to readers but citing a peer in a report does not assign them another turn. */
export function shouldWakeMember(member: BoardMember, msg: BoardMessage): boolean {
  if (msg.author === member.name || member.status === 'interrupted' || msg.kind === 'report') return false;
  const direct = msg.mentions.includes(`@${member.name}`);
  if (member.status === 'needs_assistance') {
    return direct && (msg.authorKind === 'boss' || msg.authorKind === 'supervisor');
  }
  return direct || msg.mentions.includes('@all') || msg.mentions.includes(`@#${member.channel}`);
}

/** Only the worker's own MCP tool acknowledges reads. UI and supervisor queries stay observational. */
export function acknowledgeBoardRead(
  boardId: string, name: string, taskId: string, messages: BoardMessage[], homeOverride?: string,
): void {
  if (!messages.length) return;
  const paths = getCollabPaths(homeOverride);
  const rosterPath = paths.boardMembersPath(boardId);
  withBoardLockSync(paths.boardDir(boardId), () => {
    const roster = readRosterUnlocked(rosterPath, boardId);
    const member = roster.members[name];
    if (!member || member.taskId !== taskId || member.kind !== 'dsh') return;
    const read = new Set(member.readSeqs);
    for (const msg of messages) {
      if (msg.boardId === boardId && msg.seq > member.deliveredSeq && shouldWakeMember(member, msg)) read.add(msg.seq);
    }
    if (read.size === (member.readSeqs?.length ?? 0)) return;
    member.readSeqs = [...read];
    writeFileAtomicSync(rosterPath, JSON.stringify(roster, null, 2) + '\n');
  });
}

export function advanceMemberDeliveredSeq(
  boardId: string,
  memberName: string,
  seq: number,
  homeOverride?: string,
  expectedTaskId?: string,
): boolean {
  const paths = getCollabPaths(homeOverride);
  const boardDir = paths.boardDir(boardId);
  const rosterPath = paths.boardMembersPath(boardId);

  return withBoardLockSync(boardDir, () => {
    const roster = readRosterUnlocked(rosterPath, boardId);
    const member = roster.members[memberName];
    if (!member || member.deliveredSeq >= seq || (expectedTaskId && member.taskId !== expectedTaskId)) return false;
    const alreadyRead = member.readSeqs?.includes(seq);
    if (member.readSeqs) {
      member.readSeqs = member.readSeqs.filter((n) => n > seq);
      if (!member.readSeqs.length) delete member.readSeqs;
    }
    member.deliveredSeq = seq;
    member.updatedAt = new Date().toISOString();
    roster.updatedAt = member.updatedAt;
    writeFileAtomicSync(rosterPath, JSON.stringify(roster, null, 2) + '\n');
    return !alreadyRead;
  });
}

function readAllMessagesRaw(messagesPath: string): BoardMessage[] {
  if (!fs.existsSync(messagesPath)) return [];
  const lines = fs.readFileSync(messagesPath, 'utf8').split(/\r?\n/);
  const out: BoardMessage[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as BoardMessage);
    } catch {
      // ignore partial line
    }
  }
  return out;
}

export interface PostBoardMessageInput {
  boardId: string;
  author: string;
  authorKind: BoardMessage['authorKind'];
  body: string;
  channel?: string;
  kind?: BoardMessageKind;
  mentions?: string[];
  taskId?: string;
  helpPayload?: BoardHelpPayload;
}

export function postBoardMessage(input: PostBoardMessageInput, homeOverride?: string): BoardMessage {
  const paths = getCollabPaths(homeOverride);
  const boardDir = paths.boardDir(input.boardId);
  const messagesPath = paths.boardMessagesPath(input.boardId);
  const rosterPath = paths.boardMembersPath(input.boardId);

  const trimmedBody =
    input.body.length <= MAX_BODY_CHARS
      ? input.body
      : `${input.body.slice(0, MAX_BODY_CHARS)}\n\n... [truncated ${input.body.length - MAX_BODY_CHARS} chars]`;

  return withBoardLockSync(boardDir, () => {
    const existing = readAllMessagesRaw(messagesPath);
    const lastSeq = existing.length > 0 ? existing[existing.length - 1]!.seq : 0;
    const seq = lastSeq + 1;
    const channel = normalizeBoardChannel(input.channel);
    const mentions = parseMentions(trimmedBody, input.mentions);
    const kind: BoardMessageKind = input.kind ?? (input.helpPayload ? 'help' : 'post');
    const nowIso = new Date().toISOString();

    const msg: BoardMessage = {
      seq,
      id: `msg_${randomUUID().slice(0, 12)}`,
      boardId: input.boardId,
      timestamp: nowIso,
      author: input.author.trim() || 'anonymous',
      authorKind: input.authorKind,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      channel,
      mentions,
      kind,
      body: trimmedBody,
      ...(input.helpPayload ? { helpPayload: input.helpPayload } : {}),
    };

    fs.appendFileSync(messagesPath, JSON.stringify(msg) + '\n', 'utf8');

    const roster = readRosterUnlocked(rosterPath, input.boardId);
    const existingMember = roster.members[msg.author];
    if (existingMember) {
      if (kind === 'help') existingMember.status = 'needs_assistance';
      existingMember.updatedAt = nowIso;
      roster.updatedAt = nowIso;
      writeFileAtomicSync(rosterPath, JSON.stringify(roster, null, 2) + '\n');
    }

    return msg;
  });
}

export interface ReadBoardMessagesFilter {
  since?: number;
  channel?: string;
  forMember?: string;
  kinds?: BoardMessageKind[];
  limit?: number;
}

export function readBoardMessages(
  boardId: string,
  filter: ReadBoardMessagesFilter = {},
  homeOverride?: string,
): BoardMessage[] {
  const paths = getCollabPaths(homeOverride);
  const all = readAllMessagesRaw(paths.boardMessagesPath(boardId));
  const since = typeof filter.since === 'number' && Number.isFinite(filter.since) ? filter.since : 0;
  const channel = filter.channel?.trim() ? normalizeBoardChannel(filter.channel) : undefined;
  const forMember = filter.forMember?.trim();
  const kindSet = filter.kinds?.length ? new Set(filter.kinds) : undefined;
  const roster = forMember ? readRosterUnlocked(paths.boardMembersPath(boardId), boardId) : undefined;
  const memberChannel =
    forMember && roster?.members[forMember]?.channel
      ? normalizeBoardChannel(roster.members[forMember].channel)
      : undefined;

  let filtered = all.filter((m) => {
    if (m.seq <= since) return false;
    if (kindSet && !kindSet.has(m.kind)) return false;

    const msgChannel = normalizeBoardChannel(m.channel);
    const hitsAll = m.mentions.includes('@all');
    const hitsMember = Boolean(
      forMember && (m.author === forMember || m.mentions.includes(`@${forMember}`) || (memberChannel && m.mentions.includes(`@#${memberChannel}`))),
    );
    const hitsChannel = Boolean(channel && (msgChannel === channel || m.mentions.includes(`@#${channel}`)));

    if (channel && forMember) {
      return hitsChannel || hitsMember || hitsAll;
    }
    if (channel) {
      return hitsChannel || hitsAll;
    }
    if (forMember) {
      return hitsMember || hitsAll || msgChannel === memberChannel;
    }
    return true;
  });

  const limit = typeof filter.limit === 'number' && filter.limit > 0 ? Math.trunc(filter.limit) : 50;
  if (filtered.length > limit) {
    filtered = filtered.slice(filtered.length - limit);
  }
  return filtered;
}

export function listBoards(homeOverride?: string): BoardSummary[] {
  const paths = getCollabPaths(homeOverride);
  if (!fs.existsSync(paths.boardsDir)) return [];

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(paths.boardsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: BoardSummary[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const boardId = ent.name;
    const messages = readAllMessagesRaw(paths.boardMessagesPath(boardId));
    const roster = readRosterUnlocked(paths.boardMembersPath(boardId), boardId);
    const channels = new Set<string>();
    let activeHelpCount = 0;
    for (const m of messages) {
      if (m.channel) channels.add(normalizeBoardChannel(m.channel));
      if (m.kind === 'help') activeHelpCount += 1;
    }
    const members = Object.values(roster.members);
    for (const mem of members) {
      if (mem.channel) channels.add(normalizeBoardChannel(mem.channel));
    }
    const lastMsgTs = messages.length > 0 ? messages[messages.length - 1]!.timestamp : '';
    const updatedAt =
      Date.parse(lastMsgTs) >= Date.parse(roster.updatedAt)
        ? lastMsgTs || roster.updatedAt
        : roster.updatedAt;

    out.push({
      boardId,
      messageCount: messages.length,
      lastSeq: messages.length > 0 ? messages[messages.length - 1]!.seq : 0,
      channels: [...channels].sort(),
      activeHelpCount,
      members,
      updatedAt,
    });
  }

  return out.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
}

export function getBoardsDirSignature(homeOverride?: string): string {
  const paths = getCollabPaths(homeOverride);
  if (!fs.existsSync(paths.boardsDir)) return 'none';
  const parts: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(paths.boardsDir, { withFileTypes: true });
  } catch {
    return 'none';
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    for (const file of ['messages.jsonl', 'members.json']) {
      try {
        const st = fs.statSync(path.join(paths.boardsDir, ent.name, file));
        parts.push(`${ent.name}/${file}:${Math.trunc(st.mtimeMs)}:${st.size}`);
      } catch {
        // ignore missing
      }
    }
  }
  parts.sort();
  return parts.join('|') || 'none';
}
