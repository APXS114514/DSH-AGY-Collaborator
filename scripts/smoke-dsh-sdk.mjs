#!/usr/bin/env node
/**
 * Phase 0 Smoke Test for `dsh --profile sdk` JSON-RPC protocol & DSH_HOME isolation.
 * Usage:
 *   node scripts/smoke-dsh-sdk.mjs --mock
 *   node scripts/smoke-dsh-sdk.mjs --handshake-only
 *   node scripts/smoke-dsh-sdk.mjs --live-prompt
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const useMock = args.has('--mock');
const handshakeOnly = args.has('--handshake-only');

const collabHome =
  process.env.AGY_DSH_COLLAB_HOME?.trim() ||
  (useMock ? path.join(os.tmpdir(), `agy-dsh-smoke-${randomUUID().slice(0, 8)}`) : path.join(os.homedir(), '.dsh-agy-collab'));
const dshHome = path.join(collabHome, 'dsh-home');
fs.mkdirSync(dshHome, { recursive: true });

function listRelativeFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const stack = [''];
  while (stack.length > 0) {
    const rel = stack.pop();
    const abs = path.join(dir, rel);
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      out.push(childRel);
      if (entry.isDirectory()) stack.push(childRel);
    }
  }
  return out.sort();
}

const realHomeSessionsDir = path.join(os.homedir(), '.dsh', 'sessions');
let beforeRealSessions = [];
try {
  beforeRealSessions = listRelativeFiles(realHomeSessionsDir);
} catch {
  beforeRealSessions = [];
}

function readHomeDeepSeekKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY;
  const envFile = path.join(os.homedir(), '.dsh', '.env');
  try {
    if (fs.existsSync(envFile)) {
      const txt = fs.readFileSync(envFile, 'utf8');
      const m = txt.match(/^\s*DEEPSEEK_API_KEY\s*=\s*(.+)\s*$/m);
      if (m?.[1]) return m[1].trim().replace(/^["']|["']$/g, '');
    }
  } catch {
    // ignore outside-sandbox read failure
  }
  const credFile = path.join(os.homedir(), '.dsh', '.credentials.yaml');
  try {
    if (fs.existsSync(credFile)) {
      const txt = fs.readFileSync(credFile, 'utf8');
      const m = txt.match(/^\s*DEEPSEEK_API_KEY\s*:\s*["']?([^"'\r\n#]+)["']?/m);
      if (m?.[1]) return m[1].trim();
    }
  } catch {
    // ignore
  }
  return undefined;
}

let dshBinPath;
if (!useMock) {
  try {
    const { locateDshBin } = await import('../packages/shared/dist/dsh-locate.js');
    dshBinPath = locateDshBin();
  } catch {
    dshBinPath = undefined;
  }
}
const fallbackDshCmd = process.platform === 'win32' ? 'dsh.cmd' : 'dsh';
const childCmd = useMock ? process.execPath : dshBinPath && fs.existsSync(dshBinPath) ? process.execPath : fallbackDshCmd;
const childArgs = useMock
  ? [path.join(repoRoot, 'scripts', 'mock-dsh-sdk-server.mjs')]
  : dshBinPath && fs.existsSync(dshBinPath)
    ? [dshBinPath, '--profile', 'sdk']
    : ['--profile', 'sdk'];

const childEnv = {
  ...process.env,
  DSH_HOME: dshHome,
};
if (!useMock) {
  const key = readHomeDeepSeekKey();
  if (key) childEnv.DEEPSEEK_API_KEY = key;
}

const child = spawn(childCmd, childArgs, {
  cwd: repoRoot,
  env: childEnv,
  stdio: ['pipe', 'pipe', 'pipe'],
});

const stderrLines = [];
child.stderr.setEncoding('utf8');
child.stderr.on('data', (chunk) => {
  for (const l of chunk.split(/\r?\n/)) if (l.trim()) stderrLines.push(l);
});

const pending = new Map();
const observedEvents = [];
let interceptedApproval = 0;
let interceptedQuestion = 0;

function sendFrame(frame) {
  child.stdin.write(`${JSON.stringify(frame)}\n`);
}

function rpcRequest(method, params, timeoutMs = 30000) {
  const id = `cli_${randomUUID().replaceAll('-', '')}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`RPC timeout (${timeoutMs}ms) on ${method}`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    sendFrame({ jsonrpc: '2.0', id, method, params });
  });
}

const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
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
    if (frame.method === 'approval/request') {
      interceptedApproval++;
      sendFrame({ jsonrpc: '2.0', id: frame.id, result: { outcome: 'allowed-once' } });
    } else if (frame.method === 'user-question/ask') {
      interceptedQuestion++;
      const answers = (frame.params?.questions || []).map((q) => ({
        id: q.id,
        selected: q.options?.[0]?.label ? [q.options[0].label] : ['ok'],
      }));
      sendFrame({ jsonrpc: '2.0', id: frame.id, result: { answers } });
    } else {
      sendFrame({ jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'unsupported' } });
    }
    return;
  }

  if ((typeof frame.id === 'string' || typeof frame.id === 'number') && frame.method === undefined) {
    const waiter = pending.get(frame.id);
    if (!waiter) return;
    pending.delete(frame.id);
    if (frame.error) waiter.reject(new Error(`${frame.error.message} (code=${frame.error.code})`));
    else waiter.resolve(frame.result);
    return;
  }

  if (typeof frame.method === 'string') {
    observedEvents.push(frame);
  }
});

async function main() {
  try {
    const initRes = await rpcRequest(
      'initialize',
      {
        cwd: repoRoot,
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        approvalRequests: true,
        capabilities: { userQuestions: true },
      },
      45000,
    );
    console.log('[smoke] initialize ok:', JSON.stringify(initRes));

    if (!handshakeOnly) {
      const sessionId = `smoke_${randomUUID().slice(0, 8)}`;
      const promptRes = await rpcRequest('session/prompt', {
        sessionId,
        contentBlocks: [
          {
            type: 'text',
            text: useMock
              ? 'Please inspect README, ask-question, and with-team.'
              : 'Use the read tool to read lines 1-3 of package.json in the current directory, then reply with DONE.',
          },
        ],
      });
      console.log('[smoke] session/prompt ok:', JSON.stringify(promptRes));

      await rpcRequest('session/wait', { sessionId }, 60000);
      console.log('[smoke] session/wait ok');
    }

    const shutRes = await rpcRequest('shutdown', {}, 15000);
    console.log('[smoke] shutdown ok:', JSON.stringify(shutRes));

    await new Promise((resolve) => child.once('exit', resolve));

    let afterRealSessions = [];
    try {
      afterRealSessions = listRelativeFiles(realHomeSessionsDir);
    } catch {
      afterRealSessions = [];
    }

    if (JSON.stringify(beforeRealSessions) !== JSON.stringify(afterRealSessions)) {
      throw new Error('ISOLATION BREACH: ~/.dsh/sessions changed during smoke test!');
    }

    console.log('[smoke] summary:', JSON.stringify({
      mode: useMock ? 'mock' : handshakeOnly ? 'live-handshake' : 'live-prompt',
      dshHome,
      sdkProfileExists: fs.existsSync(path.join(dshHome, 'profiles', 'sdk')),
      eventsReceived: observedEvents.length,
      interceptedApproval,
      interceptedQuestion,
      realDshSessionsUnchanged: true,
    }));
  } finally {
    if (!child.killed && child.exitCode === null) {
      child.kill();
    }
    if (useMock && collabHome.startsWith(os.tmpdir())) {
      fs.rmSync(collabHome, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('[smoke] FAILED:', err);
  if (stderrLines.length > 0) {
    console.error('[smoke] child stderr:\n' + stderrLines.slice(-20).join('\n'));
  }
  process.exit(1);
});
