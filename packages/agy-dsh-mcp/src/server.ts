import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from '../package.json' with { type: 'json' };
import {
  STANDARD_REASONING_EFFORTS,
  clearSessionPlan,
  formatModelCatalogCard,
  getCollabChangeBus,
  getCollabPaths,
  injectHtmlWidthAttr,
  listBoards,
  loadSessionPlan,
  postBoardMessage,
  readAntigravityConversationWidth,
  readBoardMessages,
  readBoardRoster,
  saveSessionPlan,
  upsertBoardMember,
} from '@agy-dsh-collab/shared';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ConversationResolver } from './conversation-resolver.js';
import {
  formatMembersCard,
  formatStatusCard,
  formatWaitAnyCard,
  type ListModelsViewResult,
  TaskManager,
  toStructuredTaskView,
} from './task-manager.js';

export const APP_RESOURCE_URI = 'ui://agy-dsh-collab/app.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

const PermissionModeSchema = z.enum(['read-only', 'workspace-write', 'auto', 'danger-full-access']);

const DispatchSchema = z.object({
  prompt: z.string().min(1),
  cwd: z.string().min(1),
  sessionId: z.string().optional(),
  model: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  reasoningEffort: z.enum(STANDARD_REASONING_EFFORTS).optional(),
  allowUnlistedOverride: z.boolean().optional(),
  permissionMode: PermissionModeSchema.optional(),
  confirmDangerFullAccess: z.boolean().optional(),
  workspace: z.enum(['inherit', 'worktree']).optional(),
  baseRef: z.string().optional(),
  boardId: z.string().optional(),
  boardChannel: z.string().optional(),
  supervisor: z.string().optional(),
  conversationId: z.string().optional(),
  parentConversationId: z.string().optional(),
  rootConversationId: z.string().optional(),
  role: z.string().optional(),
  name: z.string().optional(),
  enableTeam: z.boolean().optional(),
  wait: z.boolean().optional(),
  maxWaitMs: z.number().int().positive().optional(),
});

const WaitSchema = z
  .object({
    taskId: z.string().min(1).optional(),
    taskIds: z.array(z.string().min(1)).optional(),
    maxWaitMs: z.number().int().positive().optional(),
  })
  .refine((v) => Boolean(v.taskId?.trim() || (v.taskIds && v.taskIds.length > 0)), {
    message: 'Specify taskId or non-empty taskIds',
  });

const SendMessageSchema = z
  .object({
    taskId: z.string().optional(),
    sessionId: z.string().optional(),
    message: z.string().min(1),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    reasoningEffort: z.enum(STANDARD_REASONING_EFFORTS).optional(),
    wait: z.boolean().optional(),
    maxWaitMs: z.number().int().positive().optional(),
  })
  .refine((v) => Boolean(v.taskId?.trim() || v.sessionId?.trim()), {
    message: 'Either taskId or sessionId is required',
  });

const SetPermissionSchema = z.object({
  taskId: z.string().min(1),
  permissionMode: PermissionModeSchema,
  confirmDangerFullAccess: z.boolean().optional(),
});

const WorktreeSchema = z.object({
  taskId: z.string().min(1),
  action: z.enum(['status', 'diff', 'merge', 'cherry_pick', 'cleanup']),
  force: z.boolean().optional(),
});

const ListMembersSchema = z.object({
  cwd: z.string().optional(),
  includeCompleted: z.boolean().optional(),
});

const ListModelsSchema = z.object({
  conversationId: z.string().optional(),
  rootConversationId: z.string().optional(),
  includeAll: z.boolean().optional(),
  refresh: z.boolean().optional(),
});

const SessionModelItemSchema = z.object({
  modelKey: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.enum(STANDARD_REASONING_EFFORTS).optional(),
});

const SetSessionModelsSchema = z.object({
  conversationId: z.string().optional(),
  rootConversationId: z.string().optional(),
  models: z.array(SessionModelItemSchema).min(1),
  defaultModelKey: z.string().optional(),
  saveAsGlobalDefault: z.boolean().optional(),
});

const DecideApprovalSchema = z.object({
  taskId: z.string().min(1),
  requestId: z.string().min(1),
  outcome: z.enum(['allowed-once', 'rejected', 'cancelled']),
  note: z.string().optional(),
  waitAfter: z.boolean().optional(),
  maxWaitMs: z.number().int().positive().optional(),
});

const AnswerQuestionSchema = z.object({
  taskId: z.string().min(1),
  requestId: z.string().min(1),
  answers: z
    .array(
      z.object({
        id: z.string().min(1),
        selected: z.array(z.string()),
        custom: z.string().optional(),
      }),
    )
    .default([]),
  cancelled: z.boolean().optional(),
  waitAfter: z.boolean().optional(),
  maxWaitMs: z.number().int().positive().optional(),
});

const CancelSchema = z.object({
  taskId: z.string().min(1),
});

const OpenBoardSchema = z.object({
  cwd: z.string().optional(),
});

const BoardPostSchema = z.object({
  boardId: z.string().min(1),
  author: z.string().min(1),
  authorKind: z.enum(['boss', 'supervisor', 'system']).optional(),
  body: z.string().min(1),
  channel: z.string().optional(),
  kind: z.enum(['post', 'report', 'help', 'handoff', 'system']).optional(),
  mentions: z.array(z.string()).optional(),
  taskId: z.string().optional(),
  conversationId: z.string().optional(),
});

const BoardReadSchema = z.object({
  boardId: z.string().min(1),
  since: z.number().int().min(0).optional(),
  channel: z.string().optional(),
  forMember: z.string().optional(),
  limit: z.number().int().positive().max(100).optional(),
});

const BoardWaitSchema = z.object({
  boardId: z.string().min(1),
  afterSeq: z.number().int().min(0).optional(),
  forMember: z.string().optional(),
  channel: z.string().optional(),
  kinds: z.array(z.enum(['post', 'report', 'help', 'handoff', 'system'])).optional(),
  timeoutMs: z.number().int().positive().max(300_000).optional(),
});

const BoardMembersSchema = z.object({
  boardId: z.string().min(1),
});

const PlanSwarmThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  goal: z.string().optional(),
  tasks: z.array(z.string().min(1)).default([]),
});

const PlanSwarmSchema = z.object({
  conversationId: z.string().min(1).optional(),
  rootConversationId: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  goal: z.object({ title: z.string().min(1), line: z.string().optional() }).optional(),
  tasks: z.record(z.string(), z.string()).optional(),
  threads: z.array(PlanSwarmThreadSchema).max(12).optional(),
  boardId: z.string().min(1).optional(),
  supervisorName: z.string().min(1).optional(),
  clear: z.boolean().optional(),
});

