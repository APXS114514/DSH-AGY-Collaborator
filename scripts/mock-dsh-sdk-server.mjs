#!/usr/bin/env node
/**
 * Faithful NDJSON JSON-RPC 2.0 mock of `dsh --profile sdk` for offline & CI smoke tests.
 * Exercises:
 *   - initialize -> session/prompt -> session/wait -> shutdown
 *   - session.event notifications (turn/start, step/start, assistant/message w/ reasoning+usage,
 *     tool/call, tool/result, team/member, team/task, turn/end)
 *   - session.status, subagent.started, subagent.finished
 *   - bidirectional approval/request & user-question/ask server requests
 *   - zstd-compressed session.v4.jsonl.zstd persistence under $DSH_HOME/sessions/
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';

const dshHome = process.env.DSH_HOME || path.join(process.cwd(), '.mock-dsh-home');
let cwd = process.cwd();
let initialized = false;
let seqCounter = 0;

const pendingServerRequests = new Map();
const sessions = new Map();

function writeFrame(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendNotification(method, params) {
  writeFrame({ jsonrpc: '2.0', method, params });
}

function sendRequest(method, params) {
  const id = `srv_${randomUUID().replaceAll('-', '')}`;
  return new Promise((resolve, reject) => {
    pendingServerRequests.set(id, { resolve, reject });
    writeFrame({ jsonrpc: '2.0', id, method, params });
  });
}

function encodeSegment(segment) {
  return encodeURIComponent(segment);
}

function projectDirName(targetCwd) {
  return encodeSegment(path.resolve(targetCwd));
}

function writeZstdSessionLog(sessionId, sessionCwd, events) {
  const dir = path.join(dshHome, 'sessions', projectDirName(sessionCwd), encodeSegment(sessionId));
  fs.mkdirSync(dir, { recursive: true });
  const header = {
    version: 4,
    sessionId,
    cwd: sessionCwd,
    createdAt: Date.now(),
  };
  const lines = [JSON.stringify({ header }), ...events.map((e) => JSON.stringify(e))].join('\n') + '\n';
  const compressed = zlib.zstdCompressSync(Buffer.from(lines, 'utf8'));
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), compressed);
}

async function runSessionTurn(sessionId, promptText) {
  const rec = sessions.get(sessionId);
  if (!rec) return;

  const events = [];
  const emitEvent = (type, data) => {
    const event = {
      seq: seqCounter++,
      time: Date.now(),
      type,
      data,
    };
    events.push(event);
    sendNotification('session.event', { sessionId, event });
    return event;
  };

  sendNotification('session.status', { sessionId, status: 'running' });
  emitEvent('turn/start', { turn: 0 });
  emitEvent('step/start', { turn: 0, step: 0 });

  const readCallId = `call_${randomUUID().slice(0, 8)}`;

  emitEvent('assistant/message', {
    turn: 0,
    step: 0,
    message: {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'Inspecting target workspace files and planning safe changes.' },
        { type: 'tool-call', id: readCallId, name: 'read', arguments: JSON.stringify({ path: 'README.md', offset: 1, limit: 40 }) },
      ],
    },
    usage: { inputTokens: 120, outputTokens: 45, cacheReadTokens: 60, reasoningTokens: 20, totalTokens: 225 },
  });

  emitEvent('tool/call', {
    turn: 0,
    step: 0,
    callId: readCallId,
    name: 'read',
    arguments: JSON.stringify({ path: 'README.md', offset: 1, limit: 40 }),
  });

  if (rec.approvalRequests) {
    const readOutcome = await sendRequest('approval/request', {
      sessionId,
      toolName: 'read',
      callId: readCallId,
      reason: 'Read README.md lines 1-40 inside workspace',
    });
    if (readOutcome?.outcome !== 'allowed-once') {
      emitEvent('tool/result', {
        turn: 0,
        step: 0,
        message: {
          role: 'tool',
          toolCallId: readCallId,
          isError: true,
          content: [{ type: 'text', text: `Rejected: ${readOutcome?.outcome}` }],
        },
      });
    } else {
      emitEvent('tool/result', {
        turn: 0,
        step: 0,
        message: {
          role: 'tool',
          toolCallId: readCallId,
          isError: false,
          content: [{ type: 'text', text: '# Sample Project\nReady.' }],
        },
      });
    }
  }

  const writeToolCallCount = promptText.includes('[MULTI_APPROVAL]') ? 2 : 1;
  // Trigger escalated command approval(s) unless prompt says "no-escalate"
  if (rec.approvalRequests && !promptText.includes('no-escalate')) {
    const approvalPromises = [];
    for (let idx = 0; idx < writeToolCallCount; idx++) {
      const bashCallId = `call_${randomUUID().slice(0, 8)}`;
      const cmd = `node -e "console.log(${123 + idx})"`;
      emitEvent('tool/call', {
        turn: 0,
        step: 1,
        callId: bashCallId,
        name: 'bash',
        arguments: JSON.stringify({ command: cmd }),
      });
      approvalPromises.push(
        sendRequest('approval/request', {
          sessionId,
          toolName: 'bash',
          callId: bashCallId,
          reason: `Execute command: ${cmd}`,
        }).then((bashApproval) => {
          emitEvent('tool/result', {
            turn: 0,
            step: 1,
            message: {
              role: 'tool',
              toolCallId: bashCallId,
              isError: bashApproval?.outcome !== 'allowed-once',
              content: [
                {
                  type: 'text',
                  text: bashApproval?.outcome === 'allowed-once' ? `${123 + idx}\n` : `Command ${bashApproval?.outcome ?? 'rejected'}`,
                },
              ],
            },
          });
        }),
      );
    }
    await Promise.all(approvalPromises);
  }

  // Trigger a user-question/ask if prompt includes "ask-question" or by default in mock
  if (rec.userQuestions && promptText.includes('ask-question')) {
    const qCallId = `call_${randomUUID().slice(0, 8)}`;
    emitEvent('tool/call', {
      turn: 0,
      step: 2,
      callId: qCallId,
      name: 'ask_user_question',
      arguments: JSON.stringify({
        questions: [{ id: 'target_mode', question: 'Which output mode do you prefer?' }],
      }),
    });
    const answerResp = await sendRequest('user-question/ask', {
      requestId: `q_${randomUUID().slice(0, 8)}`,
      sessionId,
      questions: [
        {
          id: 'target_mode',
          header: 'Output Mode',
          question: 'Which output mode do you prefer?',
          options: [
            { label: 'Compact (Recommended)', description: 'Minimal output' },
            { label: 'Verbose', description: 'Detailed output' },
          ],
          multiSelect: false,
        },
      ],
    });
    emitEvent('tool/result', {
      turn: 0,
      step: 2,
      message: {
        role: 'tool',
        toolCallId: qCallId,
        isError: false,
        content: [{ type: 'text', text: JSON.stringify(answerResp) }],
      },
    });
  }

  // Simulate editing a file if prompt says "edit-file"
  if (promptText.includes('edit-file')) {
    const editFile = path.join(rec.cwd, 'demo.txt');
    const prev = fs.existsSync(editFile) ? fs.readFileSync(editFile, 'utf8') : '';
    const next = prev + 'hello from mock dsh\n';
    fs.writeFileSync(editFile, next, 'utf8');
    const editCallId = `call_${randomUUID().slice(0, 8)}`;
    emitEvent('tool/call', {
      turn: 0,
      step: 3,
      callId: editCallId,
      name: 'edit',
      arguments: JSON.stringify({ path: 'demo.txt' }),
    });
    emitEvent('tool/result', {
      turn: 0,
      step: 3,
      message: {
        role: 'tool',
        toolCallId: editCallId,
        isError: false,
        content: [{ type: 'text', text: 'Edited demo.txt (+1 -0)' }],
      },
      meta: { path: 'demo.txt', additions: 1, deletions: 0 },
    });
  }

  // Emit team / subagent events if requested
  if (promptText.includes('with-team')) {
    const childId = `sub_${randomUUID().slice(0, 8)}`;
    sendNotification('subagent.started', { parentSessionId: sessionId, childSessionId: childId });
    emitEvent('team/member', { memberId: 'worker-1', role: 'coder', status: 'active' });
    emitEvent('team/task', { taskId: 't-1', title: 'Apply patch', status: 'completed' });
    sendNotification('subagent.finished', {
      provider: 'deepseek-official',
      agentId: childId,
      parentSessionId: sessionId,
      childSessionId: childId,
      status: 'ok',
      stopReason: 'completed',
    });
  }

  const sleepMatch = promptText.match(/\[SLEEP_MS=(\d+)\]/);
  if (sleepMatch?.[1]) {
    await new Promise((r) => setTimeout(r, Math.min(5000, Number.parseInt(sleepMatch[1], 10) || 0)));
  }

  if (promptText.includes('[BOARD_HELP_TOOL]')) {
    const helpCallId = `call_${randomUUID().slice(0, 8)}`;
    emitEvent('tool/call', {
      turn: 0,
      step: 3,
      callId: helpCallId,
      name: 'mcp__collab_board__board_request_help',
      arguments: JSON.stringify({
        blocker: 'Simulated board_request_help tool blocker',
        tried: 'Attempted local inspection',
        need: 'Supervisor decision via board or sendMessage',
        target: 'dsh-supervisor',
      }),
    });
    emitEvent('tool/result', {
      turn: 0,
      step: 3,
      message: {
        role: 'tool',
        toolCallId: helpCallId,
        isError: false,
        content: [
          {
            type: 'text',
            text: 'Upward help request posted (#1) for @dsh-supervisor. Control will pause at the assistance boundary until @dsh-supervisor replies.',
          },
        ],
      },
    });
  }

  const finalText = promptText.includes('[NEED_HELP]')
    ? '[need-help]\nblocker: Mock schema mismatch on API endpoint\ntried: Checked types and local config\nneed: Supervisor confirmation on v2 payload contract'
    : `Completed mock task for: ${promptText.slice(0, 80)}`;

  emitEvent('assistant/message', {
    turn: 0,
    step: 4,
    message: {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'All requested steps finished cleanly.' },
        { type: 'text', text: finalText },
      ],
    },
    usage: { inputTokens: 200, outputTokens: 60, cacheReadTokens: 100, reasoningTokens: 25, totalTokens: 360 },
  });
  emitEvent('step/end', { turn: 0, step: 4 });
  emitEvent('turn/end', { turn: 0, reason: { kind: 'completed' } });

  writeZstdSessionLog(sessionId, rec.cwd, events);

  rec.idle = true;
  sendNotification('session.status', { sessionId, status: 'idle' });
  const waiters = rec.waiters.splice(0);
  for (const w of waiters) w();
}

async function handleRequest(id, method, params = {}) {
  try {
    switch (method) {
      case 'initialize': {
        cwd = path.resolve(params.cwd || process.cwd());
        initialized = true;
        fs.mkdirSync(path.join(dshHome, 'profiles', 'sdk'), { recursive: true });
        if (process.env.MOCK_DSH_RECORD_INIT === '1') {
          const record = {
            provider: params.provider ?? null,
            model: params.model ?? null,
            hasReasoningEffort: Object.prototype.hasOwnProperty.call(params, 'reasoningEffort'),
            reasoningEffort: params.reasoningEffort ?? null,
            injectedApiKeyEnvNames: Object.keys(process.env)
              .filter((k) => /_API_KEY$|_TOKEN$/i.test(k))
              .sort(),
          };
          fs.writeFileSync(path.join(dshHome, 'last-initialize.json'), JSON.stringify(record, null, 2), 'utf8');
        }
        writeFrame({
          jsonrpc: '2.0',
          id,
          result: {
            serverInfo: {
              name: 'mock-deepseek-harness-sdk-runtime',
              version: '0.0.1',
            },
          },
        });
        return;
      }
      case 'session/prompt':
      case 'session/query': {
        if (!initialized) throw new Error('SDK server is not initialized');
        const sessionId = params.sessionId || `sess_${randomUUID().slice(0, 8)}`;
        const text = (params.contentBlocks || [])
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n');

        // Handle native `/permission <preset>` query synchronously without launching a full agent turn.
        if (method === 'session/query' && text.trim().startsWith('/permission')) {
          const preset = text.trim().slice('/permission'.length).trim() || 'workspace-write';
          const permEvent = {
            seq: seqCounter++,
            time: Date.now(),
            type: 'permission/preset',
            data: { preset },
          };
          sendNotification('session.event', { sessionId, event: permEvent });
          writeFrame({
            jsonrpc: '2.0',
            id,
            result: { kind: 'command', name: 'permission', commandId: `cmd_${randomUUID().slice(0, 8)}`, status: 'success', text: `preset ${preset}` },
          });
          return;
        }

        const rec = sessions.get(sessionId) || {
          sessionId,
          cwd,
          idle: false,
          waiters: [],
          approvalRequests: true,
          userQuestions: true,
        };
        rec.idle = false;
        sessions.set(sessionId, rec);
        const messageId = `msg_${randomUUID().slice(0, 8)}`;
        writeFrame({
          jsonrpc: '2.0',
          id,
          result: method === 'session/query' ? { kind: 'prompt', messageId } : { messageId },
        });
        setImmediate(() => {
          runSessionTurn(sessionId, text).catch((err) => {
            process.stderr.write(`mock turn error: ${err?.stack || err}\n`);
            rec.idle = true;
            const waiters = rec.waiters.splice(0);
            for (const w of waiters) w();
          });
        });
        return;
      }
      case 'session/resume': {
        const sessionId = params.sessionId;
        if (!sessions.has(sessionId)) {
          sessions.set(sessionId, {
            sessionId,
            cwd,
            idle: true,
            waiters: [],
            approvalRequests: true,
            userQuestions: true,
          });
        }
        writeFrame({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      case 'session/wait': {
        const rec = sessions.get(params.sessionId);
        if (!rec) throw new Error(`unknown SDK session: ${params.sessionId}`);
        if (!rec.idle) {
          await new Promise((resolve) => rec.waiters.push(resolve));
        }
        writeFrame({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      case 'session/working-directory/get': {
        const rec = sessions.get(params.sessionId);
        writeFrame({ jsonrpc: '2.0', id, result: { cwd: rec?.cwd || cwd } });
        return;
      }
      case 'session/working-directory/set': {
        const rec = sessions.get(params.sessionId);
        const nextCwd = path.resolve(params.path);
        if (rec) rec.cwd = nextCwd;
        writeFrame({ jsonrpc: '2.0', id, result: { cwd: nextCwd } });
        return;
      }
      case 'shutdown': {
        writeFrame({ jsonrpc: '2.0', id, result: {} });
        setTimeout(() => process.exit(0), 20);
        return;
      }
      default:
        writeFrame({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `unknown method: ${method}` },
        });
    }
  } catch (err) {
    writeFrame({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let frame;
  try {
    frame = JSON.parse(trimmed);
  } catch {
    return;
  }
  if ((typeof frame.id === 'string' || typeof frame.id === 'number') && typeof frame.method === 'string') {
    handleRequest(frame.id, frame.method, frame.params);
  } else if ((typeof frame.id === 'string' || typeof frame.id === 'number') && frame.method === undefined) {
    const pending = pendingServerRequests.get(frame.id);
    if (pending) {
      pendingServerRequests.delete(frame.id);
      if (frame.error) pending.reject(new Error(frame.error.message || 'RPC error'));
      else pending.resolve(frame.result);
    }
  }
});
