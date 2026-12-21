import { describe, expect, it } from 'vitest';
import { computeEditLineDelta, EventMapper } from '../src/event-mapper.js';

describe('EventMapper', () => {
  it('maps reasoning, read/glob/grep, bash, edit, team, and usage into timeline events', () => {
    const mapper = new EventMapper();

    mapper.handleSessionEvent('s1', { type: 'turn/start', time: 1000, data: { turn: 1 } });
    mapper.handleSessionEvent('s1', { type: 'step/start', time: 1000, data: { turn: 1, step: 1 } });

    const msgEvents = mapper.handleSessionEvent('s1', {
      type: 'assistant/message',
      time: 4000,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          content: [{ type: 'reasoning', text: 'Checking vite.config.ts lines 1-85 carefully.' }],
        },
        usage: { inputTokens: 150, outputTokens: 30, cacheReadTokens: 50, reasoningTokens: 12, totalTokens: 230 },
      },
    });
    expect(msgEvents).toHaveLength(1);
    expect(msgEvents[0]!.kind).toBe('thought');
    expect(msgEvents[0]!.title).toBe('Thought for 3s');
    expect(msgEvents[0]!.hasDetail).toBe(true);

    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 4100,
      data: {
        callId: 'c1',
        name: 'read',
        arguments: JSON.stringify({ file_path: 'vite.config.ts', offset: 1, limit: 85 }),
      },
    });
    const readRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 4200,
      data: {
        message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'export default {}' }] },
      },
    });
    expect(readRes[0]!.kind).toBe('analyzed');
    expect(readRes[0]!.title).toBe('Analyzed vite.config.ts#L1-85');
    expect(readRes[0]!.filePath).toBe('vite.config.ts');
    expect(readRes[0]!.lineRange).toBe('#L1-85');

    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 4300,
      data: { callId: 'c2', name: 'bash', arguments: JSON.stringify({ command: 'pnpm test' }) },
    });
    const bashRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 4800,
      data: {
        message: { toolCallId: 'c2', isError: false, content: [{ type: 'text', text: 'All tests passed' }] },
      },
    });
    expect(bashRes[0]!.kind).toBe('ran');
    expect(bashRes[0]!.title).toBe('Ran pnpm test');
    expect(bashRes[0]!.durationMs).toBe(500);

    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 4900,
      data: { callId: 'c3', name: 'edit', arguments: JSON.stringify({ file_path: 'src/foo.ts' }) },
    });
    const editRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 5000,
      data: {
        message: { toolCallId: 'c3', isError: false, content: [{ type: 'text', text: 'Updated' }] },
        meta: { path: 'src/foo.ts', additions: 12, deletions: 4 },
      },
    });
    expect(editRes[0]!.kind).toBe('edited');
    expect(editRes[0]!.title).toBe('Edited src/foo.ts (+12 -4)');
    expect(editRes[0]!.additions).toBe(12);
    expect(editRes[0]!.deletions).toBe(4);

    const subStart = mapper.handleSubagentNotification('subagent.started', {
      parentSessionId: 's1',
      childSessionId: 'sub-99',
    });
    expect(subStart?.kind).toBe('team');
    expect(mapper.getChildSessionIds()).toEqual(['sub-99']);
    expect(mapper.stats).toEqual({
      exploredFiles: 1,
      commandsRun: 1,
      editedFiles: 1,
      thoughts: 1,
      subagents: 1,
    });
    expect(mapper.usage.totalTokens).toBe(230);
  });

  it('tracks DSH subagent lifecycle, session.status, team/mode, team/task v2, and team coordination tools', () => {
    const mapper = new EventMapper({
      rootSessionId: 'lead-1',
      memberName: 'lead',
      role: 'Coordinator',
      model: 'deepseek-flash',
    });

    mapper.handleSessionStatus('lead-1', 'running');
    mapper.handleSessionEvent('lead-1', {
      type: 'team/mode',
      time: 1000,
      data: { enabled: true },
    });
    expect(mapper.isTeamEnabled()).toBe(true);

    mapper.handleSessionEvent('lead-1', {
      type: 'tool/call',
      time: 1100,
      data: {
        callId: 'sub_call_1',
        name: 'subagent',
        arguments: JSON.stringify({
          name: 'reviewer',
          description: 'Review diff quality',
          model: 'deepseek-v4-pro',
          prompt: 'Check diff',
        }),
      },
    });
    mapper.handleSubagentNotification('subagent.started', {
      parentSessionId: 'lead-1',
      childSessionId: 'sub-sess-1',
    });

    const teamTaskEvents = mapper.handleSessionEvent('lead-1', {
      type: 'team/task',
      time: 1200,
      data: {
        version: 2,
        teamId: 'lead-1',
        task: {
          id: 'task-1',
          revision: 1,
          subject: 'Audit diff',
          status: 'in_progress',
          ownerName: 'reviewer',
          blockedBy: [],
          writeScopes: ['packages/'],
        },
      },
    });
    expect(teamTaskEvents[0]!.kind).toBe('team');
    expect(teamTaskEvents[0]!.title).toContain('Audit diff');

    mapper.handleSessionEvent('lead-1', {
      type: 'tool/call',
      time: 1300,
      data: { callId: 'msg_1', name: 'send_message', arguments: JSON.stringify({ agent: 'reviewer', message: 'ping' }) },
    });
    const msgRes = mapper.handleSessionEvent('lead-1', {
      type: 'tool/result',
      time: 1350,
      data: { message: { toolCallId: 'msg_1', isError: false, content: [{ type: 'text', text: '{"messageId":"m1"}' }] } },
    });
    expect(msgRes[0]!.title).toBe('Messaged @reviewer');

    const finishEv = mapper.handleSubagentNotification('subagent.finished', {
      parentSessionId: 'lead-1',
      childSessionId: 'sub-sess-1',
      status: 'ok',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'Diff looks good.' }],
    });
    expect(finishEv?.detail).toContain('Diff looks good.');

    const members = mapper.getMembers();
    expect(members).toHaveLength(2);
    expect(members[1]).toMatchObject({
      name: 'reviewer',
      role: 'Review diff quality',
      kind: 'subagent',
      model: 'deepseek-v4-pro',
      status: 'completed',
      stopReason: 'completed',
    });
    expect(mapper.getTeamTasks()).toHaveLength(1);
    expect(mapper.getTeamTasks()[0]).toMatchObject({ id: 'task-1', owner: 'reviewer' });
  });

  it('extracts reasoning-chunks stream duration (<1s) and preserves full short assistant replies', () => {
    const mapper = new EventMapper({ rootSessionId: 's2' });
    const events = mapper.handleSessionEvent('s2', {
      type: 'assistant/message',
      time: 2000,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '' },
            { type: 'text', text: 'Done — check package.json.' },
          ],
        },
        stream: [
          { type: 'chunk', time: 1100, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
          { type: 'reasoning-chunks', time0: 1150, index: 0, texts: ['Read ', 'lines ', '1-3.'] },
          { type: 'chunk', time: 1450, chunk: { type: 'block-end', index: 0, block: { type: 'reasoning', text: '' } } },
        ],
      },
    });

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      kind: 'thought',
      title: 'Thought for <1s',
      durationMs: 350,
      hasDetail: true,
      detail: 'Read lines 1-3.',
    });
    expect(events[1]).toMatchObject({
      kind: 'assistant',
      title: 'Done — check package.json.',
      hasDetail: true,
      detail: 'Done — check package.json.',
    });
  });

  it('computes accurate LCS line deltas for edit, multi_edit, write, apply_patch, and tool/result fallbacks', () => {
    expect(computeEditLineDelta('edit', { old_string: 'a\nb\nc', new_string: 'a\nx\ny\nc' })).toEqual({
      additions: 2,
      deletions: 1,
    });

    const mapper = new EventMapper();
    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 1000,
      data: {
        callId: 'c_edit',
        name: 'edit',
        arguments: JSON.stringify({
          file_path: 'src/demo.ts',
          old_string: 'const a = 1;\nconst b = 2;',
          new_string: 'const a = 1;\nconst b = 20;\nconst c = 30;',
        }),
      },
    });
    const editRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 1200,
      data: {
        message: { toolCallId: 'c_edit', isError: false, content: [{ type: 'text', text: 'updated' }] },
      },
    });
    expect(editRes[0]).toMatchObject({
      kind: 'edited',
      filePath: 'src/demo.ts',
      additions: 2,
      deletions: 1,
    });

    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 1300,
      data: {
        callId: 'c_multi',
        name: 'multi_edit',
        arguments: JSON.stringify({
          file_path: 'src/multi.ts',
          edits: [
            { old_string: 'line1', new_string: 'line1a\nline1b' },
            { old_string: 'oldA\noldB', new_string: 'newA' },
          ],
        }),
      },
    });
    const multiRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 1400,
      data: {
        message: { toolCallId: 'c_multi', isError: false, content: [{ type: 'text', text: 'ok' }] },
      },
    });
    expect(multiRes[0]).toMatchObject({
      kind: 'edited',
      additions: 3,
      deletions: 3,
    });

    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 1500,
      data: {
        callId: 'c_patch',
        name: 'apply_patch',
        arguments: JSON.stringify({
          file_path: 'src/patched.ts',
          patch: '--- a/src/patched.ts\n+++ b/src/patched.ts\n@@ -1,2 +1,3 @@\n keep\n-removeMe\n+addOne\n+addTwo\n',
        }),
      },
    });
    const patchRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 1600,
      data: {
        message: { toolCallId: 'c_patch', isError: false, content: [{ type: 'text', text: 'ok' }] },
      },
    });
    expect(patchRes[0]).toMatchObject({
      kind: 'edited',
      additions: 2,
      deletions: 1,
    });
  });

  it('maps single-file and multi-file apply_patch payloads into changedFiles and edited file summaries', () => {
    const mapper = new EventMapper();

    const singlePatch = [
      '*** Begin Patch',
      '*** Update File: src/single.ts',
      '@@',
      '-old line',
      '+new line',
      '+extra line',
      '*** End Patch',
    ].join('\n');
    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 1000,
      data: {
        callId: 'p_single',
        name: 'apply_patch',
        arguments: JSON.stringify({ input: singlePatch }),
      },
    });
    const singleRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 1100,
      data: {
        message: {
          toolCallId: 'p_single',
          isError: false,
          content: [{ type: 'text', text: 'Success. Updated the following files:\nM src/single.ts' }],
        },
      },
    });
    expect(singleRes[0]).toMatchObject({
      kind: 'edited',
      filePath: 'src/single.ts',
      additions: 2,
      deletions: 1,
      title: 'Edited src/single.ts (+2 -1)',
    });
    expect(singleRes[0]!.changedFiles).toEqual([
      { path: 'src/single.ts', status: 'modified', additions: 2, deletions: 1 },
    ]);

    const multiPatch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@',
      '-a',
      '+A',
      '+A2',
      '*** Add File: src/b.ts',
      '+b1',
      '*** Delete File: src/c.ts',
      '-c1',
      '-c2',
      '*** End Patch',
    ].join('\n');
    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 1200,
      data: {
        callId: 'p_multi',
        name: 'apply_patch',
        arguments: JSON.stringify({ input: multiPatch }),
      },
    });
    const multiRes = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 1300,
      data: {
        message: {
          toolCallId: 'p_multi',
          isError: false,
          content: [{ type: 'text', text: 'Success.' }],
        },
      },
    });
    expect(multiRes[0]!.filePath).toBe('src/a.ts');
    expect(multiRes[0]!.additions).toBe(3);
    expect(multiRes[0]!.deletions).toBe(3);
    expect(multiRes[0]!.title).toBe('Edited src/a.ts + 2 more (+3 -3)');
    expect(multiRes[0]!.changedFiles).toEqual([
      { path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 },
      { path: 'src/b.ts', status: 'added', additions: 1, deletions: 0 },
      { path: 'src/c.ts', status: 'deleted', additions: 0, deletions: 2 },
    ]);

    expect(mapper.getEditedFileSummaries()).toEqual(
      expect.arrayContaining([
        { path: 'src/single.ts', status: 'modified', additions: 2, deletions: 1 },
        { path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 },
        { path: 'src/b.ts', status: 'added', additions: 1, deletions: 0 },
        { path: 'src/c.ts', status: 'deleted', additions: 0, deletions: 2 },
      ]),
    );
  });

  it('records added, deleted, and renamed statuses from apply_patch file markers', () => {
    const mapper = new EventMapper();
    const patch = [
      '*** Begin Patch',
      '*** Add File: src/added.ts',
      '+hello',
      '*** Delete File: src/deleted.ts',
      '-bye',
      '*** Update File: src/old-name.ts',
      '*** Move to: src/new-name.ts',
      '@@',
      '-old',
      '+new',
      '*** End Patch',
    ].join('\n');
    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 1000,
      data: {
        callId: 'p_status',
        name: 'apply_patch',
        arguments: JSON.stringify({ input: patch }),
      },
    });
    const res = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 1100,
      data: {
        message: {
          toolCallId: 'p_status',
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        },
      },
    });
    expect(res[0]!.changedFiles).toEqual([
      { path: 'src/added.ts', status: 'added', additions: 1, deletions: 0 },
      { path: 'src/deleted.ts', status: 'deleted', additions: 0, deletions: 1 },
      { path: 'src/new-name.ts', status: 'renamed', additions: 1, deletions: 1 },
    ]);
    expect(res[0]!.title).toBe('Edited src/added.ts + 2 more (+2 -2)');
    expect(mapper.getEditedFileSummaries()).toEqual(
      expect.arrayContaining([
        { path: 'src/new-name.ts', status: 'renamed', additions: 1, deletions: 1 },
      ]),
    );
  });

  it('parses standard unified diff apply_patch payloads', () => {
    const mapper = new EventMapper();
    const patch = [
      'diff --git a/src/uni.ts b/src/uni.ts',
      '--- a/src/uni.ts',
      '+++ b/src/uni.ts',
      '@@ -1,2 +1,2 @@',
      ' keep',
      '-before',
      '+after',
    ].join('\n');
    mapper.handleSessionEvent('s1', {
      type: 'tool/call',
      time: 1000,
      data: {
        callId: 'p_uni',
        name: 'apply_patch',
        arguments: JSON.stringify({ patch }),
      },
    });
    const res = mapper.handleSessionEvent('s1', {
      type: 'tool/result',
      time: 1100,
      data: {
        message: {
          toolCallId: 'p_uni',
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        },
      },
    });
    expect(res[0]).toMatchObject({
      kind: 'edited',
      filePath: 'src/uni.ts',
      additions: 1,
      deletions: 1,
      title: 'Edited src/uni.ts (+1 -1)',
    });
    expect(res[0]!.changedFiles).toEqual([
      { path: 'src/uni.ts', status: 'modified', additions: 1, deletions: 1 },
    ]);
  });

  it('synchronously captures board_request_help tool call, attaches #seq from result, and clears on demand', () => {
    const mapper = new EventMapper({ rootSessionId: 's_help' });
    mapper.handleSessionEvent('s_help', {
      type: 'tool/call',
      time: 1000,
      data: {
        callId: 'call_help_1',
        name: 'mcp__collab_board__board_request_help',
        arguments: JSON.stringify({
          blocker: 'ACL Win32 5 blocked pwsh',
          tried: 'Retried read-only and workspace-write',
          need: 'Run tests from Boss',
          target: '@dsh-supervisor',
        }),
      },
    });
    expect(mapper.detectedHelpRequest).toEqual({
      blocker: 'ACL Win32 5 blocked pwsh',
      tried: 'Retried read-only and workspace-write',
      need: 'Run tests from Boss',
      target: 'dsh-supervisor',
    });
    expect(mapper.getMembers()[0]?.status).toBe('waiting');

    mapper.handleSessionEvent('s_help', {
      type: 'tool/result',
      time: 1100,
      data: {
        message: {
          toolCallId: 'call_help_1',
          isError: false,
          content: [
            {
              type: 'text',
              text: 'Upward help request posted (#42) for @dsh-supervisor. Control will pause.',
            },
          ],
        },
      },
    });
    expect(mapper.detectedHelpRequest?.seq).toBe(42);

    mapper.clearDetectedHelpRequest();
    expect(mapper.detectedHelpRequest).toBeUndefined();
  });
});
