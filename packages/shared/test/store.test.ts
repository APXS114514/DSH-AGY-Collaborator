import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendTimelineEvents,
  deleteRuns,
  encodeSegment,
  findSessionLogFile,
  getCollabPaths,
  getRunEntry,
  getRunsDirSignature,
  getTimelineEventDetail,
  healStaleRunsSync,
  listRunEntries,
  loadConfig,
  readSessionTokenUsage,
  readTimelineEvents,
  resolveCollabHome,
  upsertRunEntry,
  writeFileAtomicSync,
  emptyTokenUsage,
  type RunIndexEntry,
  type TimelineEvent,
} from '../src/index.js';

describe('@agy-dsh-collab/shared', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-shared-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('resolves AGY_DSH_COLLAB_HOME override and defaults', () => {
    const overridden = resolveCollabHome(undefined, { AGY_DSH_COLLAB_HOME: tempRoot });
    expect(overridden).toBe(path.resolve(tempRoot));

    const explicit = resolveCollabHome(path.join(tempRoot, 'explicit'), { AGY_DSH_COLLAB_HOME: tempRoot });
    expect(explicit).toBe(path.resolve(tempRoot, 'explicit'));

    const fallback = resolveCollabHome(undefined, {});
    expect(fallback).toBe(path.resolve(os.homedir(), '.dsh-agy-collab'));
  });

  it('loads default config and persists run index + timeline events atomically', async () => {
    const cfg = loadConfig(tempRoot);
    expect(cfg.defaultProvider).toBe('deepseek-official');
    expect(cfg.policy.escalateOutsideCwd).toBe(true);

    const entry: RunIndexEntry = {
      taskId: 'task-001',
      title: 'Add healthcheck',
      prompt: 'Add healthcheck endpoint',
      cwd: 'N:\\demo\\repo',
      dshSessionId: 'sess-001',
      childSessionIds: ['sub-001'],
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      status: 'COMPLETED',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:01:00.000Z',
      finishedAt: '2026-12-01T10:01:00.000Z',
      durationMs: 60000,
      summary: 'Done',
      stats: { exploredFiles: 2, commandsRun: 1, editedFiles: 1, thoughts: 1, subagents: 1 },
      changedFiles: [{ path: 'src/app.ts', status: 'modified', additions: 5, deletions: 1 }],
      usage: emptyTokenUsage(),
    };

    await upsertRunEntry(entry, tempRoot);
    expect(getRunEntry('task-001', tempRoot)?.title).toBe('Add healthcheck');
    expect(listRunEntries({ cwd: 'N:\\demo\\repo' }, tempRoot)).toHaveLength(1);
    expect(listRunEntries({ status: 'FAILED' }, tempRoot)).toHaveLength(0);

    const events: TimelineEvent[] = [
      {
        seq: 0,
        id: 'ev-0',
        timestamp: '2026-12-01T10:00:01.000Z',
        kind: 'thought',
        title: 'Thought for 2s',
        hasDetail: true,
        detail: 'Full reasoning text here',
      },
      {
        seq: 1,
        id: 'ev-1',
        timestamp: '2026-12-01T10:00:05.000Z',
        kind: 'edited',
        title: 'Edited src/app.ts',
        filePath: 'src/app.ts',
        additions: 5,
        deletions: 1,
        hasDetail: false,
      },
      {
        seq: 2,
        id: 'ev-2',
        timestamp: '2026-12-01T10:00:06.000Z',
        kind: 'assistant',
        title: 'Short final answer',
        hasDetail: true,
        detail: 'Short final answer with full markdown body.',
      },
      {
        seq: 3,
        id: 'ev-3',
        timestamp: '2026-12-01T10:00:07.000Z',
        kind: 'prompt',
        title: 'Message from Parent Agent',
        hasDetail: true,
        detail: 'Follow-up steering prompt from the parent agent.',
      },
    ];
    await appendTimelineEvents('task-001', events, tempRoot);

    const compact = readTimelineEvents('task-001', {}, tempRoot);
    expect(compact).toHaveLength(4);
    expect(compact[0]!.detail).toBeUndefined();
    expect(compact[2]!.detail).toBe('Short final answer with full markdown body.');
    expect(compact[3]!.kind).toBe('prompt');
    expect(compact[3]!.detail).toBe('Follow-up steering prompt from the parent agent.');

    const incremental = readTimelineEvents('task-001', { afterSeq: 0 }, tempRoot);
    expect(incremental).toHaveLength(3);
    expect(incremental[0]!.id).toBe('ev-1');
    expect(incremental[1]!.id).toBe('ev-2');
    expect(incremental[2]!.id).toBe('ev-3');

    const detailKinds = readTimelineEvents('task-001', { includeDetailKinds: ['thought'] }, tempRoot);
    expect(detailKinds[0]!.detail).toBe('Full reasoning text here');
    expect(detailKinds[0]!.kind).toBe('thought');
    expect(detailKinds[3]!.detail).toBe('Follow-up steering prompt from the parent agent.');

    const fullDetail = getTimelineEventDetail('task-001', 'ev-0', tempRoot);
    expect(fullDetail?.detail).toBe('Full reasoning text here');
  });

  it('decodes multi-frame zstd session logs and aggregates token usage', () => {
    const paths = getCollabPaths(tempRoot);
    const sessDir = path.join(paths.dshSessionsDir, encodeSegment('N:/demo/repo'), encodeSegment('sess-zstd'));
    fs.mkdirSync(sessDir, { recursive: true });
    const zstdPath = path.join(sessDir, 'session.v4.jsonl.zstd');

    const frame1 = Buffer.from(
      JSON.stringify({ header: { version: 4 } }) +
        '\n' +
        JSON.stringify({
          type: 'assistant/message',
          data: {
            turn: 0,
            step: 0,
            usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, reasoningTokens: 5, totalTokens: 160 },
          },
        }) +
        '\n',
      'utf8',
    );
    const frame2 = Buffer.from(
      JSON.stringify({
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 0,
          usage: { inputTokens: 200, outputTokens: 50, cacheReadTokens: 80, reasoningTokens: 10, totalTokens: 330 },
        },
      }) + '\n',
      'utf8',
    );

    const combined = Buffer.concat([zlib.zstdCompressSync(frame1), zlib.zstdCompressSync(frame2)]);
    fs.writeFileSync(zstdPath, combined);

    const found = findSessionLogFile(paths.dshSessionsDir, 'sess-zstd');
    expect(found).toBe(zstdPath);

    const report = readSessionTokenUsage(zstdPath);
    expect(report.frames).toBe(2);
    expect(report.usage.turns).toBe(2);
    expect(report.usage.steps).toBe(2);
    expect(report.usage.inputTokens).toBe(300);
    expect(report.usage.outputTokens).toBe(70);
    expect(report.usage.cacheReadTokens).toBe(120);
    expect(report.usage.reasoningTokens).toBe(15);
    expect(report.usage.totalTokens).toBe(490);
  });

  it('deletes runs, timeline JSONL, and isolated dsh-home sessions without touching running tasks', async () => {
    const paths = getCollabPaths(tempRoot);
    const wsDir = path.join(paths.dshSessionsDir, 'ws-a');
    const sessDir = path.join(wsDir, 'sess-del');
    const childDir = path.join(wsDir, 'sub-del');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.mkdirSync(childDir, { recursive: true });
    fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl'), '{}');
    fs.writeFileSync(path.join(childDir, 'session.v4.jsonl'), '{}');

    await upsertRunEntry(
      {
        taskId: 'task-done',
        title: 'Done task',
        prompt: 'done',
        cwd: 'N:\\demo',
        dshSessionId: 'sess-del',
        childSessionIds: ['sub-del'],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        status: 'COMPLETED',
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:01:00.000Z',
        durationMs: 1000,
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      tempRoot,
    );
    await appendTimelineEvents(
      'task-done',
      [{ seq: 0, id: 'e0', timestamp: '2026-12-01T10:00:00.000Z', kind: 'status', title: 'Started', hasDetail: false }],
      tempRoot,
    );

    await upsertRunEntry(
      {
        taskId: 'task-running',
        title: 'Running task',
        prompt: 'run',
        cwd: 'N:\\demo',
        dshSessionId: 'sess-run',
        childSessionIds: [],
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        status: 'RUNNING',
        createdAt: '2026-12-01T10:02:00.000Z',
        updatedAt: '2026-12-01T10:02:00.000Z',
        durationMs: 0,
        stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
        changedFiles: [],
        usage: emptyTokenUsage(),
      },
      tempRoot,
    );

    const res = await deleteRuns({ mode: 'all' }, tempRoot);
    expect(res.deletedTaskIds).toEqual(['task-done']);
    expect(res.skippedRunningTaskIds).toEqual(['task-running']);
    expect(res.deletedSessionDirs).toHaveLength(2);
    expect(fs.existsSync(sessDir)).toBe(false);
    expect(fs.existsSync(childDir)).toBe(false);
    expect(fs.existsSync(paths.runEventsPath('task-done'))).toBe(false);
    expect(getRunEntry('task-done', tempRoot)).toBeUndefined();
    expect(getRunEntry('task-running', tempRoot)).toBeDefined();
  });

  it('stores per-task .meta.json files, merges legacy index.json losslessly, and heals zombie ownerPid runs', async () => {
    const paths = getCollabPaths(tempRoot);
    fs.mkdirSync(paths.runsDir, { recursive: true });

    // Seed legacy runs/index.json
    writeFileAtomicSync(
      paths.runsIndexPath,
      JSON.stringify(
        {
          version: 1,
          updatedAt: '2026-12-01T10:00:00.000Z',
          runs: [
            {
              taskId: 'legacy-run-1',
              title: 'Legacy Run',
              prompt: 'old task',
              cwd: 'N:\\demo',
              dshSessionId: 'sess-legacy',
              childSessionIds: [],
              provider: 'deepseek-official',
              model: 'deepseek-flash',
              status: 'COMPLETED',
              createdAt: '2026-12-01T09:00:00.000Z',
              updatedAt: '2026-12-01T09:01:00.000Z',
              durationMs: 1200,
              stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
              changedFiles: [],
              usage: emptyTokenUsage(),
            },
          ],
        },
        null,
        2,
      ),
    );

    const deadPid = 999_999;
    const baseEntry = {
      prompt: 'concurrent',
      cwd: 'N:\\demo',
      childSessionIds: [],
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      createdAt: '2026-12-02T01:00:00.000Z',
      updatedAt: '2026-12-02T01:00:00.000Z',
      durationMs: 0,
      stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
      changedFiles: [],
      usage: emptyTokenUsage(),
    };

    await Promise.all([
      upsertRunEntry(
        {
          ...baseEntry,
          taskId: 'meta-zombie',
          title: 'Zombie Worker',
          dshSessionId: 'sess-zombie',
          status: 'RUNNING',
          ownerPid: deadPid,
        },
        tempRoot,
      ),
      upsertRunEntry(
        {
          ...baseEntry,
          taskId: 'meta-live',
          title: 'Live Worker',
          dshSessionId: 'sess-live',
          status: 'RUNNING',
          ownerPid: process.pid,
        },
        tempRoot,
      ),
    ]);

    expect(fs.existsSync(paths.runMetaPath('meta-zombie'))).toBe(true);
    expect(fs.existsSync(paths.runMetaPath('meta-live'))).toBe(true);
    expect(getRunsDirSignature(tempRoot)).toContain('meta-zombie.meta.json');

    const healed = healStaleRunsSync(tempRoot, new Set(['meta-live']));
    expect(healed).toEqual(['meta-zombie']);
    expect(getRunEntry('meta-zombie', tempRoot)?.status).toBe('INTERRUPTED');
    expect(getRunEntry('meta-live', tempRoot)?.status).toBe('RUNNING');

    const all = listRunEntries({}, tempRoot);
    expect(all.map((r) => r.taskId).sort()).toEqual(['legacy-run-1', 'meta-live', 'meta-zombie']);
  });

  it('retroactively hydrates legacy apply_patch events on read without mutating JSONL', async () => {
    const legacyDetail = `$ args:\n${JSON.stringify({
      input: [
        '*** Begin Patch',
        '*** Update File: src/legacy.ts',
        '@@',
        '-old',
        '+newOne',
        '+newTwo',
        '*** End Patch',
      ].join('\n'),
    })}\n\n$ output:\nSuccess. Updated the following files:\nM src/legacy.ts`;
    const legacyEvent: TimelineEvent = {
      seq: 0,
      id: 'ev-legacy',
      timestamp: '2026-12-01T10:00:00.000Z',
      kind: 'edited',
      title: 'Edited via apply_patch (+2 -1)',
      toolName: 'apply_patch',
      hasDetail: true,
      detail: legacyDetail,
    };
    await appendTimelineEvents('task-legacy', [legacyEvent], tempRoot);
    const eventsPath = getCollabPaths(tempRoot).runEventsPath('task-legacy');
    const rawBefore = fs.readFileSync(eventsPath, 'utf8');

    const compact = readTimelineEvents('task-legacy', {}, tempRoot);
    expect(compact).toHaveLength(1);
    expect(compact[0]).toMatchObject({
      kind: 'edited',
      filePath: 'src/legacy.ts',
      additions: 2,
      deletions: 1,
      title: 'Edited src/legacy.ts (+2 -1)',
      changedFiles: [
        { path: 'src/legacy.ts', status: 'modified', additions: 2, deletions: 1 },
      ],
    });
    expect(compact[0]!.detail).toBeUndefined();
    expect(fs.readFileSync(eventsPath, 'utf8')).toBe(rawBefore);

    const full = getTimelineEventDetail('task-legacy', 'ev-legacy', tempRoot);
    expect(full?.filePath).toBe('src/legacy.ts');
    expect(full?.changedFiles).toHaveLength(1);
    expect(full?.detail).toBe(legacyDetail);
  });
});
