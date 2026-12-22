import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  advanceMemberDeliveredSeq,
  getBoardsDirSignature,
  listBoards,
  normalizeBoardChannel,
  parseMentions,
  postBoardMessage,
  readBoardMessages,
  readBoardRoster,
  upsertBoardMember,
  withBoardLockSync,
} from '../src/index.js';

describe('@agy-dsh-collab/shared board-store', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-board-store-'));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('extracts @name, @all, and @#channel mentions cleanly', () => {
    const mentions = parseMentions('Hello @worker-1 and @#backend, please sync @all (@worker-1).', ['supervisor']);
    expect(mentions).toContain('@supervisor');
    expect(mentions).toContain('@worker-1');
    expect(mentions).toContain('@#backend');
    expect(mentions).toContain('@all');
    expect(mentions.filter((m) => m === '@worker-1')).toHaveLength(1);
  });

  it('assigns monotonic #seq, enforces board lock, filters incrementally, and tracks deliveredSeq idempotently', () => {
    const sig0 = getBoardsDirSignature(tempRoot);
    expect(sig0).toBe('none');

    upsertBoardMember(
      'sprint-1',
      {
        name: 'worker-a',
        kind: 'dsh',
        role: 'Backend',
        channel: 'api',
        taskId: 'task_a',
        dshSessionId: 'agy_a',
        status: 'active',
      },
      tempRoot,
    );
    upsertBoardMember(
      'sprint-1',
      {
        name: 'worker-b',
        kind: 'dsh',
        role: 'Frontend',
        channel: 'ui',
        taskId: 'task_b',
        dshSessionId: 'agy_b',
        status: 'active',
      },
      tempRoot,
    );

    const m1 = postBoardMessage(
      {
        boardId: 'sprint-1',
        author: 'boss',
        authorKind: 'boss',
        channel: 'api',
        body: '@worker-a start endpoint migration',
      },
      tempRoot,
    );
    const m2 = postBoardMessage(
      {
        boardId: 'sprint-1',
        author: 'supervisor',
        authorKind: 'supervisor',
        channel: 'ui',
        body: '@#ui review mock states',
      },
      tempRoot,
    );
    const m3 = postBoardMessage(
      {
        boardId: 'sprint-1',
        author: 'worker-a',
        authorKind: 'dsh',
        taskId: 'task_a',
        channel: 'api',
        kind: 'help',
        body: '@supervisor [need-help] Stuck on schema compatibility',
        helpPayload: {
          blocker: 'Schema mismatch',
          tried: 'Checked v1 types',
          need: 'Approve v2 migration',
        },
      },
      tempRoot,
    );

    expect([m1.seq, m2.seq, m3.seq]).toEqual([1, 2, 3]);
    expect(getBoardsDirSignature(tempRoot)).not.toBe('none');

    // Incremental `since` filtering + member scoping
    expect(readBoardMessages('sprint-1', { since: 1 }, tempRoot).map((m) => m.seq)).toEqual([2, 3]);
    expect(readBoardMessages('sprint-1', { forMember: 'worker-b' }, tempRoot).map((m) => m.seq)).toEqual([2]);
    expect(readBoardMessages('sprint-1', { channel: 'api' }, tempRoot).map((m) => m.seq)).toEqual([1, 3]);

    // deliveredSeq idempotency
    expect(advanceMemberDeliveredSeq('sprint-1', 'worker-a', 1, tempRoot)).toBe(true);
    expect(advanceMemberDeliveredSeq('sprint-1', 'worker-a', 1, tempRoot)).toBe(false);
    expect(advanceMemberDeliveredSeq('sprint-1', 'missing-member', 2, tempRoot)).toBe(false);

    // Help post marks author status as needs_assistance in roster
    const roster = readBoardRoster('sprint-1', tempRoot);
    expect(roster.members['worker-a']?.status).toBe('needs_assistance');

    const boards = listBoards(tempRoot);
    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatchObject({
      boardId: 'sprint-1',
      messageCount: 3,
      lastSeq: 3,
      activeHelpCount: 1,
      channels: ['api', 'ui'],
    });

    // Direct lock verification
    const locked = withBoardLockSync(path.join(tempRoot, 'boards', 'sprint-1'), () => 'ok');
    expect(locked).toBe('ok');
  });

  it('normalizes legacy #main channels consistently across post, read, roster, and listBoards', () => {
    expect(normalizeBoardChannel('#main')).toBe('main');
    expect(normalizeBoardChannel('##api')).toBe('api');
    expect(normalizeBoardChannel('')).toBe('main');
    expect(normalizeBoardChannel(undefined)).toBe('main');

    upsertBoardMember(
      'norm-board',
      {
        name: 'worker-norm',
        kind: 'dsh',
        channel: '#main',
        status: 'active',
      },
      tempRoot,
    );
    const posted = postBoardMessage(
      {
        boardId: 'norm-board',
        author: 'worker-norm',
        authorKind: 'dsh',
        channel: '#main',
        body: 'hello normalized channel',
      },
      tempRoot,
    );
    expect(posted.channel).toBe('main');
    expect(readBoardMessages('norm-board', { channel: '#main' }, tempRoot).map((m) => m.seq)).toEqual([1]);
    expect(readBoardMessages('norm-board', { channel: 'main' }, tempRoot).map((m) => m.seq)).toEqual([1]);
    expect(readBoardRoster('norm-board', tempRoot).members['worker-norm']?.channel).toBe('main');

    const boards = listBoards(tempRoot);
    expect(boards[0]?.channels).toEqual(['main']);
  });
});
