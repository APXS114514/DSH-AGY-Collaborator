import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AGY_DSH_COLLAB_HOME_ENV = 'AGY_DSH_COLLAB_HOME';

export interface CollabPaths {
  root: string;
  configPath: string;
  dshHomeDir: string;
  dshSessionsDir: string;
  patchesDir: string;
  sessionsDir: string;
  sessionDir: (rootConversationId: string) => string;
  sessionModelPolicyPath: (rootConversationId: string) => string;
  sessionPlanPath: (rootConversationId: string) => string;
  runsDir: string;
  runsIndexPath: string;
  runMetaPath: (taskId: string) => string;
  runEventsPath: (taskId: string) => string;
  boardsDir: string;
  boardDir: (boardId: string) => string;
  boardMessagesPath: (boardId: string) => string;
  boardMembersPath: (boardId: string) => string;
  worktreesDir: string;
  backupsDir: string;
}

/**
 * Expand `~`, `~/`, or `~\` prefix against os.homedir().
 */
export function expandHomePrefix(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

/**
 * Resolve the isolated AGY x DSH collaboration data root.
 * Precedence: explicit override > AGY_DSH_COLLAB_HOME env > platform default.
 */
export function resolveCollabHome(override?: string, env: NodeJS.ProcessEnv = process.env): string {
  const candidate = override?.trim() || env[AGY_DSH_COLLAB_HOME_ENV]?.trim();
  if (candidate && candidate.length > 0) {
    return path.resolve(expandHomePrefix(candidate));
  }
  return defaultCollabHome(process.platform);
}

/**
 * Platform default for the collaboration root: `~/.dsh-agy-collab` on Windows, macOS, and Linux.
 */
export function defaultCollabHome(_platform?: NodeJS.Platform): string {
  return path.resolve(path.join(os.homedir(), '.dsh-agy-collab'));
}

/**
 * Compute standard subdirectories and files under the collaboration root.
 */
export function getCollabPaths(homeOverride?: string, env: NodeJS.ProcessEnv = process.env): CollabPaths {
  const root = resolveCollabHome(homeOverride, env);
  const runsDir = path.join(root, 'runs');
  const boardsDir = path.join(root, 'boards');
  const sessionsDir = path.join(root, 'sessions');
  return {
    root,
    configPath: path.join(root, 'config.json'),
    dshHomeDir: path.join(root, 'dsh-home'),
    dshSessionsDir: path.join(root, 'dsh-home', 'sessions'),
    patchesDir: path.join(root, 'patches'),
    sessionsDir,
    sessionDir: (rootConversationId: string) => path.join(sessionsDir, sanitizeId(rootConversationId)),
    sessionModelPolicyPath: (rootConversationId: string) =>
      path.join(sessionsDir, sanitizeId(rootConversationId), 'model-policy.json'),
    sessionPlanPath: (rootConversationId: string) =>
      path.join(sessionsDir, sanitizeId(rootConversationId), 'plan.json'),
    runsDir,
    runsIndexPath: path.join(runsDir, 'index.json'),
    runMetaPath: (taskId: string) => path.join(runsDir, `${sanitizeId(taskId)}.meta.json`),
    runEventsPath: (taskId: string) => path.join(runsDir, `${sanitizeId(taskId)}.jsonl`),
    boardsDir,
    boardDir: (boardId: string) => path.join(boardsDir, sanitizeId(boardId)),
    boardMessagesPath: (boardId: string) => path.join(boardsDir, sanitizeId(boardId), 'messages.jsonl'),
    boardMembersPath: (boardId: string) => path.join(boardsDir, sanitizeId(boardId), 'members.json'),
    worktreesDir: path.join(root, 'worktrees'),
    backupsDir: path.join(root, 'backups'),
  };
}

/**
 * Ensure the base collaboration directories exist on disk.
 */
export function ensureCollabDirs(homeOverride?: string, env: NodeJS.ProcessEnv = process.env): CollabPaths {
  const paths = getCollabPaths(homeOverride, env);
  fs.mkdirSync(paths.root, { recursive: true });
  fs.mkdirSync(paths.dshHomeDir, { recursive: true });
  fs.mkdirSync(paths.runsDir, { recursive: true });
  return paths;
}

/**
 * Sanitize a taskId before using it as a filename stem.
 */
export function sanitizeId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`Invalid taskId: ${JSON.stringify(id)}`);
  }
  return cleaned;
}

/**
 * Match DSH's `encodeSegment` rule for session IDs.
 */
export function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/**
 * Verify `targetPath` is strictly inside `parentDir` (never equal to `parentDir` and never escaping).
 */
export function isStrictlyInsideDir(parentDir: string, targetPath: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedParent, resolvedTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Find all session directories inside the isolated `dsh-home/sessions/` tree matching any of `sessionIds`.
 * Never resolves outside `dshSessionsDir`.
 */
export function findDshSessionDirs(dshSessionsDir: string, sessionIds: string[]): string[] {
  if (!fs.existsSync(dshSessionsDir) || sessionIds.length === 0) return [];
  const wantedNames = new Set<string>();
  for (const id of sessionIds) {
    if (!id) continue;
    wantedNames.add(id);
    wantedNames.add(encodeSegment(id));
  }

  const matched: string[] = [];
  const workspaces = fs.readdirSync(dshSessionsDir, { withFileTypes: true });
  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue;
    const wsDir = path.join(dshSessionsDir, ws.name);
    if (!isStrictlyInsideDir(dshSessionsDir, wsDir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(wsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!wantedNames.has(entry.name)) continue;
      const full = path.join(wsDir, entry.name);
      if (isStrictlyInsideDir(dshSessionsDir, full)) {
        matched.push(full);
      }
    }
  }
  return matched;
}
