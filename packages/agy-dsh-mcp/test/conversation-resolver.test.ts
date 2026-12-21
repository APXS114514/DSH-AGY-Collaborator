import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyTokenUsage, type RunIndexEntry } from '@agy-dsh-collab/shared';
import { ConversationResolver } from '../src/conversation-resolver.js';

function makeRun(overrides: Partial<RunIndexEntry>): RunIndexEntry {
  return {
    taskId: 'task_default1',
    title: 'Sample run',
    prompt: 'Do sample work in repo',
    cwd: 'N:\\demo\\repo',
    dshSessionId: 'agy_sess1111',
    childSessionIds: [],
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    status: 'COMPLETED',
    createdAt: '2026-12-02T01:00:00.000Z',
    updatedAt: '2026-12-02T01:01:00.000Z',
    durationMs: 2500,
    stats: { exploredFiles: 0, commandsRun: 0, editedFiles: 0, thoughts: 0, subagents: 0 },
    changedFiles: [],
    usage: emptyTokenUsage(),
    ...overrides,
  };
}

describe('ConversationResolver', () => {
  let appDataDir: string;

  beforeEach(() => {
    appDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-conv-'));
  });

  afterEach(() => {
    fs.rmSync(appDataDir, { recursive: true, force: true });
  });

  it('maps taskId, dshSessionId, and active prompts to Antigravity conversations and derives titles', () => {
    const convA = '11111111-1111-4111-8111-111111111111';
    const convB = '22222222-2222-4222-8222-222222222222';
    const trDirA = path.join(appDataDir, 'brain', convA, '.system_generated', 'logs');
    const trDirB = path.join(appDataDir, 'brain', convB, '.system_generated', 'logs');
    fs.mkdirSync(trDirA, { recursive: true });
    fs.mkdirSync(trDirB, { recursive: true });

    fs.writeFileSync(
      path.join(trDirA, 'transcript.jsonl'),
      [
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\nFix DSH Collab layout and thinking\n</USER_REQUEST>\n<ADDITIONAL_METADATA>...',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          content: 'Dispatched taskId=task_alpha111 on session agy_alpha111.',
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    fs.writeFileSync(
      path.join(trDirB, 'transcript.jsonl'),
      [
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\nImplement streaming telemetry parser\n</USER_REQUEST>',
        }),
        JSON.stringify({
          type: 'GENERIC',
          content: 'Calling dsh_dispatch prompt="Inspect Telemetry Parser Pipeline Carefully"',
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const resolver = new ConversationResolver({ appDataDirs: [appDataDir] });
    const result = resolver.resolveRuns([
      makeRun({ taskId: 'task_alpha111', dshSessionId: 'agy_other', updatedAt: '2026-12-02T01:01:00.000Z' }),
      makeRun({
        taskId: 'task_live222',
        dshSessionId: 'agy_live222',
        status: 'RUNNING',
        prompt: 'Inspect Telemetry Parser Pipeline Carefully',
        updatedAt: '2026-12-02T01:03:00.000Z',
      }),
      makeRun({ taskId: 'task_orphan33', dshSessionId: 'agy_orphan33', updatedAt: '2026-12-02T00:50:00.000Z' }),
    ]);

    expect(result.runs[0]).toMatchObject({
      agyConversationId: convA,
      agyConversationTitle: 'Fix DSH Collab layout and thinking',
    });
    expect(result.runs[1]).toMatchObject({
      agyConversationId: convB,
      agyConversationTitle: 'Implement streaming telemetry parser',
    });
    expect(result.runs[2]?.agyConversationId).toBeUndefined();

    expect(result.sessions.map((s) => s.conversationId)).toEqual([convB, convA, 'unassigned']);
    expect(result.sessions[0]).toMatchObject({
      title: 'Implement streaming telemetry parser',
      activeCount: 1,
      runCount: 1,
    });
    expect(result.sessions[2]?.title).toBe('Other / Standalone Runs');

    // Verify mtime cache updates when transcript gets a new taskId
    const sigBefore = result.signature;
    fs.appendFileSync(
      path.join(trDirA, 'transcript.jsonl'),
      JSON.stringify({ content: 'Updated taskId=task_orphan33' }) + '\n',
      'utf8',
    );
    const updated = resolver.resolveRuns([
      makeRun({ taskId: 'task_orphan33', dshSessionId: 'agy_orphan33' }),
    ]);
    expect(updated.signature).not.toBe(sigBefore);
    expect(updated.runs[0]?.agyConversationId).toBe(convA);
  });

  it('aggregates child invoke_subagent, swarm/members.json, multi-level lineage, and isolates unrelated main sessions', () => {
    const mainConv = 'aaaa1111-1111-4111-8111-111111111111';
    const subConv = 'bbbb2222-2222-4222-8222-222222222222';
    const grandConv = 'cccc3333-3333-4333-8333-333333333333';
    const swarmConv = 'dddd4444-4444-4444-8444-444444444444';
    const otherConv = 'eeee5555-5555-4555-8555-555555555555';

    for (const c of [mainConv, subConv, grandConv, swarmConv, otherConv]) {
      fs.mkdirSync(path.join(appDataDir, 'brain', c, '.system_generated', 'logs'), { recursive: true });
    }
    fs.mkdirSync(path.join(appDataDir, 'brain', mainConv, '.system_generated', 'swarm'), { recursive: true });

    fs.writeFileSync(
      path.join(appDataDir, 'brain', mainConv, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nMain Orchestrator Task\n</USER_REQUEST>' }),
        JSON.stringify({
          type: 'TOOL_RESULT',
          content: `Created the following subagent:\n{\n  "conversationId": "${subConv}"\n}`,
        }),
      ].join('\n') + '\n',
    );
    fs.writeFileSync(
      path.join(appDataDir, 'brain', mainConv, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({
        members: {
          'reviewer-1': { conversation_id: swarmConv, role: 'Reviewer' },
        },
      }),
    );

    // Child subagent spawns a nested grandchild and also runs a DSH task
    fs.writeFileSync(
      path.join(appDataDir, 'brain', subConv, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ content: 'Started taskId=task_sub_run' }),
        JSON.stringify({ content: `Created the following subagent: { "conversationId": "${grandConv}" }` }),
      ].join('\n') + '\n',
    );
    fs.writeFileSync(
      path.join(appDataDir, 'brain', grandConv, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ content: 'Grandchild ran taskId=task_grand_run' }) + '\n',
    );
    fs.writeFileSync(
      path.join(appDataDir, 'brain', swarmConv, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ content: 'Swarm worker dispatched taskId=task_swarm_run' }) + '\n',
    );
    fs.writeFileSync(
      path.join(appDataDir, 'brain', otherConv, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nUnrelated Main Session\n</USER_REQUEST>' }),
        JSON.stringify({ content: 'Unrelated taskId=task_other_run' }),
      ].join('\n') + '\n',
    );

    const resolver = new ConversationResolver({ appDataDirs: [appDataDir] });
    const res = resolver.resolveRuns(
      [
        makeRun({ taskId: 'task_direct_main', dshSessionId: 's1', agyConversationId: mainConv }),
        makeRun({ taskId: 'task_sub_run', dshSessionId: 's2' }),
        makeRun({ taskId: 'task_grand_run', dshSessionId: 's3' }),
        makeRun({ taskId: 'task_swarm_run', dshSessionId: 's4' }),
        makeRun({ taskId: 'task_explicit_parent', dshSessionId: 's5', parentConversationId: mainConv }),
        makeRun({ taskId: 'task_other_run', dshSessionId: 's6', agyConversationId: otherConv }),
      ],
      { scopeConversationId: mainConv },
    );

    const scopedIds = res.scopedRuns.map((r) => r.taskId).sort();
    expect(scopedIds).toEqual([
      'task_direct_main',
      'task_explicit_parent',
      'task_grand_run',
      'task_sub_run',
      'task_swarm_run',
    ]);
    expect(res.scopedRuns.some((r) => r.taskId === 'task_other_run')).toBe(false);

    const subEntry = res.scopedRuns.find((r) => r.taskId === 'task_sub_run');
    const swarmEntry = res.scopedRuns.find((r) => r.taskId === 'task_swarm_run');
    expect(subEntry?.lineageRole).toBe('subagent');
    expect(swarmEntry?.lineageRole).toBe('swarm-worker');
    expect(swarmEntry?.lineageLabel).toContain('reviewer-1');
  });

  it('builds 4-level Projects -> Sessions -> Subagents -> Runs hierarchy from config projects and annotations', () => {
    const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-projects-cfg-'));
    try {
      const mainConv = 'aaaa1111-1111-4111-8111-111111111111';
      const subConv = 'bbbb2222-2222-4222-8222-222222222222';
      const repoPath = 'N:\\demo\\alpha-proj';

      fs.writeFileSync(
        path.join(projectsDir, 'proj_alpha.json'),
        JSON.stringify({
          id: 'proj_alpha',
          name: 'Alpha Project',
          projectResources: {
            resources: [{ folderUri: 'file:///N:/demo/alpha-proj' }],
          },
        }),
      );

      const annDir = path.join(appDataDir, 'annotations');
      fs.mkdirSync(annDir, { recursive: true });
      fs.writeFileSync(path.join(annDir, `${mainConv}.pbtxt`), 'title: "Auth Migration Main"\n');

      const mainLogs = path.join(appDataDir, 'brain', mainConv, '.system_generated', 'logs');
      const subLogs = path.join(appDataDir, 'brain', subConv, '.system_generated', 'logs');
      fs.mkdirSync(mainLogs, { recursive: true });
      fs.mkdirSync(subLogs, { recursive: true });

      fs.writeFileSync(
        path.join(mainLogs, 'transcript.jsonl'),
        [
          JSON.stringify({ content: 'Created the following subagent: {"conversationId":"bbbb2222-2222-4222-8222-222222222222"}' }),
          JSON.stringify({ content: 'Parent direct taskId=task_main_direct' }),
        ].join('\n') + '\n',
      );
      fs.writeFileSync(
        path.join(subLogs, 'transcript.jsonl'),
        JSON.stringify({ content: 'Subagent taskId=task_sub_worker' }) + '\n',
      );

      const resolver = new ConversationResolver({
        appDataDirs: [appDataDir],
        configProjectsDirs: [projectsDir],
      });
      const res = resolver.resolveRuns([
        makeRun({ taskId: 'task_main_direct', cwd: repoPath, dshSessionId: 's_main', agyConversationId: mainConv }),
        makeRun({ taskId: 'task_sub_worker', cwd: repoPath, dshSessionId: 's_sub' }),
      ]);

      expect(res.projects).toHaveLength(1);
      expect(res.projects[0]).toMatchObject({
        projectId: 'proj_alpha',
        projectName: 'Alpha Project',
        runCount: 2,
        sessionIds: [mainConv],
      });
      expect(res.sessions).toHaveLength(1);
      expect(res.sessions[0]).toMatchObject({
        conversationId: mainConv,
        title: 'Auth Migration Main',
        projectId: 'proj_alpha',
        projectName: 'Alpha Project',
        runCount: 2,
      });
      expect(res.sessions[0]?.subagents).toHaveLength(1);
      expect(res.sessions[0]?.subagents?.[0]?.conversationId).toBe(subConv);

      const direct = res.runs.find((r) => r.taskId === 'task_main_direct');
      const sub = res.runs.find((r) => r.taskId === 'task_sub_worker');
      expect(direct?.agyProjectName).toBe('Alpha Project');
      expect(direct?.subagentConversationId).toBeUndefined();
      expect(sub?.agyConversationId).toBe(subConv);
      expect(sub?.parentConversationId).toBe(mainConv);
      expect(sub?.rootConversationId).toBe(mainConv);
      expect(sub?.subagentConversationId).toBe(subConv);
    } finally {
      fs.rmSync(projectsDir, { recursive: true, force: true });
    }
  });
});
