import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { acknowledgeBoardRead, postBoardMessage, readBoardMessages } from '@agy-dsh-collab/shared';
import { z } from 'zod';

interface BoardCliArgs {
  collabHome?: string;
  boardId: string;
  author: string;
  taskId?: string;
  channel: string;
  supervisor?: string;
}

function parseBoardCliArgs(argv: string[]): BoardCliArgs {
  let collabHome: string | undefined;
  let boardId = 'default';
  let author = 'dsh-worker';
  let taskId: string | undefined;
  let channel = 'main';
  let supervisor: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const val = argv[i + 1];
    if (!flag || val === undefined) continue;
    switch (flag) {
      case '--collab-home':
        collabHome = val;
        i += 1;
        break;
      case '--board-id':
        boardId = val;
        i += 1;
        break;
      case '--author':
        author = val;
        i += 1;
        break;
      case '--task-id':
        taskId = val;
        i += 1;
        break;
      case '--channel':
        channel = val;
        i += 1;
        break;
      case '--supervisor':
        supervisor = val;
        i += 1;
        break;
      default:
        break;
    }
  }

  return { collabHome, boardId, author, taskId, channel, supervisor };
}

const PostSchema = z.object({
  body: z.string().min(1),
  channel: z.string().optional(),
  kind: z.enum(['post', 'report', 'handoff']).optional(),
  mentions: z.array(z.string()).optional(),
});

const ReadSchema = z.object({
  since: z.number().int().min(0).optional(),
  channel: z.string().optional(),
  limit: z.number().int().positive().max(100).optional(),
});

const RequestHelpSchema = z.object({
  blocker: z.string().min(1),
  tried: z.string().min(1),
  need: z.string().min(1),
  target: z.string().optional(),
  severity: z.enum(['info', 'blocked', 'architecture']).optional(),
});

/**
 * Minimal stdio MCP server mounted inside isolated DSH worker sessions ONLY when `boardId` is active.
 * Exposes `board_post`, `board_read`, and `board_request_help` directly against `AGY_DSH_COLLAB_HOME/boards/`.
 */
export async function runBoardMcpCli(argv: string[]): Promise<void> {
  const cfg = parseBoardCliArgs(argv);
  const server = new Server(
    { name: 'collab_board', version: '0.2.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'board_post',
        description:
          'Post a concise conclusion, status report, or peer handoff to the shared collaboration message board. Include #seq/file paths instead of raw dumps.',
        inputSchema: {
          type: 'object',
          required: ['body'],
          properties: {
            body: { type: 'string', description: 'Concise message, findings, or handoff note (can mention @name / @all).' },
            channel: { type: 'string', description: `Target channel (defaults to "${cfg.channel}").` },
            kind: { type: 'string', enum: ['post', 'report', 'handoff'], description: 'Use report for FYI or completion (no automatic wake). Use post or handoff with @name to request action.' },
            mentions: { type: 'array', items: { type: 'string' }, description: 'Optional explicit @mentions.' },
          },
        },
      },
      {
        name: 'board_read',
        description:
          'Read incremental messages from your channel or addressed to you on the shared message board.',
        inputSchema: {
          type: 'object',
          properties: {
            since: { type: 'number', description: 'Return messages strictly after this #seq number.' },
            channel: { type: 'string', description: 'Optional channel filter.' },
            limit: { type: 'number', description: 'Max messages to return (default 30).' },
          },
        },
      },
      {
        name: 'board_request_help',
        description:
          'Escalate upward to your Antigravity supervisor or boss when blocked repeatedly, suspecting a flawed architectural assumption, or needing Antigravity-only plugins/browser/debugging.',
        inputSchema: {
          type: 'object',
          required: ['blocker', 'tried', 'need'],
          properties: {
            blocker: { type: 'string', description: 'Exact blocker or contradiction encountered.' },
            tried: { type: 'string', description: 'What was already attempted and why it did not resolve the issue.' },
            need: { type: 'string', description: 'Specific decision, guidance, or Antigravity-side action requested.' },
            target: { type: 'string', description: `Supervisor/boss handle (defaults to "${cfg.supervisor || 'boss'}").` },
            severity: { type: 'string', enum: ['info', 'blocked', 'architecture'] },
          },
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      if (req.params.name === 'board_post') {
        const parsed = PostSchema.parse(req.params.arguments ?? {});
        const msg = postBoardMessage(
          {
            boardId: cfg.boardId,
            author: cfg.author,
            authorKind: 'dsh',
            taskId: cfg.taskId,
            channel: parsed.channel?.trim() || cfg.channel,
            kind: parsed.kind ?? 'post',
            body: parsed.body,
            mentions: parsed.mentions,
          },
          cfg.collabHome,
        );
        return {
          content: [{ type: 'text', text: `Posted #${msg.seq} to #${msg.channel} (${msg.mentions.join(' ') || 'no mentions'}).` }],
          structuredContent: { seq: msg.seq, channel: msg.channel, mentions: msg.mentions },
        };
      }

      if (req.params.name === 'board_read') {
        const parsed = ReadSchema.parse(req.params.arguments ?? {});
        const msgs = readBoardMessages(
          cfg.boardId,
          {
            since: parsed.since,
            channel: parsed.channel,
            forMember: cfg.author,
            limit: parsed.limit ?? 30,
          },
          cfg.collabHome,
        );
        if (cfg.taskId) acknowledgeBoardRead(cfg.boardId, cfg.author, cfg.taskId, msgs, cfg.collabHome);
        const lines =
          msgs.length === 0
            ? [`[Board ${cfg.boardId}] No new messages.`]
            : msgs.map((m) => `#${m.seq} [#${m.channel}] @${m.author} (${m.kind}): ${m.body}`);
        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: { boardId: cfg.boardId, messages: msgs },
        };
      }

      if (req.params.name === 'board_request_help') {
        const parsed = RequestHelpSchema.parse(req.params.arguments ?? {});
        const targetHandle = (parsed.target?.trim() || cfg.supervisor || 'boss').replace(/^@/, '');
        const body = `@${targetHandle} [need-help] Blocker: ${parsed.blocker} | Tried: ${parsed.tried} | Need: ${parsed.need}`;
        const msg = postBoardMessage(
          {
            boardId: cfg.boardId,
            author: cfg.author,
            authorKind: 'dsh',
            taskId: cfg.taskId,
            channel: cfg.channel,
            kind: 'help',
            mentions: [`@${targetHandle}`],
            body,
            helpPayload: {
              blocker: parsed.blocker,
              tried: parsed.tried,
              need: parsed.need,
              severity: parsed.severity ?? 'blocked',
            },
          },
          cfg.collabHome,
        );
        return {
          content: [
            {
              type: 'text',
              text: `Upward help request posted (#${msg.seq}) for @${targetHandle}. Control will pause at the assistance boundary until @${targetHandle} replies.`,
            },
          ],
          structuredContent: { seq: msg.seq, target: targetHandle, status: 'NEEDS_ASSISTANCE' },
        };
      }

      throw new Error(`Unknown board tool: ${req.params.name}`);
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