const AppListRunsSchema = z.object({
  cwd: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
  rootConversationId: z.string().optional(),
  boardId: z.string().optional(),
});

const AppGetTimelineSchema = z.object({
  taskId: z.string().min(1),
  afterSeq: z.number().int().min(-1).optional(),
});

const AppGetEventDetailSchema = z.object({
  taskId: z.string().min(1),
  eventId: z.string().min(1),
});

const AppGetDiffSchema = z.object({
  taskId: z.string().min(1),
  filePath: z.string().min(1),
  eventId: z.string().min(1).optional(),
});

const AppDeleteRunsSchema = z.object({
  taskIds: z.array(z.string().min(1)).optional(),
  mode: z.enum(['completed', 'all']).optional(),
});

const AppGetBoardSchema = z.object({
  boardId: z.string().min(1),
  since: z.number().int().min(0).optional(),
  channel: z.string().optional(),
});

const AppWaitChangeSchema = z.object({
  sinceRev: z.number().int().min(0).optional(),
  timeoutMs: z.number().int().positive().max(30_000).optional(),
});

const AppGetModelsSchema = z.object({
  refresh: z.boolean().optional(),
});

const AppSetDefaultsSchema = z.object({
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  reasoningEffort: z.enum(STANDARD_REASONING_EFFORTS).optional(),
});

const AppGetSessionModelsSchema = z.object({
  conversationId: z.string().min(1).optional(),
  rootConversationId: z.string().min(1).optional(),
  refresh: z.boolean().optional(),
});

const AppSetSessionModelsSchema = z.object({
  conversationId: z.string().min(1).optional(),
  rootConversationId: z.string().min(1).optional(),
  models: z.array(SessionModelItemSchema).min(1),
  defaultModelKey: z.string().min(1).optional(),
  saveAsGlobalDefault: z.boolean().optional(),
});

function formatAppSessionModelsPayload(
  view: ListModelsViewResult,
  conversationId?: string,
): Record<string, unknown> {
  return {
    scope: view.rootConversationId ? 'session' : 'global',
    conversationId: conversationId || null,
    rootConversationId: view.rootConversationId || null,
    policySource: view.policySource,
    locked: view.lockState.locked,
    activeCount: view.lockState.activeCount,
    activeTaskIds: view.lockState.activeTaskIds,
    lockReason: view.lockState.reason || null,
    policy: view.policy,
    defaults: view.defaults,
    providers: view.providers,
    models: view.models,
  };
}

const INLINE_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
};

const BOARD_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
  'com.google.antigravity/ui': {
    entrypoints: [{ type: 'global', title: 'DSH Collab' }],
  },
};

