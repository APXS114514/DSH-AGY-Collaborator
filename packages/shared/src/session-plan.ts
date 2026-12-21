import fs from 'node:fs';
import { getCollabPaths } from './paths.js';
import type { SessionSwarmPlan, SwarmPlanGoal, SwarmPlanThread } from './schema.js';
import { writeFileAtomic } from './store.js';

const MAX_PLAN_THREADS = 12;

export interface SaveSessionPlanInput {
  title?: string;
  goal: SwarmPlanGoal;
  tasks?: Record<string, string>;
  threads?: SwarmPlanThread[];
  boardId?: string;
  supervisorName?: string;
}

function statSig(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return 'missing';
  }
}

function sanitizeTasks(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const k = key.trim();
    const v = typeof value === 'string' ? value.trim() : '';
    if (!k || !v) continue;
    out[k] = v;
  }
  return out;
}

function sanitizeThreads(raw: unknown): SwarmPlanThread[] {
  if (!Array.isArray(raw)) return [];
  const out: SwarmPlanThread[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    if (!id || !title) continue;
    const goal = typeof obj.goal === 'string' ? obj.goal.trim() : '';
    const tasks = Array.isArray(obj.tasks)
      ? obj.tasks
          .filter((t): t is string => typeof t === 'string')
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
      : [];
    out.push({
      id,
      title,
      ...(goal ? { goal } : {}),
      tasks,
    });
    if (out.length >= MAX_PLAN_THREADS) break;
  }
  return out;
}

/**
 * Return a lightweight cache-busting signature for `<collabHome>/sessions/<rootId>/plan.json`.
 */
export function getSessionPlanSignature(rootConversationId?: string, collabHome?: string): string {
  const trimmed = rootConversationId?.trim() ?? '';
  if (!trimmed) return 'missing';
  try {
    const paths = getCollabPaths(collabHome);
    return `${trimmed}|${statSig(paths.sessionPlanPath(trimmed))}`;
  } catch {
    return 'missing';
  }
}

/**
 * Load and structurally validate the static Swarm plan for a root conversation.
 * Returns `null` when missing, invalid ID, corrupt JSON, or malformed structure.
 */
export function loadSessionPlan(rootConversationId?: string, collabHome?: string): SessionSwarmPlan | null {
  const trimmed = rootConversationId?.trim() ?? '';
  if (!trimmed) return null;
  try {
    const paths = getCollabPaths(collabHome);
    const filePath = paths.sessionPlanPath(trimmed);
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<SessionSwarmPlan>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.version !== 1) return null;
    if (typeof parsed.title !== 'string' || !parsed.title.trim()) return null;
    if (!parsed.goal || typeof parsed.goal !== 'object') return null;
    const goalTitle = typeof parsed.goal.title === 'string' ? parsed.goal.title.trim() : '';
    if (!goalTitle) return null;
    if (parsed.tasks !== undefined && (typeof parsed.tasks !== 'object' || parsed.tasks === null || Array.isArray(parsed.tasks))) {
      return null;
    }
    if (parsed.threads !== undefined && !Array.isArray(parsed.threads)) return null;

    const goalLine = typeof parsed.goal.line === 'string' ? parsed.goal.line.trim() : '';
    const rootId =
      typeof parsed.rootConversationId === 'string' && parsed.rootConversationId.trim()
        ? parsed.rootConversationId.trim()
        : trimmed;
    const boardId = typeof parsed.boardId === 'string' ? parsed.boardId.trim() : '';
    const supervisorName = typeof parsed.supervisorName === 'string' ? parsed.supervisorName.trim() : '';

    return {
      version: 1,
      rootConversationId: rootId,
      title: parsed.title.trim(),
      goal: {
        title: goalTitle,
        ...(goalLine ? { line: goalLine } : {}),
      },
      tasks: sanitizeTasks(parsed.tasks),
      threads: sanitizeThreads(parsed.threads),
      ...(boardId ? { boardId } : {}),
      ...(supervisorName ? { supervisorName } : {}),
      updatedAt:
        typeof parsed.updatedAt === 'string' && parsed.updatedAt
          ? parsed.updatedAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Persist the static Swarm plan atomically under `<collabHome>/sessions/<rootId>/plan.json`.
 */
export async function saveSessionPlan(
  rootConversationId: string,
  input: SaveSessionPlanInput,
  collabHome?: string,
): Promise<SessionSwarmPlan> {
  const trimmed = rootConversationId.trim();
  if (!trimmed) {
    throw new Error('rootConversationId is required to save a Swarm plan.');
  }
  const goalTitle = typeof input.goal?.title === 'string' ? input.goal.title.trim() : '';
  if (!goalTitle) {
    throw new Error('goal.title is required to save a Swarm plan.');
  }

  const rawTitle = typeof input.title === 'string' ? input.title.trim() : '';
  const title = rawTitle || goalTitle;
  const goalLine = typeof input.goal.line === 'string' ? input.goal.line.trim() : '';
  const boardId = typeof input.boardId === 'string' ? input.boardId.trim() : '';
  const supervisorName = typeof input.supervisorName === 'string' ? input.supervisorName.trim() : '';

  const plan: SessionSwarmPlan = {
    version: 1,
    rootConversationId: trimmed,
    title,
    goal: {
      title: goalTitle,
      ...(goalLine ? { line: goalLine } : {}),
    },
    tasks: sanitizeTasks(input.tasks),
    threads: sanitizeThreads(input.threads),
    ...(boardId ? { boardId } : {}),
    ...(supervisorName ? { supervisorName } : {}),
    updatedAt: new Date().toISOString(),
  };

  const paths = getCollabPaths(collabHome);
  const filePath = paths.sessionPlanPath(trimmed);
  await writeFileAtomic(filePath, JSON.stringify(plan, null, 2) + '\n');
  return plan;
}

/**
 * Remove the static Swarm plan for a root conversation. Returns `true` if a file was deleted.
 */
export function clearSessionPlan(rootConversationId: string, collabHome?: string): boolean {
  const trimmed = rootConversationId?.trim() ?? '';
  if (!trimmed) return false;
  try {
    const paths = getCollabPaths(collabHome);
    const filePath = paths.sessionPlanPath(trimmed);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}
