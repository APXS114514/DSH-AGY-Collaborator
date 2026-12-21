import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearSessionPlan,
  getCollabPaths,
  getSessionPlanSignature,
  loadSessionPlan,
  saveSessionPlan,
} from '../src/index.js';

describe('Session Swarm Plan store', () => {
  let collabHome: string;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-plan-'));
  });

  afterEach(() => {
    fs.rmSync(collabHome, { recursive: true, force: true });
  });

  it('saves, loads, overwrites, and clears a plan with sanitized fields', async () => {
    const convId = 'plan-conv-1';
    const paths = getCollabPaths(collabHome);
    const planPath = paths.sessionPlanPath(convId);

    expect(loadSessionPlan(convId, collabHome)).toBeNull();
    expect(getSessionPlanSignature(convId, collabHome)).toBe(`${convId}|missing`);
    expect(clearSessionPlan(convId, collabHome)).toBe(false);

    const saved = await saveSessionPlan(
      convId,
      {
        goal: { title: '  Ship Checkpoint 2  ', line: '  Plan B swarm  ' },
        tasks: { '  t1 ': '  Backend  ', empty: '   ', '': 'ignored' },
        threads: [
          { id: ' w1 ', title: ' Worker One ', goal: '  build  ', tasks: ['  a  ', '', '   ', 'b'] },
          { id: 'w2', title: 'Worker Two', tasks: [] },
        ],
        boardId: '  board-1  ',
        supervisorName: '  boss  ',
      },
      collabHome,
    );

    expect(saved.version).toBe(1);
    expect(saved.rootConversationId).toBe(convId);
    expect(saved.title).toBe('Ship Checkpoint 2');
    expect(saved.goal).toEqual({ title: 'Ship Checkpoint 2', line: 'Plan B swarm' });
    expect(saved.tasks).toEqual({ t1: 'Backend' });
    expect(saved.threads).toEqual([
      { id: 'w1', title: 'Worker One', goal: 'build', tasks: ['a', 'b'] },
      { id: 'w2', title: 'Worker Two', tasks: [] },
    ]);
    expect(saved.boardId).toBe('board-1');
    expect(saved.supervisorName).toBe('boss');
    expect(Number.isNaN(Date.parse(saved.updatedAt))).toBe(false);
    expect(fs.existsSync(planPath)).toBe(true);

    const loaded = loadSessionPlan(convId, collabHome);
    expect(loaded).toEqual(saved);

    const sig1 = getSessionPlanSignature(convId, collabHome);
    expect(sig1.startsWith(`${convId}|`)).toBe(true);
    expect(sig1).not.toContain('missing');

    const overwritten = await saveSessionPlan(
      convId,
      {
        title: '  Updated Swarm Plan Title  ',
        goal: { title: 'Ship Checkpoint 2' },
        threads: [{ id: 'w3', title: 'Worker Three', tasks: ['review'] }],
      },
      collabHome,
    );
    expect(overwritten.title).toBe('Updated Swarm Plan Title');
    expect(overwritten.threads).toHaveLength(1);
    expect(overwritten.tasks).toEqual({});
    expect(overwritten.boardId).toBeUndefined();
    expect(overwritten.supervisorName).toBeUndefined();

    const sig2 = getSessionPlanSignature(convId, collabHome);
    expect(sig2).not.toBe(sig1);
    expect(loadSessionPlan(convId, collabHome)?.title).toBe('Updated Swarm Plan Title');

    expect(clearSessionPlan(convId, collabHome)).toBe(true);
    expect(fs.existsSync(planPath)).toBe(false);
    expect(loadSessionPlan(convId, collabHome)).toBeNull();
    expect(getSessionPlanSignature(convId, collabHome)).toBe(`${convId}|missing`);
    expect(clearSessionPlan(convId, collabHome)).toBe(false);
  });

  it('caps threads at 12 and filters invalid thread entries', async () => {
    const convId = 'plan-conv-cap';
    const rawThreads = [
      { id: 'bad-empty-title', title: '   ', tasks: [] },
      { id: '   ', title: 'Bad Empty Id', tasks: [] },
      ...Array.from({ length: 15 }, (_, i) => ({
        id: `t${i + 1}`,
        title: `Thread ${i + 1}`,
        tasks: [`task-${i + 1}`],
      })),
    ];

    const saved = await saveSessionPlan(
      convId,
      {
        goal: { title: 'Cap threads' },
        threads: rawThreads,
      },
      collabHome,
    );

    expect(saved.threads).toHaveLength(12);
    expect(saved.threads.map((t) => t.id)).toEqual(
      Array.from({ length: 12 }, (_, i) => `t${i + 1}`),
    );
    const loaded = loadSessionPlan(convId, collabHome);
    expect(loaded?.threads).toHaveLength(12);
  });

  it('returns null for corrupt JSON, malformed structure, and invalid IDs', async () => {
    const convId = 'plan-conv-bad';
    const paths = getCollabPaths(collabHome);
    const planPath = paths.sessionPlanPath(convId);
    fs.mkdirSync(path.dirname(planPath), { recursive: true });

    fs.writeFileSync(planPath, '{not valid json', 'utf8');
    expect(loadSessionPlan(convId, collabHome)).toBeNull();

    fs.writeFileSync(
      planPath,
      JSON.stringify({ version: 2, title: 'x', goal: { title: 'g' }, tasks: {}, threads: [] }),
      'utf8',
    );
    expect(loadSessionPlan(convId, collabHome)).toBeNull();

    fs.writeFileSync(
      planPath,
      JSON.stringify({ version: 1, title: 'x', tasks: {}, threads: [] }),
      'utf8',
    );
    expect(loadSessionPlan(convId, collabHome)).toBeNull();

    fs.writeFileSync(
      planPath,
      JSON.stringify({ version: 1, title: '   ', goal: { title: 'g' }, tasks: {}, threads: [] }),
      'utf8',
    );
    expect(loadSessionPlan(convId, collabHome)).toBeNull();

    expect(loadSessionPlan('..', collabHome)).toBeNull();
    expect(loadSessionPlan('', collabHome)).toBeNull();
    expect(loadSessionPlan(undefined, collabHome)).toBeNull();
    expect(getSessionPlanSignature(undefined, collabHome)).toBe('missing');
    expect(getSessionPlanSignature('..', collabHome)).toBe('missing');
    expect(clearSessionPlan('..', collabHome)).toBe(false);

    await expect(
      saveSessionPlan('', { goal: { title: 'g' } }, collabHome),
    ).rejects.toThrow(/rootConversationId/i);
    await expect(
      saveSessionPlan(convId, { goal: { title: '   ' } }, collabHome),
    ).rejects.toThrow(/goal\.title/i);
  });
});