const APP_RESOURCE_META = {
  ui: {
    prefersBorder: false,
    csp: {
      resourceDomains: [
        'https://fonts.googleapis.com',
        'https://fonts.gstatic.com',
      ],
    },
  },
  'com.google.antigravity/ui': {
    scrollable: false,
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

const FALLBACK_APP_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>DSH Collab</title></head>
<body style="font-family:system-ui,sans-serif;padding:16px">
  <h3>DSH Collab UI bundle not found</h3>
  <p>Build <code>packages/agy-dsh-app-ui</code> or set <code>AGY_DSH_APP_HTML</code>.</p>
</body>
</html>`;

export function loadAppHtml(appHtmlPathOverride?: string): string {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    appHtmlPathOverride,
    process.env.AGY_DSH_APP_HTML,
    path.join(__dirname, 'app.html'),
    path.resolve(__dirname, '..', '..', 'agy-dsh-app-ui', 'dist', 'index.html'),
    path.resolve(__dirname, '..', 'dist', 'app.html'),
  ].filter((p): p is string => Boolean(p && p.trim().length > 0));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return fs.readFileSync(candidate, 'utf8');
      }
    } catch {
      // try next
    }
  }
  return FALLBACK_APP_HTML;
}

export interface CreateCollabMcpServerOptions {
  collabHome?: string;
  userDshHome?: string;
  sdkCommandOverride?: string[];
  appHtmlPath?: string;
  appDataDirs?: string[];
}

export function createCollabMcpServer(options: CreateCollabMcpServerOptions = {}): {
  server: Server;
  taskManager: TaskManager;
} {
  const conversationResolver = new ConversationResolver({ appDataDirs: options.appDataDirs });
  const taskManager = new TaskManager({
    collabHome: options.collabHome,
    userDshHome: options.userDshHome,
    sdkCommandOverride: options.sdkCommandOverride,
    conversationResolver,
  });
  const changeBus = getCollabChangeBus(options.collabHome);

  const server = new Server(
    { name: 'agy-dsh-collab', version: manifest.version },
    {
      capabilities: { tools: {}, resources: {} },
      instructions: [
        'Use dsh_list_models with the root conversation ID to check the enabled session pool before dsh_dispatch.',
        'Preserve the requested permission mode. Use dsh_wait and dsh_send_message to monitor and resume existing tasks.',
        'For swarms, share a boardId. Use report for informational updates and handoff with @name for action.',
        'Resolve NEEDS_ASSISTANCE before declaring completion. Never escalate permissions without explicit user approval.',
      ].join(' '),
    },
  );

  const normalizeCwdKey = (cwd: string): string =>
    path.resolve(cwd).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

  const resolveBoardsWithOptionalCwd = (
    cwdFilter: string | undefined,
    filteredRuns: ReturnType<typeof conversationResolver.resolveRuns>['runs'],
    fallbackResolved: ReturnType<typeof conversationResolver.resolveRuns>,
  ) => {
    const ownerResolved = cwdFilter
      ? conversationResolver.resolveRuns(taskManager.listRuns({ limit: 200 }))
      : fallbackResolved;
    const enriched = conversationResolver.resolveBoards(
      listBoards(options.collabHome),
      ownerResolved.runs,
      ownerResolved.sessions,
      options.collabHome,
    );
    if (!cwdFilter) return enriched;
    const targetKey = normalizeCwdKey(cwdFilter);
    const filteredBoardIds = new Set(filteredRuns.map((r) => r.boardId).filter(Boolean));
    return enriched.filter((b) => {
      if (filteredBoardIds.has(b.boardId)) return true;
      return Boolean(b.cwd && normalizeCwdKey(b.cwd) === targetKey);
    });
  };

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_RESOURCE_URI,
        name: 'DSH Collab Timeline & Board',
        description: 'Collapsible native-style DSH execution timeline, diff viewer, lineage & shared board.',
        mimeType: APP_MIME_TYPE,
        _meta: APP_RESOURCE_META,
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    if (req.params.uri !== APP_RESOURCE_URI) {
      throw new Error(`Unknown resource URI: ${req.params.uri}`);
    }
    return {
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_MIME_TYPE,
          text: injectHtmlWidthAttr(loadAppHtml(options.appHtmlPath), readAntigravityConversationWidth()),
          _meta: APP_RESOURCE_META,
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'dsh_dispatch',
        description:
          'On-demand dispatch to local DeepSeek Harness (dsh --profile sdk) in isolated AGY_DSH_COLLAB_HOME. Supports 4 DSH permission presets (read-only / workspace-write / auto / danger-full-access), optional Git worktree isolation, optional 0-token shared message board, and DSH Agent Teams.',
        inputSchema: {
          type: 'object',
          required: ['prompt', 'cwd'],
          properties: {
            prompt: { type: 'string', description: 'Task instructions for the DeepSeek Harness member.' },
            cwd: { type: 'string', description: 'Absolute workspace directory path.' },
            sessionId: { type: 'string', description: 'Optional existing DSH sessionId to resume/continue.' },
            model: {
              type: 'string',
              description:
                'Model ID (or "<provider>/<model>") enabled in the current Session model pool (e.g. deepseek-flash, deepseek-v4-pro, zai/glm-5.3-flash, cheap-claude/claude-opus-5-5). Omit to use Session default.',
            },
            provider: {
              type: 'string',
              description: 'Optional provider channel ID (e.g. deepseek-official, zai, openrouter, free-opus).',
            },
            reasoningEffort: {
              type: 'string',
              enum: [...STANDARD_REASONING_EFFORTS],
              description:
                'Optional thinking effort (off | minimal | low | medium | high | xhigh | max), validated against the selected model. Omit for Session/adaptive default (omitted on wire for non-reasoning models).',
            },
            allowUnlistedOverride: {
              type: 'boolean',
              description:
                'ONLY pass true when the user explicitly requested a model not in the current Session enabled pool for this single run. NEVER set true autonomously without explicit user naming.',
            },
            permissionMode: {
              type: 'string',
              enum: ['read-only', 'workspace-write', 'auto', 'danger-full-access'],
              description:
                'DSH permission preset (default workspace-write). SAFETY: Never self-escalate to danger-full-access without explicit user instruction or Tier-3 ask_question confirmation + confirmDangerFullAccess=true.',
            },
            confirmDangerFullAccess: {
              type: 'boolean',
              description: 'Required explicit boolean confirmation ONLY when user explicitly authorized danger-full-access.',
            },
            workspace: {
              type: 'string',
              enum: ['inherit', 'worktree'],
              description: 'Workspace mode: inherit (default, shared cwd) or worktree (isolated git worktree + branch under AGY_DSH_COLLAB_HOME).',
            },
            baseRef: { type: 'string', description: 'Optional git ref/commit for worktree creation (defaults to HEAD).' },
            boardId: { type: 'string', description: 'Optional shared message board ID to attach for cross-engine @mention coordination.' },
            boardChannel: { type: 'string', description: 'Optional board channel/department (defaults to "main").' },
            supervisor: { type: 'string', description: 'Optional supervisor/boss handle for reporting and upward assistance.' },
            conversationId: {
              type: 'string',
              description: 'Antigravity Conversation ID invoking this run.',
            },
            parentConversationId: {
              type: 'string',
              description: 'Optional parent Antigravity Conversation ID when dispatched by a subagent/swarm worker.',
            },
            rootConversationId: {
              type: 'string',
              description: 'Optional root main Antigravity Conversation ID for sidecar lineage aggregation.',
            },
            role: { type: 'string', description: 'Optional role title (e.g. "Backend Implementer", "Code Reviewer").' },
            name: { type: 'string', description: 'Optional short member name (e.g. "coder-1", "reviewer").' },
            enableTeam: {
              type: 'boolean',
              description: 'Enable DSH internal Agent Teams (shared task board + subagent/fork/send_message) inside isolated DSH_HOME.',
            },
            wait: {
              type: 'boolean',
              description: 'If false, start the member and return RUNNING immediately for parallel fan-out. Defaults to true.',
            },
            maxWaitMs: { type: 'number', description: 'Max milliseconds to wait before returning current state.' },
          },
        },
        _meta: INLINE_META,
      },
      {
        name: 'dsh_wait',
        description:
          'Wait on a single taskId or Wait Any across multiple parallel taskIds until any worker reaches a boundary (completed, approval, question, needs-assistance, failed, or maxWaitMs).',
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string', description: 'Single DSH taskId to wait on.' },
            taskIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Wait Any: list of parallel taskIds; returns as soon as any task reaches a boundary, plus summaries of remaining tasks.',
            },
            maxWaitMs: { type: 'number' },
          },
        },
      },
      {
        name: 'dsh_send_message',
        description:
          'Send a follow-up instruction, steering note, assistance resolution, or resume command (for COMPLETED / INTERRUPTED / NEEDS_ASSISTANCE sessions) to an existing DSH member. Optionally switch model or reasoningEffort when resuming an idle/completed/interrupted session.',
        inputSchema: {
          type: 'object',
          required: ['message'],
          properties: {
            taskId: { type: 'string', description: 'Target DSH taskId.' },
            sessionId: { type: 'string', description: 'Target DSH sessionId (if taskId not provided).' },
            message: { type: 'string', description: 'Follow-up prompt, guidance, or review feedback.' },
            provider: {
              type: 'string',
              description: 'Optional provider override when resuming an idle/completed/interrupted session.',
            },
            model: {
              type: 'string',
              description: 'Optional model override when resuming an idle/completed/interrupted session.',
            },
            reasoningEffort: {
              type: 'string',
              enum: [...STANDARD_REASONING_EFFORTS],
              description: 'Optional thinking effort override when resuming (must be supported by target model).',
            },
            wait: { type: 'boolean', description: 'Wait up to maxWaitMs for next boundary (default true).' },
            maxWaitMs: { type: 'number' },
          },
        },
        _meta: INLINE_META,
      },
      {
        name: 'dsh_set_permission',
        description:
          'Dynamically switch an existing DSH task between read-only, workspace-write, auto, or (only with explicit user confirmation) danger-full-access via native /permission.',
        inputSchema: {
          type: 'object',
          required: ['taskId', 'permissionMode'],
          properties: {
            taskId: { type: 'string' },
            permissionMode: { type: 'string', enum: ['read-only', 'workspace-write', 'auto', 'danger-full-access'] },
            confirmDangerFullAccess: { type: 'boolean' },
          },
        },
      },
      {
        name: 'dsh_worktree',
        description:
          'Inspect status/diff, integrate (merge or cherry_pick into main repo), or safely cleanup an isolated Git worktree attached to a task (never runs git push).',
        inputSchema: {
          type: 'object',
          required: ['taskId', 'action'],
          properties: {
            taskId: { type: 'string' },
            action: { type: 'string', enum: ['status', 'diff', 'merge', 'cherry_pick', 'cleanup'] },
            force: { type: 'boolean', description: 'Force cleanup even with unmerged/dirty changes (use with care).' },
          },
        },
      },
      {
        name: 'dsh_list_members',
        description:
          'List DSH Collab members (root executors and their DSH subagents/teammates), permission modes, models, live status, boards, and Agent Team task counts.',
        inputSchema: {
          type: 'object',
          properties: {
            cwd: { type: 'string', description: 'Optional workspace filter.' },
            includeCompleted: { type: 'boolean', description: 'Include finished members (default true).' },
          },
        },
      },
      {
        name: 'dsh_list_models',
        description:
          'Inspect DSH available models across official DeepSeek and local DSH Web/Desktop llm-pi-ai channels. When conversationId is provided (default includeAll=false), returns ONLY the current Session checked+ready whitelist, default model, lock status, and unselected summary. Pass includeAll: true to see every discovered channel.',
        inputSchema: {
          type: 'object',
          properties: {
            conversationId: { type: 'string', description: 'Optional Antigravity conversationId to scope the Session model pool.' },
            rootConversationId: { type: 'string', description: 'Optional root conversationId.' },
            includeAll: { type: 'boolean', description: 'When true, list all discovered channels (including unchecked/missing-key models).' },
            refresh: { type: 'boolean', description: 'Bypass provider capability cache and re-read from DSH.' },
          },
        },
      },
      {
        name: 'dsh_set_session_models',
        description:
          'Configure the checked Session model pool (models + defaultModelKey + per-model reasoningEffort), synced bi-directionally with the Sidecar Models tab. Blocked with an error while tasks in this Session are active (RUNNING / WAITING_* / NEEDS_ASSISTANCE).',
        inputSchema: {
          type: 'object',
          required: ['models'],
          properties: {
            conversationId: { type: 'string', description: 'Antigravity conversationId.' },
            rootConversationId: { type: 'string', description: 'Optional root conversationId.' },
            models: {
              type: 'array',
              description: 'List of enabled ready models with optional preferred reasoningEffort.',
              items: {
                type: 'object',
                properties: {
                  modelKey: { type: 'string', description: 'Canonical "<provider>/<model>" key.' },
                  provider: { type: 'string' },
                  model: { type: 'string' },
                  reasoningEffort: { type: 'string', enum: [...STANDARD_REASONING_EFFORTS] },
                },
              },
            },
            defaultModelKey: { type: 'string', description: 'Canonical "<provider>/<model>" preferred default for this Session.' },
            saveAsGlobalDefault: { type: 'boolean', description: 'Also save as global defaultModelPolicy for new sessions.' },
          },
        },
      },
      {
        name: 'dsh_decide_approval',
        description:
          'Reply to a pending DSH approval/request (allowed-once, rejected, or cancelled). Automatically surfaces the next queued approval if multiple teammates requested concurrently.',
        inputSchema: {
          type: 'object',
          required: ['taskId', 'requestId', 'outcome'],
          properties: {
            taskId: { type: 'string' },
            requestId: { type: 'string' },
            outcome: { type: 'string', enum: ['allowed-once', 'rejected', 'cancelled'] },
            note: { type: 'string' },
            waitAfter: { type: 'boolean' },
            maxWaitMs: { type: 'number' },
          },
        },
      },
      {
        name: 'dsh_answer_question',
        description:
          'Reply to a pending DSH user-question/ask with selected answers (or cancelled: true) and optionally wait for the next boundary.',
        inputSchema: {
          type: 'object',
          required: ['taskId', 'requestId'],
          properties: {
            taskId: { type: 'string' },
            requestId: { type: 'string' },
            answers: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'selected'],
                properties: {
                  id: { type: 'string' },
                  selected: { type: 'array', items: { type: 'string' } },
                  custom: { type: 'string' },
                },
              },
            },
            cancelled: { type: 'boolean' },
            waitAfter: { type: 'boolean' },
            maxWaitMs: { type: 'number' },
          },
        },
      },
      {
        name: 'dsh_cancel',
        description: 'Cancel an active DSH task and terminate its SDK worker.',
        inputSchema: {
          type: 'object',
          required: ['taskId'],
          properties: {
            taskId: { type: 'string' },
          },
        },
      },
      {
        name: 'dsh_board_post',
        description:
          'Post to the local shared board. Use report for informational updates. Use post or handoff with @name for action. Busy workers receive unread directives after their current turn.',
        inputSchema: {
          type: 'object',
          required: ['boardId', 'author', 'body'],
          properties: {
            boardId: { type: 'string' },
            author: { type: 'string', description: 'Sender handle (e.g. "boss", "supervisor-1").' },
            authorKind: { type: 'string', enum: ['boss', 'supervisor', 'system'] },
            body: { type: 'string', description: 'Concise conclusion/directive + #seq/paths (avoid large code dumps).' },
            channel: { type: 'string', description: 'Channel/department name (defaults to "main").' },
            kind: { type: 'string', enum: ['post', 'report', 'help', 'handoff', 'system'] },
            mentions: { type: 'array', items: { type: 'string' } },
            taskId: { type: 'string' },
            conversationId: { type: 'string' },
          },
        },
      },
      {
        name: 'dsh_board_read',
        description: 'Incrementally read messages from a Shared Message Board (0 tokens).',
        inputSchema: {
          type: 'object',
          required: ['boardId'],
          properties: {
            boardId: { type: 'string' },
            since: { type: 'number', description: 'Return only messages strictly after #seq.' },
            channel: { type: 'string' },
            forMember: { type: 'string' },
            limit: { type: 'number' },
          },
        },
      },
      {
        name: 'dsh_board_wait',
        description: 'Pure 0-token blocking wait for new matching messages on a Shared Message Board.',
        inputSchema: {
          type: 'object',
          required: ['boardId'],
          properties: {
            boardId: { type: 'string' },
            afterSeq: { type: 'number' },
            forMember: { type: 'string' },
            channel: { type: 'string' },
            kinds: { type: 'array', items: { type: 'string' } },
            timeoutMs: { type: 'number' },
          },
        },
      },
      {
        name: 'dsh_board_members',
        description: 'List registered members, channels, and delivered #seq cursors for a Shared Message Board.',
        inputSchema: {
          type: 'object',
          required: ['boardId'],
          properties: {
            boardId: { type: 'string' },
          },
        },
      },
      {
        name: 'dsh_plan_swarm',
        description:
          'Save or clear the static Swarm plan (plan.json) for the current root conversation. Stored in AGY_DSH_COLLAB_HOME/sessions/<rootConversationId>/plan.json so the DSH Collab board Overview can synthesize the plan with zero extra LLM tokens. Pass goal.title to create/overwrite the plan (title, goal, tasks map, up to 12 threads), or clear: true to remove it.',
        inputSchema: {
          type: 'object',
          properties: {
            conversationId: { type: 'string', description: 'Antigravity conversationId (defaults to MCP _meta.conversationId).' },
            rootConversationId: {
              type: 'string',
              description: 'Optional explicit root main Antigravity Conversation ID to scope the plan.',
            },
            title: { type: 'string', description: 'Optional plan title (defaults to goal.title).' },
            goal: {
              type: 'object',
              description: 'Plan goal (required unless clear: true).',
              required: ['title'],
              properties: {
                title: { type: 'string', description: 'Short goal headline.' },
                line: { type: 'string', description: 'Optional one-line goal detail.' },
              },
            },
            tasks: {
              type: 'object',
              description: 'Optional key -> task description map for the plan.',
              additionalProperties: { type: 'string' },
            },
            threads: {
              type: 'array',
              description: 'Optional list of worker threads (max 12).',
              maxItems: 12,
              items: {
                type: 'object',
                required: ['id', 'title'],
                properties: {
                  id: { type: 'string' },
                  title: { type: 'string' },
                  goal: { type: 'string' },
                  tasks: { type: 'array', items: { type: 'string' } },
                },
              },
            },
            boardId: { type: 'string', description: 'Optional shared board ID associated with the plan.' },
            supervisorName: { type: 'string', description: 'Optional supervisor handle associated with the plan.' },
            clear: { type: 'boolean', description: 'When true, delete the saved plan.json for this conversation.' },
          },
        },
        _meta: INLINE_META,
      },
      {
        name: 'dsh_open_board',
        description: 'Open the DSH Collab board showing all collaborative runs, timelines, diffs, shared boards, and cleanup controls.',
        inputSchema: {
          type: 'object',
          properties: {
            cwd: { type: 'string', description: 'Optional workspace filter.' },
          },
        },
        _meta: BOARD_META,
      },
      {
        name: 'dsh_app_list_runs',
        description: 'App-only: list collaboration runs and session lineage.',
        inputSchema: {
          type: 'object',
          properties: {
            cwd: { type: 'string' },
            limit: { type: 'number' },
            rootConversationId: { type: 'string' },
            boardId: { type: 'string' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_get_timeline',
        description: 'App-only: read task summary and incremental timeline events.',
        inputSchema: {
          type: 'object',
          required: ['taskId'],
          properties: {
            taskId: { type: 'string' },
            afterSeq: { type: 'number' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_get_event_detail',
        description: 'App-only: fetch full detail for a specific timeline event (thought/command output).',
        inputSchema: {
          type: 'object',
          required: ['taskId', 'eventId'],
          properties: {
            taskId: { type: 'string' },
            eventId: { type: 'string' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_get_diff',
        description: 'App-only: fetch unified red/green diff for an edited file in a task.',
        inputSchema: {
          type: 'object',
          required: ['taskId', 'filePath'],
          properties: {
            taskId: { type: 'string' },
            filePath: { type: 'string' },
            eventId: { type: 'string' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_delete_runs',
        description: 'App-only: manually delete run records and isolated DSH helper sessions.',
        inputSchema: {
          type: 'object',
          properties: {
            taskIds: { type: 'array', items: { type: 'string' } },
            mode: { type: 'string', enum: ['completed', 'all'] },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_list_boards',
        description: 'App-only: list shared message boards.',
        inputSchema: { type: 'object', properties: {} },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_get_board',
        description: 'App-only: read shared board messages and roster.',
        inputSchema: {
          type: 'object',
          required: ['boardId'],
          properties: {
            boardId: { type: 'string' },
            since: { type: 'number' },
            channel: { type: 'string' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_wait_change',
        description: 'App-only: long-poll wait for run or board changes using event-driven fs.watch.',
        inputSchema: {
          type: 'object',
          properties: {
            sinceRev: { type: 'number' },
            timeoutMs: { type: 'number' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_get_models',
        description: 'App-only: read live DeepSeek official model capabilities and current defaults.',
        inputSchema: {
          type: 'object',
          properties: {
            refresh: { type: 'boolean' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_set_defaults',
        description: 'App-only: save default DSH provider, model, and reasoningEffort.',
        inputSchema: {
          type: 'object',
          properties: {
            provider: { type: 'string' },
            model: { type: 'string' },
            reasoningEffort: { type: 'string', enum: [...STANDARD_REASONING_EFFORTS] },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_get_session_models',
        description:
          'App-only: read the Session model pool view (scope, lock state, policy, defaults, providers, and discovered models).',
        inputSchema: {
          type: 'object',
          properties: {
            conversationId: { type: 'string' },
            rootConversationId: { type: 'string' },
            refresh: { type: 'boolean' },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'dsh_app_set_session_models',
        description:
          'App-only: update the Session model pool (models + defaultModelKey), optionally saving it as the global default for new sessions.',
        inputSchema: {
          type: 'object',
          required: ['models'],
          properties: {
            conversationId: { type: 'string' },
            rootConversationId: { type: 'string' },
            models: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  modelKey: { type: 'string' },
                  provider: { type: 'string' },
                  model: { type: 'string' },
                  reasoningEffort: { type: 'string', enum: [...STANDARD_REASONING_EFFORTS] },
                },
              },
            },
            defaultModelKey: { type: 'string' },
            saveAsGlobalDefault: { type: 'boolean' },
          },
        },
        _meta: APP_ONLY_META,
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    const rawArgs = (req.params.arguments ?? {}) as Record<string, unknown>;

    try {
      switch (name) {
        case 'dsh_dispatch': {
          const parsed = DispatchSchema.parse(rawArgs);
          const metaConvId =
            typeof req.params._meta?.conversationId === 'string' && req.params._meta.conversationId.trim()
              ? req.params._meta.conversationId.trim()
              : undefined;
          const entry = await taskManager.dispatch({
            ...parsed,
            conversationId: parsed.conversationId ?? metaConvId,
          });
          changeBus.notify('runs');
          return {
            content: [{ type: 'text', text: formatStatusCard(entry) }],
            structuredContent: toStructuredTaskView(entry),
          };
        }
        case 'dsh_wait': {
          const parsed = WaitSchema.parse(rawArgs);
          if (parsed.taskIds && parsed.taskIds.length > 0) {
            const res = await taskManager.waitForAnyBoundary(parsed.taskIds, parsed.maxWaitMs);
            return {
              content: [{ type: 'text', text: formatWaitAnyCard(res) }],
              structuredContent: {
                ...toStructuredTaskView(res.triggered),
                others: res.others.map((o) => ({
                  taskId: o.taskId,
                  memberName: o.memberName,
                  status: o.status,
                  durationMs: o.durationMs,
                  ...(o.pendingApproval ? { pendingApproval: o.pendingApproval } : {}),
                  ...(o.pendingQuestion ? { pendingQuestion: o.pendingQuestion } : {}),
                  ...(o.pendingAssistance ? { pendingAssistance: o.pendingAssistance } : {}),
                })),
              },
            };
          }
          const entry = await taskManager.waitForBoundary(parsed.taskId!, parsed.maxWaitMs);
          return {
            content: [{ type: 'text', text: formatStatusCard(entry) }],
            structuredContent: toStructuredTaskView(entry),
          };
        }
        case 'dsh_send_message': {
          const parsed = SendMessageSchema.parse(rawArgs);
          const entry = await taskManager.sendMessage(parsed);
          changeBus.notify('runs');
          return {
            content: [{ type: 'text', text: formatStatusCard(entry) }],
            structuredContent: toStructuredTaskView(entry),
          };
        }
        case 'dsh_set_permission': {
          const parsed = SetPermissionSchema.parse(rawArgs);
          const entry = await taskManager.setPermission(parsed);
          changeBus.notify('runs');
          return {
            content: [{ type: 'text', text: formatStatusCard(entry) }],
            structuredContent: toStructuredTaskView(entry),
          };
        }
        case 'dsh_worktree': {
          const parsed = WorktreeSchema.parse(rawArgs);
          const res = await taskManager.manageWorktree(parsed);
          return {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
            structuredContent: res,
          };
        }
        case 'dsh_list_members': {
          const parsed = ListMembersSchema.parse(rawArgs);
          const members = taskManager.listMembers(parsed);
          return {
            content: [{ type: 'text', text: formatMembersCard(members) }],
            structuredContent: { members },
          };
        }
        case 'dsh_list_models': {
          const parsed = ListModelsSchema.parse(rawArgs);
          const metaConvId =
            typeof req.params._meta?.conversationId === 'string' && req.params._meta.conversationId.trim()
              ? req.params._meta.conversationId.trim()
              : undefined;
          const view = await taskManager.listModelsView({
            conversationId: parsed.conversationId ?? metaConvId,
            rootConversationId: parsed.rootConversationId,
            includeAll: parsed.includeAll,
            refresh: parsed.refresh,
          });
          return {
            content: [{ type: 'text', text: formatModelCatalogCard(view) }],
            structuredContent: view as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_set_session_models': {
          const parsed = SetSessionModelsSchema.parse(rawArgs);
          const metaConvId =
            typeof req.params._meta?.conversationId === 'string' && req.params._meta.conversationId.trim()
              ? req.params._meta.conversationId.trim()
              : undefined;
          const updated = await taskManager.setSessionModels({
            ...parsed,
            conversationId: parsed.conversationId ?? metaConvId,
          });
          changeBus.notify('runs');
          return {
            content: [
              {
                type: 'text',
                text: `Updated Session model pool (${updated.policy.models.length} enabled, default=${updated.defaults.modelKey}${updated.defaults.reasoningEffort ? ` (${updated.defaults.reasoningEffort})` : ''}).\n${formatModelCatalogCard(updated)}`,
              },
            ],
            structuredContent: updated as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_decide_approval': {
          const parsed = DecideApprovalSchema.parse(rawArgs);
          const entry = await taskManager.decideApproval(parsed);
          changeBus.notify('runs');
          return {
            content: [{ type: 'text', text: formatStatusCard(entry) }],
            structuredContent: toStructuredTaskView(entry),
          };
        }
        case 'dsh_answer_question': {
          const parsed = AnswerQuestionSchema.parse(rawArgs);
          const entry = await taskManager.answerQuestion(parsed);
          changeBus.notify('runs');
          return {
            content: [{ type: 'text', text: formatStatusCard(entry) }],
            structuredContent: toStructuredTaskView(entry),
          };
        }
        case 'dsh_cancel': {
          const parsed = CancelSchema.parse(rawArgs);
          const entry = await taskManager.cancel(parsed.taskId);
          changeBus.notify('runs');
          return {
            content: [{ type: 'text', text: formatStatusCard(entry) }],
            structuredContent: toStructuredTaskView(entry),
          };
        }
        case 'dsh_board_post': {
          const parsed = BoardPostSchema.parse(rawArgs);
          const msg = postBoardMessage(
            {
              boardId: parsed.boardId,
              author: parsed.author,
              authorKind: parsed.authorKind ?? 'supervisor',
              body: parsed.body,
              channel: parsed.channel,
              kind: parsed.kind,
              mentions: parsed.mentions,
              taskId: parsed.taskId,
            },
            options.collabHome,
          );
          if (parsed.authorKind !== 'system') {
            upsertBoardMember(
              parsed.boardId,
              {
                name: parsed.author.trim(),
                kind: parsed.authorKind === 'boss' ? 'boss' : 'supervisor',
                channel: parsed.channel?.trim() || 'main',
                conversationId: parsed.conversationId,
                status: 'active',
              },
              options.collabHome,
            );
          }
          await taskManager.notifyBoardUpdated(parsed.boardId);
          changeBus.notify('boards');
          return {
            content: [
              {
                type: 'text',
                text: `[Board ${parsed.boardId}] Posted #${msg.seq} in #${msg.channel} (${msg.mentions.join(' ') || 'no mentions'}).`,
              },
            ],
            structuredContent: { message: msg },
          };
        }
        case 'dsh_board_read': {
          const parsed = BoardReadSchema.parse(rawArgs);
          const messages = readBoardMessages(
            parsed.boardId,
            {
              since: parsed.since,
              channel: parsed.channel,
              forMember: parsed.forMember,
              limit: parsed.limit ?? 50,
            },
            options.collabHome,
          );
          const lines =
            messages.length === 0
              ? [`[Board ${parsed.boardId}] No new messages.`]
              : messages.map((m) => `#${m.seq} [#${m.channel}] @${m.author} (${m.kind}): ${m.body}`);
          return {
            content: [{ type: 'text', text: lines.join('\n') }],
            structuredContent: { boardId: parsed.boardId, messages },
          };
        }
        case 'dsh_board_wait': {
          const parsed = BoardWaitSchema.parse(rawArgs);
          const waitRes = await taskManager.boardWatcher.waitForBoardMessage(parsed);
          const lines = waitRes.timedOut
            ? [`[Board ${parsed.boardId}] Timed out waiting after #${parsed.afterSeq ?? 0}.`]
            : waitRes.messages.map((m) => `#${m.seq} [#${m.channel}] @${m.author} (${m.kind}): ${m.body}`);
          return {
            content: [{ type: 'text', text: lines.join('\n') }],
            structuredContent: { boardId: parsed.boardId, ...waitRes },
          };
        }
        case 'dsh_board_members': {
          const parsed = BoardMembersSchema.parse(rawArgs);
          const roster = readBoardRoster(parsed.boardId, options.collabHome);
          const members = Object.values(roster.members);
          const lines =
            members.length === 0
              ? [`[Board ${parsed.boardId}] No registered members.`]
              : members.map((m) => `- @${m.name} [${m.kind}/${m.status}] #${m.channel} cursor=#${m.deliveredSeq}`);
          return {
            content: [{ type: 'text', text: lines.join('\n') }],
            structuredContent: { boardId: parsed.boardId, members },
          };
        }
        case 'dsh_plan_swarm': {
          const parsed = PlanSwarmSchema.parse(rawArgs);
          const metaConvId =
            typeof req.params._meta?.conversationId === 'string' && req.params._meta.conversationId.trim()
              ? req.params._meta.conversationId.trim()
              : undefined;
          const resolved = conversationResolver.resolveRootConversation(
            parsed.conversationId || metaConvId,
            { rootConversationId: parsed.rootConversationId },
          );
          const rootConvId =
            resolved.rootConversationId ||
            parsed.rootConversationId ||
            parsed.conversationId ||
            metaConvId;
          if (!rootConvId) {
            throw new Error('conversationId or rootConversationId is required to plan a swarm.');
          }
          const planPath = getCollabPaths(options.collabHome).sessionPlanPath(rootConvId);
          const openBoard = '[Open DSH Collab](sidecar://agy-dsh-collab/dsh_board/)';
          if (parsed.clear === true) {
            const cleared = clearSessionPlan(rootConvId, options.collabHome);
            changeBus.notify('runs');
            const rev = changeBus.getRev();
            const conversationWidth = readAntigravityConversationWidth();
            return {
              content: [
                {
                  type: 'text',
                  text: cleared
                    ? `Cleared Swarm plan for ${rootConvId}.\n${openBoard}`
                    : `No Swarm plan found for ${rootConvId}.\n${openBoard}`,
                },
              ],
              structuredContent: {
                view: 'swarm',
                rev,
                conversationWidth,
                rootConversationId: rootConvId,
                cleared,
                plan: null,
                planPath,
                openBoard,
              },
            };
          }
          const goal = parsed.goal;
          if (!goal?.title?.trim()) {
            throw new Error('goal.title is required to save a Swarm plan (or pass clear: true to clear it).');
          }
          const plan = await saveSessionPlan(
            rootConvId,
            {
              title: parsed.title,
              goal,
              tasks: parsed.tasks,
              threads: parsed.threads,
              boardId: parsed.boardId,
              supervisorName: parsed.supervisorName,
            },
            options.collabHome,
          );
          changeBus.notify('runs');
          const rev = changeBus.getRev();
          const conversationWidth = readAntigravityConversationWidth();
          const resolvedRuns = conversationResolver.resolveRuns(taskManager.listRuns({ limit: 120 }), {
            scopeConversationId: rootConvId,
          });
          return {
            content: [
              {
                type: 'text',
                text: `Swarm plan saved for ${rootConvId}: "${plan.title}" (${plan.threads.length} thread(s), ${Object.keys(plan.tasks).length} task(s)).\n${openBoard}`,
              },
            ],
            structuredContent: {
              view: 'swarm',
              rev,
              conversationWidth,
              rootConversationId: rootConvId,
              plan,
              planPath,
              openBoard,
              runs: resolvedRuns.scopedRuns,
            },
          };
        }
        case 'dsh_open_board': {
          const parsed = OpenBoardSchema.parse(rawArgs);
          const resolved = conversationResolver.resolveRuns(taskManager.listRuns({ cwd: parsed.cwd, limit: 100 }));
          const boards = resolveBoardsWithOptionalCwd(parsed.cwd, resolved.runs, resolved);
          const rev = changeBus.getRev();
          const conversationWidth = readAntigravityConversationWidth();
          const runs = resolved.runs;
          const summaryRuns = runs.map((r) => ({
            taskId: r.taskId,
            title: r.title,
            status: r.status,
            provider: r.provider,
            model: r.model,
            reasoningEffort: r.reasoningEffort,
            permissionMode: r.permissionMode,
            workspaceMode: r.workspaceMode,
            worktree: r.worktree,
            boardId: r.boardId,
            cwd: r.cwd,
            agyConversationId: r.agyConversationId,
            agyConversationTitle: r.agyConversationTitle,
            agyProjectId: r.agyProjectId,
            agyProjectName: r.agyProjectName,
            subagentConversationId: r.subagentConversationId,
            subagentLabel: r.subagentLabel,
            lineageRole: r.lineageRole,
            lineageLabel: r.lineageLabel,
            durationMs: r.durationMs,
            changedFilesCount: r.changedFiles.length,
            totalTokens: r.usage.totalTokens,
            createdAt: r.createdAt,
          }));
          return {
            content: [
              {
                type: 'text',
                text: `DSH Collab board opened (${runs.length} run(s) across ${resolved.projects.length} project(s), ${resolved.sessions.length} session(s), ${boards.length} shared board(s)${parsed.cwd ? ` in ${parsed.cwd}` : ''}).`,
              },
            ],
            structuredContent: {
              view: 'board',
              rev,
              conversationWidth,
              cwdFilter: parsed.cwd ?? null,
              runs: summaryRuns,
              projects: resolved.projects,
              sessions: resolved.sessions,
              boards,
            },
          };
        }
        case 'dsh_app_list_runs': {
          const parsed = AppListRunsSchema.parse(rawArgs);
          const rawRuns = taskManager.listRuns(parsed);
          const resolved = conversationResolver.resolveRuns(
            rawRuns,
            parsed.rootConversationId ? { scopeConversationId: parsed.rootConversationId } : {},
          );
          const boards = resolveBoardsWithOptionalCwd(parsed.cwd, resolved.runs, resolved);
          const rev = changeBus.getRev();
          const conversationWidth = readAntigravityConversationWidth();
          const extra: Record<string, unknown> = {};
          if (parsed.rootConversationId) {
            const seen = new Set<string>();
            const scopedRuns: typeof resolved.runs = [];
            for (const r of resolved.scopedRuns) {
              if (!seen.has(r.taskId)) {
                seen.add(r.taskId);
                scopedRuns.push(r);
              }
            }
            if (parsed.boardId) {
              for (const r of resolved.runs) {
                if (r.boardId === parsed.boardId && !seen.has(r.taskId)) {
                  seen.add(r.taskId);
                  scopedRuns.push(r);
                }
              }
            }
            extra.scopedRuns = scopedRuns;
            extra.plan = loadSessionPlan(parsed.rootConversationId, options.collabHome);
          }
          const payload = {
            rev,
            conversationWidth,
            runs: resolved.runs,
            projects: resolved.projects,
            sessions: resolved.sessions,
            boards,
            ...extra,
          };
          return {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          };
        }
        case 'dsh_app_get_timeline': {
          const parsed = AppGetTimelineSchema.parse(rawArgs);
          const timeline = taskManager.getTimeline(parsed.taskId, parsed.afterSeq);
          const resolvedRun = conversationResolver.resolveRuns([timeline.run]).runs[0] ?? timeline.run;
          const data = {
            run: resolvedRun,
            events: timeline.events,
            rev: changeBus.getRev(),
            conversationWidth: readAntigravityConversationWidth(),
          };
          return {
            content: [{ type: 'text', text: JSON.stringify(data) }],
            structuredContent: data as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_app_get_event_detail': {
          const parsed = AppGetEventDetailSchema.parse(rawArgs);
          const event = taskManager.getEventDetail(parsed.taskId, parsed.eventId);
          return {
            content: [{ type: 'text', text: JSON.stringify({ event }) }],
            structuredContent: { event } as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_app_get_diff': {
          const parsed = AppGetDiffSchema.parse(rawArgs);
          const diff = await taskManager.getDiff(parsed.taskId, parsed.filePath, parsed.eventId);
          return {
            content: [{ type: 'text', text: JSON.stringify(diff) }],
            structuredContent: diff as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_app_delete_runs': {
          const parsed = AppDeleteRunsSchema.parse(rawArgs);
          const result = await taskManager.deleteRuns(parsed);
          changeBus.notify('runs');
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_app_list_boards': {
          const resolved = conversationResolver.resolveRuns(taskManager.listRuns({ limit: 200 }));
          const boards = conversationResolver.resolveBoards(
            listBoards(options.collabHome),
            resolved.runs,
            resolved.sessions,
            options.collabHome,
          );
          const rev = changeBus.getRev();
          return {
            content: [{ type: 'text', text: JSON.stringify({ rev, boards }) }],
            structuredContent: { rev, boards },
          };
        }
        case 'dsh_app_get_board': {
          const parsed = AppGetBoardSchema.parse(rawArgs);
          const roster = readBoardRoster(parsed.boardId, options.collabHome);
          const messages = readBoardMessages(
            parsed.boardId,
            { since: parsed.since, channel: parsed.channel, limit: 100 },
            options.collabHome,
          );
          const rev = changeBus.getRev();
          return {
            content: [{ type: 'text', text: JSON.stringify({ rev, boardId: parsed.boardId, roster, messages }) }],
            structuredContent: { rev, boardId: parsed.boardId, members: Object.values(roster.members), messages },
          };
        }
        case 'dsh_app_wait_change': {
          const parsed = AppWaitChangeSchema.parse(rawArgs);
          const res = await changeBus.waitForChange(parsed.sinceRev ?? 0, parsed.timeoutMs ?? 25_000);
          return {
            content: [{ type: 'text', text: JSON.stringify(res) }],
            structuredContent: res as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_app_get_models': {
          const parsed = AppGetModelsSchema.parse(rawArgs);
          const catalog = await taskManager.getModelCatalog(parsed.refresh);
          return {
            content: [{ type: 'text', text: JSON.stringify(catalog) }],
            structuredContent: catalog as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_app_set_defaults': {
          const parsed = AppSetDefaultsSchema.parse(rawArgs);
          const catalog = await taskManager.setModelDefaults(parsed);
          return {
            content: [{ type: 'text', text: JSON.stringify(catalog) }],
            structuredContent: catalog as unknown as Record<string, unknown>,
          };
        }
        case 'dsh_app_get_session_models': {
          const parsed = AppGetSessionModelsSchema.parse(rawArgs);
          const view = await taskManager.listModelsView({
            conversationId: parsed.conversationId,
            rootConversationId: parsed.rootConversationId,
            includeAll: true,
            refresh: parsed.refresh,
          });
          const payload = formatAppSessionModelsPayload(view, parsed.conversationId);
          return {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          };
        }
        case 'dsh_app_set_session_models': {
          const parsed = AppSetSessionModelsSchema.parse(rawArgs);
          const view = await taskManager.setSessionModels({
            conversationId: parsed.conversationId,
            rootConversationId: parsed.rootConversationId,
            models: parsed.models,
            defaultModelKey: parsed.defaultModelKey,
            saveAsGlobalDefault: parsed.saveAsGlobalDefault,
          });
          changeBus.notify('runs');
          const payload = {
            ...formatAppSessionModelsPayload(view, parsed.conversationId),
            rev: changeBus.getRev(),
          };
          return {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          };
        }
        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: 'text', text: `Error in ${name}: ${msg}` }],
      };
    }
  });

  return { server, taskManager };
}
