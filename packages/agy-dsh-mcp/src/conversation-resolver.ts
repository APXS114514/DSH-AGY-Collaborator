import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getCollabPaths,
  getEffectiveWorkspace,
  loadSessionPlan,
  type BoardSummary,
  type RunIndexEntry,
} from '@agy-dsh-collab/shared';

export interface SubagentGroupSummary {
  conversationId: string;
  label: string;
  role: 'subagent' | 'swarm-worker';
  activeCount: number;
  runCount: number;
  memberCount: number;
  runIds: string[];
}

export interface SessionGroupSummary {
  conversationId: string;
  title: string;
  projectId?: string;
  projectName?: string;
  updatedAt: string;
  activeCount: number;
  runCount: number;
  memberCount: number;
  runIds: string[];
  subagents?: SubagentGroupSummary[];
}

export interface ProjectGroupSummary {
  projectId: string;
  projectName: string;
  activeCount: number;
  runCount: number;
  memberCount: number;
  sessionIds: string[];
}

export interface LineageNodeInfo {
  conversationId: string;
  role: 'direct' | 'subagent' | 'swarm-worker';
  label: string;
  parentConversationId?: string;
}

export interface ConversationResolverResult {
  runs: RunIndexEntry[];
  scopedRuns: RunIndexEntry[];
  projects: ProjectGroupSummary[];
  sessions: SessionGroupSummary[];
  lineageIds: string[];
  signature: string;
}

interface ChildEdge {
  childId: string;
  parentId: string;
  role: 'subagent' | 'swarm-worker';
  workerName?: string;
}

interface TranscriptScanEntry {
  key: string;
  conversationId: string;
  updatedAtMs: number;
  taskIds: Set<string>;
  sessionIds: Set<string>;
  spawnedSubagentIds: Set<string>;
  fallbackTitle: string;
  recentRawTail: string;
}

interface SwarmRosterScanEntry {
  key: string;
  parentId: string;
  children: ChildEdge[];
}

interface TitleCacheEntry {
  title: string;
  fetchedAtMs: number;
}

interface DbConvMeta {
  conversationId: string;
  title: string;
  projectId: string;
  parentConversationId: string;
  agentName: string;
}

interface SqliteCacheEntry {
  key: string;
  byConv: Map<string, DbConvMeta>;
  parentLinks: Array<{ childId: string; parentId: string }>;
  projectNames: Map<string, string>;
}

interface ProjectFolderMatch {
  id: string;
  name: string;
  normPath: string;
}

interface ProjectsDirCacheEntry {
  key: string;
  namesById: Map<string, string>;
  folders: ProjectFolderMatch[];
}

interface AnnotationCacheEntry {
  key: string;
  title: string;
}

const UUID_DIR_RE = /^[0-9a-f-]{8,}$/i;
const TASK_ID_RE = /\btask_[a-zA-Z0-9_-]{3,}\b/g;
const SESSION_ID_RE = /\bagy_[a-zA-Z0-9_-]{3,}\b/g;
const SUBAGENT_CREATE_RE = /Created the following subagent:[\s\S]{0,200}?\\?"conversationId\\?"\s*:\s*\\?"([0-9a-f-]{8,})\\?"/gi;
const ACTIVE_STATUSES = new Set(['RUNNING', 'WAITING_APPROVAL', 'WAITING_QUESTION', 'NEEDS_ASSISTANCE']);
const RECENT_TAIL_WINDOW_MS = 10 * 60 * 1000;
const TITLE_CACHE_TTL_MS = 60 * 1000;
const UNASSIGNED_PROJECT_ID = 'unassigned';
const UNASSIGNED_PROJECT_NAME = 'Other / Unassigned';

const require = createRequire(import.meta.url);
type SqliteModule = { DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => { prepare: (sql: string) => { all: () => Array<Record<string, unknown>> }; close: () => void } };
let cachedSqliteMod: SqliteModule | null | undefined;

function getSqliteModule(): SqliteModule | null {
  if (cachedSqliteMod !== undefined) return cachedSqliteMod;
  try {
    cachedSqliteMod = require('node:sqlite') as SqliteModule;
  } catch {
    cachedSqliteMod = null;
  }
  return cachedSqliteMod;
}

function statKey(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return 'missing';
  }
}

function normalizeFolderUri(folderUri: string): string {
  const raw = folderUri.trim();
  if (!raw) return '';
  let fsPath = '';
  try {
    fsPath = fileURLToPath(raw);
  } catch {
    try {
      fsPath = decodeURIComponent(raw.replace(/^file:\/\/\//i, ''));
    } catch {
      fsPath = raw;
    }
  }
  fsPath = fsPath.replace(/^\/+([a-zA-Z]:[\\/])/, '$1');
  return fsPath.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function normalizeFsPath(p: string): string {
  const trimmed = p.trim();
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return path.win32.normalize(trimmed).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  }
  return path.resolve(trimmed).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function unescapePbtxtString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * Locate Antigravity appData directories containing `brain/`.
 * Mirrors `swarm_board`'s resolution order so sidecar instances stay scoped to the host profile.
 */
export function findAppDataDirs(overrideDirs?: string[]): string[] {
  if (overrideDirs && overrideDirs.length > 0) {
    return overrideDirs.filter((d) => fs.existsSync(path.join(d, 'brain')));
  }

  const appDataEnv = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (appDataEnv && fs.existsSync(path.join(appDataEnv, 'brain'))) {
    return [path.resolve(appDataEnv)];
  }

  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim();
  if (execDataDir) {
    for (let d = path.resolve(execDataDir); d !== path.dirname(d); d = path.dirname(d)) {
      const base = path.basename(d);
      if (base !== 'sidecar_data' && base !== 'plugin_data') continue;
      const appData = path.dirname(d);
      return fs.existsSync(path.join(appData, 'brain')) ? [appData] : [];
    }
    return [];
  }

  const geminiRoot = path.join(os.homedir(), '.gemini');
  try {
    return fs
      .readdirSync(geminiRoot, { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => path.join(geminiRoot, ent.name))
      .filter((dir) => fs.existsSync(path.join(dir, 'brain')));
  } catch {
    return [];
  }
}

function deriveTitleFromUserInputContent(rawContent: string): string {
  const withoutReqOpen = rawContent.replace(/<USER_REQUEST>\s*/gi, '');
  const withoutReqClose = withoutReqOpen.replace(/<\/USER_REQUEST>[\s\S]*/gi, '');
  const withoutMeta = withoutReqClose.replace(/<ADDITIONAL_METADATA>[\s\S]*/gi, '');
  const firstLine =
    withoutMeta
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('[')) ?? '';
  if (!firstLine) return '';
  return firstLine.length <= 72 ? firstLine : `${firstLine.slice(0, 71)}…`;
}

function scanTranscriptFile(conversationId: string, filePath: string, key: string, updatedAtMs: number): TranscriptScanEntry {
  const text = fs.readFileSync(filePath, 'utf8');
  const taskIds = new Set<string>();
  const sessionIds = new Set<string>();
  const spawnedSubagentIds = new Set<string>();

  for (const m of text.matchAll(TASK_ID_RE)) {
    if (m[0]) taskIds.add(m[0]);
  }
  for (const m of text.matchAll(SESSION_ID_RE)) {
    if (m[0]) sessionIds.add(m[0]);
  }
  for (const m of text.matchAll(SUBAGENT_CREATE_RE)) {
    const childId = m[1];
    if (childId && childId !== conversationId) {
      spawnedSubagentIds.add(childId);
    }
  }

  let fallbackTitle = '';
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const trimmed = lines[i]?.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as { type?: string; source?: string; content?: unknown };
      if (parsed.type === 'USER_INPUT' || parsed.source === 'USER_EXPLICIT') {
        if (typeof parsed.content === 'string') {
          fallbackTitle = deriveTitleFromUserInputContent(parsed.content);
          if (fallbackTitle) break;
        }
      }
    } catch {
      // ignore non-JSON lines
    }
  }

  const recent = Date.now() - updatedAtMs <= RECENT_TAIL_WINDOW_MS;
  const recentRawTail = recent ? text.slice(-65536) : '';

  return {
    key,
    conversationId,
    updatedAtMs,
    taskIds,
    sessionIds,
    spawnedSubagentIds,
    fallbackTitle,
    recentRawTail,
  };
}

function scanSwarmMembersFile(parentId: string, filePath: string, key: string): SwarmRosterScanEntry {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    members?: Record<string, { conversation_id?: string; role?: string }>;
  };
  const children: ChildEdge[] = [];
  if (raw?.members && typeof raw.members === 'object') {
    for (const [name, info] of Object.entries(raw.members)) {
      const childId = typeof info?.conversation_id === 'string' ? info.conversation_id.trim() : '';
      if (childId && childId !== parentId) {
        children.push({
          childId,
          parentId,
          role: 'swarm-worker',
          workerName: name,
        });
      }
    }
  }
  return { key, parentId, children };
}

function countMembersForRun(run: RunIndexEntry): number {
  if (run.members && run.members.length > 0) return run.members.length;
  return 1;
}

/**
 * Resolves Antigravity conversation IDs, projects, human-readable titles, and parent-child lineage trees
 * by reading `<appData>/conversation_summaries.db`, `<appData>/annotations/*.pbtxt`,
 * `<geminiConfig>/projects/*.json`, and `<appData>/brain/<convId>/.system_generated/*`
 * strictly read-only with mtime+size caching.
 */
export class ConversationResolver {
  private readonly transcriptCache = new Map<string, TranscriptScanEntry>();
  private readonly swarmCache = new Map<string, SwarmRosterScanEntry>();
  private readonly apiTitleCache = new Map<string, TitleCacheEntry>();
  private readonly sqliteCache = new Map<string, SqliteCacheEntry>();
  private readonly projectsCache = new Map<string, ProjectsDirCacheEntry>();
  private readonly annotationCache = new Map<string, AnnotationCacheEntry>();
  private readonly inFlightTitles = new Set<string>();
  private readonly appDataDirsOverride?: string[];
  private readonly configProjectsDirsOverride?: string[];

  constructor(options: { appDataDirs?: string[]; configProjectsDirs?: string[] } = {}) {
    this.appDataDirsOverride = options.appDataDirs;
    this.configProjectsDirsOverride = options.configProjectsDirs;
  }

  private getProjectDirsFor(appDataDirs: string[]): string[] {
    if (this.configProjectsDirsOverride && this.configProjectsDirsOverride.length > 0) {
      return this.configProjectsDirsOverride.filter((d) => fs.existsSync(d));
    }
    const candidates = new Set<string>();
    for (const appData of appDataDirs) {
      candidates.add(path.resolve(appData, '..', 'config', 'projects'));
      candidates.add(path.resolve(appData, 'config', 'projects'));
    }
    if (!this.appDataDirsOverride) {
      candidates.add(path.join(os.homedir(), '.gemini', 'config', 'projects'));
    }
    return [...candidates].filter((d) => fs.existsSync(d));
  }

  private readProjectsCatalog(appDataDirs: string[]): {
    namesById: Map<string, string>;
    folders: ProjectFolderMatch[];
    sig: string;
  } {
    const namesById = new Map<string, string>();
    const folders: ProjectFolderMatch[] = [];
    const sigParts: string[] = [];

    for (const dir of this.getProjectDirsFor(appDataDirs)) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      const fileKeys: string[] = [];
      for (const ent of entries) {
        if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
        const fp = path.join(dir, ent.name);
        fileKeys.push(`${ent.name}=${statKey(fp)}`);
      }
      fileKeys.sort();
      const dirKey = fileKeys.join(';');
      sigParts.push(`p:${dir}:${dirKey}`);

      let cached = this.projectsCache.get(dir);
      if (!cached || cached.key !== dirKey) {
        const nextNames = new Map<string, string>();
        const nextFolders: ProjectFolderMatch[] = [];
        for (const ent of entries) {
          if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
          try {
            const raw = JSON.parse(fs.readFileSync(path.join(dir, ent.name), 'utf8')) as {
              id?: string;
              name?: string;
              sidecar?: unknown;
              projectResources?: { resources?: Array<{ folderUri?: string }> };
            };
            if (!raw?.id || !raw?.name || raw.sidecar) continue;
            nextNames.set(raw.id, raw.name);
            for (const res of raw.projectResources?.resources ?? []) {
              const normPath = res?.folderUri ? normalizeFolderUri(res.folderUri) : '';
              if (normPath) {
                nextFolders.push({ id: raw.id, name: raw.name, normPath });
              }
            }
          } catch {
            // ignore corrupt project JSON
          }
        }
        nextFolders.sort((a, b) => b.normPath.length - a.normPath.length);
        cached = { key: dirKey, namesById: nextNames, folders: nextFolders };
        this.projectsCache.set(dir, cached);
      }

      for (const [id, name] of cached.namesById) {
        if (!namesById.has(id)) namesById.set(id, name);
      }
      folders.push(...cached.folders);
    }

    folders.sort((a, b) => b.normPath.length - a.normPath.length);
    return { namesById, folders, sig: sigParts.sort().join('|') };
  }

  private readSqliteMetadata(appDataDirs: string[]): {
    dbByConv: Map<string, DbConvMeta>;
    dbParentLinks: Array<{ childId: string; parentId: string }>;
    ftsProjectNames: Map<string, string>;
    sig: string;
  } {
    const dbByConv = new Map<string, DbConvMeta>();
    const dbParentLinks: Array<{ childId: string; parentId: string }> = [];
    const ftsProjectNames = new Map<string, string>();
    const sigParts: string[] = [];

    const sqliteMod = getSqliteModule();
    if (!sqliteMod) {
      return { dbByConv, dbParentLinks, ftsProjectNames, sig: '' };
    }

    for (const appData of appDataDirs) {
      const dbPath = path.join(appData, 'conversation_summaries.db');
      if (!fs.existsSync(dbPath)) continue;
      const key = `${statKey(dbPath)}|${statKey(`${dbPath}-wal`)}`;
      sigParts.push(`db:${appData}=${key}`);

      let cached = this.sqliteCache.get(dbPath);
      if (!cached || cached.key !== key) {
        const nextByConv = new Map<string, DbConvMeta>();
        const nextParents: Array<{ childId: string; parentId: string }> = [];
        const nextProjNames = new Map<string, string>();

        let db: InstanceType<SqliteModule['DatabaseSync']> | undefined;
        try {
          db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
          const summaryRows = db
            .prepare(
              'SELECT conversation_id, title, project_id, parent_conversation_id, agent_name FROM conversation_summaries',
            )
            .all();
          for (const row of summaryRows) {
            const convId = typeof row.conversation_id === 'string' ? row.conversation_id.trim() : '';
            if (!convId) continue;
            nextByConv.set(convId, {
              conversationId: convId,
              title: typeof row.title === 'string' ? row.title.trim() : '',
              projectId: typeof row.project_id === 'string' ? row.project_id.trim() : '',
              parentConversationId:
                typeof row.parent_conversation_id === 'string' ? row.parent_conversation_id.trim() : '',
              agentName: typeof row.agent_name === 'string' ? row.agent_name.trim() : '',
            });
          }

          try {
            const parentRows = db.prepare('SELECT conversation_id, parent_id FROM conversation_parents').all();
            for (const row of parentRows) {
              const childId = typeof row.conversation_id === 'string' ? row.conversation_id.trim() : '';
              const parentId = typeof row.parent_id === 'string' ? row.parent_id.trim() : '';
              if (childId && parentId && childId !== parentId) {
                nextParents.push({ childId, parentId });
              }
            }
          } catch {
            // conversation_parents optional
          }

          try {
            const ftsProjRows = db
              .prepare(
                "SELECT DISTINCT s.project_id AS pid, f.project AS pname FROM conversation_summaries s JOIN conversations_fts f ON f.conversation_id = s.conversation_id WHERE s.project_id != '' AND f.project != ''",
              )
              .all();
            for (const row of ftsProjRows) {
              const pid = typeof row.pid === 'string' ? row.pid.trim() : '';
              const pname = typeof row.pname === 'string' ? row.pname.trim() : '';
              if (pid && pname && !nextProjNames.has(pid)) {
                nextProjNames.set(pid, pname);
              }
            }
          } catch {
            // conversations_fts optional
          }
        } catch {
          // Graceful fallback if SQLite is locked or schema differs
        } finally {
          try {
            db?.close();
          } catch {
            // ignore
          }
        }

        cached = {
          key,
          byConv: nextByConv,
          parentLinks: nextParents,
          projectNames: nextProjNames,
        };
        this.sqliteCache.set(dbPath, cached);
      }

      for (const [k, v] of cached.byConv) {
        if (!dbByConv.has(k)) dbByConv.set(k, v);
      }
      dbParentLinks.push(...cached.parentLinks);
      for (const [pid, pname] of cached.projectNames) {
        if (!ftsProjectNames.has(pid)) ftsProjectNames.set(pid, pname);
      }
    }

    return { dbByConv, dbParentLinks, ftsProjectNames, sig: sigParts.sort().join('|') };
  }

  private readAnnotationTitle(appDataDirs: string[], convId: string): string {
    if (!convId || convId === 'unassigned') return '';
    for (const appData of appDataDirs) {
      const annPath = path.join(appData, 'annotations', `${convId}.pbtxt`);
      const k = statKey(annPath);
      if (k === 'missing') continue;
      let cached = this.annotationCache.get(annPath);
      if (!cached || cached.key !== k) {
        let title = '';
        try {
          const raw = fs.readFileSync(annPath, 'utf8');
          const m = raw.match(/(?:^|\n)\s*title\s*:\s*"((?:[^"\\]|\\.)*)"/);
          if (m?.[1]) title = unescapePbtxtString(m[1]);
        } catch {
          // ignore
        }
        cached = { key: k, title };
        this.annotationCache.set(annPath, cached);
      }
      if (cached.title) return cached.title;
    }
    return '';
  }

  private scanAllArtifacts(): {
    appDataDirs: string[];
    entriesByConv: Map<string, TranscriptScanEntry>;
    taskToConv: Map<string, string>;
    sessionToConv: Map<string, string>;
    childrenByParent: Map<string, ChildEdge[]>;
    parentByChild: Map<string, ChildEdge>;
    dbByConv: Map<string, DbConvMeta>;
    projectNameById: Map<string, string>;
    projectFolders: ProjectFolderMatch[];
    signature: string;
  } {
    const appDataDirs = findAppDataDirs(this.appDataDirsOverride);
    const entriesByConv = new Map<string, TranscriptScanEntry>();
    const taskToConv = new Map<string, string>();
    const sessionToConv = new Map<string, string>();
    const childrenByParent = new Map<string, ChildEdge[]>();
    const parentByChild = new Map<string, ChildEdge>();
    const sigParts: string[] = [];

    const addEdge = (edge: ChildEdge) => {
      const list = childrenByParent.get(edge.parentId) ?? [];
      if (!list.some((e) => e.childId === edge.childId)) {
        list.push(edge);
        childrenByParent.set(edge.parentId, list);
      }
      const existingParent = parentByChild.get(edge.childId);
      if (!existingParent || (edge.role === 'swarm-worker' && existingParent.role !== 'swarm-worker')) {
        parentByChild.set(edge.childId, edge);
      }
    };

    const { namesById: configProjNames, folders: projectFolders, sig: projSig } =
      this.readProjectsCatalog(appDataDirs);
    const { dbByConv, dbParentLinks, ftsProjectNames, sig: dbSig } =
      this.readSqliteMetadata(appDataDirs);

    const projectNameById = new Map<string, string>(ftsProjectNames);
    for (const [id, name] of configProjNames) {
      projectNameById.set(id, name);
    }

    for (const meta of dbByConv.values()) {
      if (meta.parentConversationId && meta.parentConversationId !== meta.conversationId) {
        addEdge({
          childId: meta.conversationId,
          parentId: meta.parentConversationId,
          role: 'subagent',
        });
      }
    }
    for (const link of dbParentLinks) {
      addEdge({
        childId: link.childId,
        parentId: link.parentId,
        role: 'subagent',
      });
    }

    for (const appData of appDataDirs) {
      const brainDir = path.join(appData, 'brain');
      let convEntries: fs.Dirent[];
      try {
        convEntries = fs.readdirSync(brainDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const ent of convEntries) {
        if (!ent.isDirectory() || !UUID_DIR_RE.test(ent.name)) continue;
        const convId = ent.name;

        const trPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const st = fs.statSync(trPath);
          const key = `${Math.trunc(st.mtimeMs)}:${st.size}`;
          sigParts.push(`t:${convId}=${key}`);
          let cached = this.transcriptCache.get(trPath);
          if (!cached || cached.key !== key) {
            cached = scanTranscriptFile(convId, trPath, key, st.mtimeMs);
            this.transcriptCache.set(trPath, cached);
          }
          const prev = entriesByConv.get(convId);
          if (!prev || cached.updatedAtMs >= prev.updatedAtMs) {
            entriesByConv.set(convId, cached);
          }
          for (const t of cached.taskIds) taskToConv.set(t, convId);
          for (const s of cached.sessionIds) sessionToConv.set(s, convId);
          for (const childId of cached.spawnedSubagentIds) {
            addEdge({ childId, parentId: convId, role: 'subagent' });
          }
        } catch {
          // ignore missing transcript
        }

        const swarmPath = path.join(brainDir, convId, '.system_generated', 'swarm', 'members.json');
        try {
          const st = fs.statSync(swarmPath);
          const key = `${Math.trunc(st.mtimeMs)}:${st.size}`;
          sigParts.push(`s:${convId}=${key}`);
          let cached = this.swarmCache.get(swarmPath);
          if (!cached || cached.key !== key) {
            cached = scanSwarmMembersFile(convId, swarmPath, key);
            this.swarmCache.set(swarmPath, cached);
          }
          for (const edge of cached.children) {
            addEdge(edge);
          }
        } catch {
          // ignore missing swarm roster
        }
      }
    }

    sigParts.sort();
    const apiSig = [...this.apiTitleCache.entries()]
      .map(([id, v]) => `${id}:${v.title}`)
      .sort()
      .join(',');
    const signature = `${sigParts.join('|')}#${projSig}#${dbSig}#${apiSig}`;
    return {
      appDataDirs,
      entriesByConv,
      taskToConv,
      sessionToConv,
      childrenByParent,
      parentByChild,
      dbByConv,
      projectNameById,
      projectFolders,
      signature,
    };
  }

  private scheduleTitleRefresh(convId: string): void {
    const addr = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
    const token = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
    if (!addr || !token || this.inFlightTitles.has(convId)) return;

    const existing = this.apiTitleCache.get(convId);
    if (existing && Date.now() - existing.fetchedAtMs < TITLE_CACHE_TTL_MS) return;

    this.inFlightTitles.add(convId);
    void (async () => {
      try {
        const res = await fetch(`http://${addr}/product.v1.ConversationService/GetConversation`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': token,
          },
          body: JSON.stringify({ conversationId: convId }),
          signal: AbortSignal.timeout(1500),
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          annotations?: { title?: string };
          state?: { summary?: string };
        };
        const title = json.annotations?.title?.trim() || json.state?.summary?.trim() || '';
        if (title) {
          this.apiTitleCache.set(convId, { title, fetchedAtMs: Date.now() });
        }
      } catch {
        // Silent fallback
      } finally {
        this.inFlightTitles.delete(convId);
      }
    })();
  }

  private resolveCanonicalTitle(
    convId: string,
    appDataDirs: string[],
    entriesByConv: Map<string, TranscriptScanEntry>,
    dbByConv: Map<string, DbConvMeta>,
    runHintTitle?: string,
  ): string {
    if (!convId || convId === 'unassigned') return 'Other / Standalone Runs';
    const dbTitle = dbByConv.get(convId)?.title;
    if (dbTitle) return dbTitle;
    const annTitle = this.readAnnotationTitle(appDataDirs, convId);
    if (annTitle) return annTitle;
    this.scheduleTitleRefresh(convId);
    const apiTitle = this.apiTitleCache.get(convId)?.title;
    if (apiTitle) return apiTitle;
    if (runHintTitle?.trim()) return runHintTitle.trim();
    const scanTitle = entriesByConv.get(convId)?.fallbackTitle;
    if (scanTitle) return scanTitle;
    return `Session ${convId.slice(0, 8)}`;
  }

  getConversationTitle(convId: string, entriesByConv?: Map<string, TranscriptScanEntry>): string {
    if (!convId || convId === 'unassigned') return 'Other / Standalone Runs';
    const dirs = findAppDataDirs(this.appDataDirsOverride);
    const { dbByConv } = this.readSqliteMetadata(dirs);
    return this.resolveCanonicalTitle(
      convId,
      dirs,
      entriesByConv ?? new Map<string, TranscriptScanEntry>(),
      dbByConv,
    );
  }

  /**
   * Resolve the root main conversationId and full parent-child lineage IDs for a given conversation
   * (honoring explicit `rootConversationId` / `parentConversationId` hints and cached artifacts).
   */
  resolveRootConversation(
    conversationId?: string,
    hints: { rootConversationId?: string; parentConversationId?: string } = {},
  ): { rootConversationId?: string; lineageIds: string[] } {
    const rawConv = conversationId?.trim() || '';
    const explicitRoot = hints.rootConversationId?.trim() || '';
    const explicitParent = hints.parentConversationId?.trim() || '';
    if (!rawConv && !explicitRoot && !explicitParent) {
      return { rootConversationId: undefined, lineageIds: [] };
    }

    const { appDataDirs, entriesByConv, childrenByParent, parentByChild, dbByConv } = this.scanAllArtifacts();
    if (rawConv && explicitParent && rawConv !== explicitParent && !parentByChild.has(rawConv)) {
      parentByChild.set(rawConv, { childId: rawConv, parentId: explicitParent, role: 'subagent' });
      const list = childrenByParent.get(explicitParent) ?? [];
      if (!list.some((e) => e.childId === rawConv)) {
        list.push({ childId: rawConv, parentId: explicitParent, role: 'subagent' });
        childrenByParent.set(explicitParent, list);
      }
    }

    let rootId = explicitRoot;
    if (!rootId) {
      let cur = rawConv || explicitParent;
      const seen = new Set<string>([cur]);
      while (cur) {
        const parent = parentByChild.get(cur)?.parentId;
        if (!parent || seen.has(parent)) break;
        seen.add(parent);
        cur = parent;
      }
      rootId = cur;
    }

    const lineageMap = this.expandLineageSubtree(rootId, childrenByParent, entriesByConv, dbByConv, appDataDirs);
    if (rawConv && !lineageMap.has(rawConv)) {
      lineageMap.set(rawConv, { conversationId: rawConv, role: 'subagent', label: 'Subagent', parentConversationId: rootId });
    }
    return {
      rootConversationId: rootId || undefined,
      lineageIds: [...lineageMap.keys()],
    };
  }

  private expandLineageSubtree(
    rootId: string,
    childrenByParent: Map<string, ChildEdge[]>,
    entriesByConv: Map<string, TranscriptScanEntry>,
    dbByConv: Map<string, DbConvMeta>,
    appDataDirs: string[],
  ): Map<string, LineageNodeInfo> {
    const map = new Map<string, LineageNodeInfo>();
    map.set(rootId, {
      conversationId: rootId,
      role: 'direct',
      label: 'Direct',
    });

    const queue: string[] = [rootId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const edges = childrenByParent.get(cur) ?? [];
      for (const edge of edges) {
        if (map.has(edge.childId)) continue;
        let label: string;
        if (edge.role === 'swarm-worker') {
          label = edge.workerName ? `Swarm @${edge.workerName}` : 'Swarm Worker';
        } else {
          const agentName = dbByConv.get(edge.childId)?.agentName;
          const childTitle =
            dbByConv.get(edge.childId)?.title ||
            this.readAnnotationTitle(appDataDirs, edge.childId) ||
            entriesByConv.get(edge.childId)?.fallbackTitle;
          label = agentName
            ? `Subagent · ${agentName} (${edge.childId.slice(0, 8)})`
            : childTitle
              ? `Subagent · ${childTitle.slice(0, 32)}`
              : `Subagent (${edge.childId.slice(0, 8)})`;
        }
        map.set(edge.childId, {
          conversationId: edge.childId,
          role: edge.role,
          label,
          parentConversationId: edge.parentId,
        });
        queue.push(edge.childId);
      }
    }
    return map;
  }

  private resolveProjectForRun(
    convId: string,
    rootId: string,
    cwd: string,
    dbByConv: Map<string, DbConvMeta>,
    projectNameById: Map<string, string>,
    projectFolders: ProjectFolderMatch[],
  ): { projectId: string; projectName: string } {
    const dbPid = dbByConv.get(rootId)?.projectId || dbByConv.get(convId)?.projectId || '';
    if (dbPid) {
      return {
        projectId: dbPid,
        projectName: projectNameById.get(dbPid) || `Project ${dbPid.slice(0, 8)}`,
      };
    }

    if (cwd) {
      const normCwd = normalizeFsPath(cwd);
      for (const pf of projectFolders) {
        if (normCwd === pf.normPath || normCwd.startsWith(`${pf.normPath}/`)) {
          return { projectId: pf.id, projectName: pf.name };
        }
      }
    }

    return { projectId: UNASSIGNED_PROJECT_ID, projectName: UNASSIGNED_PROJECT_NAME };
  }

  resolveRuns(
    runs: RunIndexEntry[],
    options: { scopeConversationId?: string } = {},
  ): ConversationResolverResult {
    const {
      appDataDirs,
      entriesByConv,
      taskToConv,
      sessionToConv,
      childrenByParent,
      parentByChild,
      dbByConv,
      projectNameById,
      projectFolders,
      signature,
    } = this.scanAllArtifacts();

    // Merge explicit run lineage hints into child edges
    for (const run of runs) {
      const childConv = run.agyConversationId?.trim();
      const parentConv = run.parentConversationId?.trim() || run.rootConversationId?.trim();
      if (childConv && parentConv && childConv !== parentConv) {
        const list = childrenByParent.get(parentConv) ?? [];
        if (!list.some((e) => e.childId === childConv)) {
          const role = run.lineageRole === 'swarm-worker' ? 'swarm-worker' : 'subagent';
          list.push({ childId: childConv, parentId: parentConv, role });
          childrenByParent.set(parentConv, list);
          if (!parentByChild.has(childConv)) {
            parentByChild.set(childConv, { childId: childConv, parentId: parentConv, role });
          }
        }
      }
    }

    const recentEntries = [...entriesByConv.values()]
      .filter((e) => e.recentRawTail.length > 0)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

    const scopeId = options.scopeConversationId?.trim() || '';
    const lineageMap = scopeId
      ? this.expandLineageSubtree(scopeId, childrenByParent, entriesByConv, dbByConv, appDataDirs)
      : undefined;

    const findRootOf = (convId: string): string => {
      let cur = convId;
      const seen = new Set<string>([cur]);
      while (true) {
        const p = parentByChild.get(cur)?.parentId;
        if (!p || seen.has(p)) break;
        seen.add(p);
        cur = p;
      }
      return cur;
    };

    const enrichedRuns: RunIndexEntry[] = runs.map((run) => {
      let convId = run.agyConversationId?.trim() || '';
      if (!convId) {
        convId = taskToConv.get(run.taskId) || sessionToConv.get(run.dshSessionId) || '';
      }
      if (!convId && ACTIVE_STATUSES.has(run.status) && run.prompt) {
        const snippet = run.prompt.slice(0, 60).trim();
        if (snippet.length >= 8) {
          const hit = recentEntries.find((e) => e.recentRawTail.includes(snippet));
          if (hit) convId = hit.conversationId;
        }
      }

      if (!convId) {
        const proj = this.resolveProjectForRun('', '', getEffectiveWorkspace(run), dbByConv, projectNameById, projectFolders);
        return {
          ...run,
          ...(proj.projectId !== UNASSIGNED_PROJECT_ID
            ? { agyProjectId: proj.projectId, agyProjectName: proj.projectName }
            : {}),
        };
      }

      const resolvedTitle = this.resolveCanonicalTitle(
        convId,
        appDataDirs,
        entriesByConv,
        dbByConv,
        run.agyConversationTitle,
      );
      const edgeFromParent = parentByChild.get(convId);
      const parentId = run.parentConversationId?.trim() || edgeFromParent?.parentId;
      const rootId = run.rootConversationId?.trim() || (parentId ? findRootOf(convId) : convId);
      const isChild = Boolean((parentId && parentId !== convId) || (rootId && rootId !== convId));

      let lineageRole = run.lineageRole;
      let lineageLabel = run.lineageLabel;
      let subagentConversationId = run.subagentConversationId;
      let subagentLabel = run.subagentLabel;

      if (lineageMap?.has(convId)) {
        const node = lineageMap.get(convId)!;
        lineageRole = node.role;
        if (node.role !== 'direct') {
          lineageLabel = node.label;
          subagentConversationId = convId;
          subagentLabel = node.label;
        } else {
          lineageLabel = undefined;
        }
      } else if (isChild) {
        const role =
          lineageRole === 'swarm-worker' || edgeFromParent?.role === 'swarm-worker'
            ? 'swarm-worker'
            : 'subagent';
        lineageRole = role;
        const dbAgent = dbByConv.get(convId)?.agentName;
        const autoLabel =
          role === 'swarm-worker'
            ? edgeFromParent?.workerName
              ? `Swarm @${edgeFromParent.workerName}`
              : 'Swarm Worker'
            : dbAgent
              ? `Subagent · ${dbAgent} (${convId.slice(0, 8)})`
              : `Subagent (${convId.slice(0, 8)})`;
        lineageLabel = lineageLabel || autoLabel;
        subagentConversationId = convId;
        subagentLabel = subagentLabel || autoLabel;
      } else if (!lineageRole) {
        lineageRole = 'direct';
      }

      const proj = this.resolveProjectForRun(convId, rootId, getEffectiveWorkspace(run), dbByConv, projectNameById, projectFolders);
      const effectiveProjectId =
        proj.projectId !== UNASSIGNED_PROJECT_ID
          ? proj.projectId
          : run.agyProjectId?.trim() || proj.projectId;
      const effectiveProjectName =
        proj.projectId !== UNASSIGNED_PROJECT_ID
          ? proj.projectName
          : run.agyProjectId?.trim() && run.agyProjectId.trim() !== UNASSIGNED_PROJECT_ID
            ? run.agyProjectName?.trim() || proj.projectName
            : proj.projectName;

      return {
        ...run,
        agyConversationId: convId,
        agyConversationTitle: resolvedTitle,
        agyProjectId: effectiveProjectId,
        agyProjectName: effectiveProjectName,
        ...(parentId ? { parentConversationId: parentId } : {}),
        ...(rootId && rootId !== convId ? { rootConversationId: rootId } : {}),
        ...(subagentConversationId ? { subagentConversationId } : {}),
        ...(subagentLabel ? { subagentLabel } : {}),
        lineageRole,
        ...(lineageLabel ? { lineageLabel } : {}),
      };
    });

    const scopedRuns = lineageMap
      ? enrichedRuns.filter((r) => {
          const cid = r.agyConversationId;
          const rid = r.rootConversationId;
          const pid = r.parentConversationId;
          return Boolean(
            (cid && lineageMap.has(cid)) ||
              (rid && lineageMap.has(rid)) ||
              (pid && lineageMap.has(pid)),
          );
        })
      : enrichedRuns;

    type MutableSubagent = SubagentGroupSummary & { updatedAtMs: number };
    type MutableSession = {
      conversationId: string;
      title: string;
      projectId: string;
      projectName: string;
      updatedAtMs: number;
      updatedAt: string;
      activeCount: number;
      runCount: number;
      memberCount: number;
      runIds: string[];
      subagentsMap: Map<string, MutableSubagent>;
    };

    const groupsMap = new Map<string, MutableSession>();

    for (const run of enrichedRuns) {
      const convId = run.rootConversationId || run.agyConversationId || 'unassigned';
      const title =
        convId === 'unassigned'
          ? 'Other / Standalone Runs'
          : this.resolveCanonicalTitle(
              convId,
              appDataDirs,
              entriesByConv,
              dbByConv,
              convId === run.agyConversationId ? run.agyConversationTitle : undefined,
            );
      const projectId = run.agyProjectId || UNASSIGNED_PROJECT_ID;
      const projectName = run.agyProjectName || UNASSIGNED_PROJECT_NAME;
      const ts = Date.parse(run.updatedAt || run.createdAt) || 0;
      const isActive = ACTIVE_STATUSES.has(run.status) ? 1 : 0;
      const members = countMembersForRun(run);

      let existing = groupsMap.get(convId);
      if (!existing) {
        existing = {
          conversationId: convId,
          title,
          projectId,
          projectName,
          updatedAtMs: ts,
          updatedAt: run.updatedAt || run.createdAt,
          activeCount: isActive,
          runCount: 1,
          memberCount: members,
          runIds: [run.taskId],
          subagentsMap: new Map(),
        };
        groupsMap.set(convId, existing);
      } else {
        if (ts > existing.updatedAtMs) {
          existing.updatedAtMs = ts;
          existing.updatedAt = run.updatedAt || run.createdAt;
        }
        if (existing.projectId === UNASSIGNED_PROJECT_ID && projectId !== UNASSIGNED_PROJECT_ID) {
          existing.projectId = projectId;
          existing.projectName = projectName;
        }
        existing.activeCount += isActive;
        existing.runCount += 1;
        existing.memberCount += members;
        existing.runIds.push(run.taskId);
      }

      if (run.subagentConversationId && run.subagentConversationId !== convId) {
        const subId = run.subagentConversationId;
        const subRole = run.lineageRole === 'swarm-worker' ? 'swarm-worker' : 'subagent';
        const subLabel = run.subagentLabel || run.lineageLabel || `Subagent (${subId.slice(0, 8)})`;
        const subExisting = existing.subagentsMap.get(subId);
        if (!subExisting) {
          existing.subagentsMap.set(subId, {
            conversationId: subId,
            label: subLabel,
            role: subRole,
            activeCount: isActive,
            runCount: 1,
            memberCount: members,
            runIds: [run.taskId],
            updatedAtMs: ts,
          });
        } else {
          if (ts > subExisting.updatedAtMs) subExisting.updatedAtMs = ts;
          subExisting.activeCount += isActive;
          subExisting.runCount += 1;
          subExisting.memberCount += members;
          subExisting.runIds.push(run.taskId);
        }
      }
    }

    const sortedSessions = [...groupsMap.values()].sort((a, b) => {
      if (a.conversationId === 'unassigned') return 1;
      if (b.conversationId === 'unassigned') return -1;
      return b.updatedAtMs - a.updatedAtMs;
    });

    const sessions: SessionGroupSummary[] = sortedSessions.map(({ updatedAtMs: _ts, subagentsMap, ...rest }) => {
      const subagents = [...subagentsMap.values()]
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .map(({ updatedAtMs: _sts, ...sRest }) => sRest);
      return {
        ...rest,
        ...(subagents.length > 0 ? { subagents } : {}),
      };
    });

    const projectsMap = new Map<string, ProjectGroupSummary & { updatedAtMs: number }>();
    for (const s of sortedSessions) {
      const pid = s.projectId || UNASSIGNED_PROJECT_ID;
      const pname = s.projectName || UNASSIGNED_PROJECT_NAME;
      const cur = projectsMap.get(pid);
      if (!cur) {
        projectsMap.set(pid, {
          projectId: pid,
          projectName: pname,
          activeCount: s.activeCount,
          runCount: s.runCount,
          memberCount: s.memberCount,
          sessionIds: [s.conversationId],
          updatedAtMs: s.updatedAtMs,
        });
      } else {
        if (s.updatedAtMs > cur.updatedAtMs) cur.updatedAtMs = s.updatedAtMs;
        cur.activeCount += s.activeCount;
        cur.runCount += s.runCount;
        cur.memberCount += s.memberCount;
        cur.sessionIds.push(s.conversationId);
      }
    }

    const projects: ProjectGroupSummary[] = [...projectsMap.values()]
      .sort((a, b) => {
        if (a.projectId === UNASSIGNED_PROJECT_ID) return 1;
        if (b.projectId === UNASSIGNED_PROJECT_ID) return -1;
        return b.updatedAtMs - a.updatedAtMs;
      })
      .map(({ updatedAtMs: _pts, ...rest }) => rest);

    return {
      runs: enrichedRuns,
      scopedRuns,
      projects,
      sessions,
      lineageIds: lineageMap ? [...lineageMap.keys()] : [],
      signature,
    };
  }

  /**
   * Enrich shared message boards with owning Antigravity project, session, and workspace metadata
   * so global dashboards can present `Workspace/Project -> Session -> Board`.
   */
  resolveBoards(
    boards: BoardSummary[],
    resolvedRuns: RunIndexEntry[],
    sessions: SessionGroupSummary[],
    collabHome?: string,
  ): BoardSummary[] {
    if (boards.length === 0) return [];
    const { appDataDirs, entriesByConv, parentByChild, dbByConv, projectNameById, projectFolders } =
      this.scanAllArtifacts();

    const findRootOf = (convId: string): string => {
      let cur = convId;
      const seen = new Set<string>([cur]);
      while (true) {
        const p = parentByChild.get(cur)?.parentId;
        if (!p || seen.has(p)) break;
        seen.add(p);
        cur = p;
      }
      return cur;
    };

    const runByTaskId = new Map<string, RunIndexEntry>();
    const runsByBoardId = new Map<string, RunIndexEntry[]>();
    for (const run of resolvedRuns) {
      runByTaskId.set(run.taskId, run);
      const bid = run.boardId?.trim();
      if (bid) {
        const list = runsByBoardId.get(bid) ?? [];
        list.push(run);
        runsByBoardId.set(bid, list);
      }
    }

    const sessionByConvId = new Map<string, SessionGroupSummary>();
    for (const s of sessions) {
      sessionByConvId.set(s.conversationId, s);
    }

    const boardToPlanRoot = new Map<string, { rootId: string; updatedAtMs: number }>();
    try {
      const paths = getCollabPaths(collabHome);
      if (fs.existsSync(paths.sessionsDir)) {
        for (const ent of fs.readdirSync(paths.sessionsDir, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const plan = loadSessionPlan(ent.name, collabHome);
          const bid = plan?.boardId?.trim();
          if (!bid) continue;
          const rootId = plan?.rootConversationId?.trim() || ent.name;
          const ts = Date.parse(plan?.updatedAt || '') || 0;
          const prev = boardToPlanRoot.get(bid);
          if (!prev || ts >= prev.updatedAtMs) {
            boardToPlanRoot.set(bid, { rootId, updatedAtMs: ts });
          }
        }
      }
    } catch {
      // Ignore unreadable plan directories
    }

    return boards.map((board) => {
      const matchedMap = new Map<string, RunIndexEntry>();
      for (const r of runsByBoardId.get(board.boardId) ?? []) {
        matchedMap.set(r.taskId, r);
      }
      for (const m of board.members ?? []) {
        const tid = m.taskId?.trim();
        if (tid && runByTaskId.has(tid)) {
          matchedMap.set(tid, runByTaskId.get(tid)!);
        }
      }

      const matchedRuns = [...matchedMap.values()].sort((a, b) => {
        const aProj = a.agyProjectId && a.agyProjectId !== UNASSIGNED_PROJECT_ID ? 1 : 0;
        const bProj = b.agyProjectId && b.agyProjectId !== UNASSIGNED_PROJECT_ID ? 1 : 0;
        if (bProj !== aProj) return bProj - aProj;
        const aConv = a.rootConversationId || a.agyConversationId ? 1 : 0;
        const bConv = b.rootConversationId || b.agyConversationId ? 1 : 0;
        if (bConv !== aConv) return bConv - aConv;
        const aTs = Date.parse(a.updatedAt || a.createdAt || '') || 0;
        const bTs = Date.parse(b.updatedAt || b.createdAt || '') || 0;
        return bTs - aTs;
      });

      const bestRun = matchedRuns[0];
      const cwdRun =
        bestRun && getEffectiveWorkspace(bestRun)
          ? bestRun
          : matchedRuns.find((r) => Boolean(getEffectiveWorkspace(r)));
      const cwd = cwdRun ? getEffectiveWorkspace(cwdRun) : '';

      const memberConvId = (board.members ?? []).find((m) => m.conversationId?.trim())?.conversationId?.trim() || '';
      const runConvRaw = bestRun?.rootConversationId?.trim() || bestRun?.agyConversationId?.trim() || '';
      const planRootId = boardToPlanRoot.get(board.boardId)?.rootId || '';
      const convId =
        (bestRun?.rootConversationId?.trim() || '') ||
        (runConvRaw ? findRootOf(runConvRaw) : '') ||
        planRootId ||
        (memberConvId ? findRootOf(memberConvId) : '') ||
        'unassigned';

      const sess = convId !== 'unassigned' ? sessionByConvId.get(convId) : undefined;
      const bestRunMatchesRoot =
        bestRun && (bestRun.rootConversationId?.trim() || bestRun.agyConversationId?.trim()) === convId;
      const convTitle =
        convId === 'unassigned'
          ? 'Other / Standalone Boards'
          : sess?.title ||
            (bestRunMatchesRoot ? bestRun?.agyConversationTitle?.trim() : '') ||
            this.resolveCanonicalTitle(
              convId,
              appDataDirs,
              entriesByConv,
              dbByConv,
              bestRunMatchesRoot ? bestRun?.agyConversationTitle : undefined,
            ) ||
            'Other / Standalone Boards';

      let projectId = '';
      let projectName = '';
      if (bestRun?.agyProjectId && bestRun.agyProjectId !== UNASSIGNED_PROJECT_ID) {
        projectId = bestRun.agyProjectId;
        projectName = bestRun.agyProjectName || projectNameById.get(projectId) || `Project ${projectId.slice(0, 8)}`;
      } else if (sess?.projectId && sess.projectId !== UNASSIGNED_PROJECT_ID) {
        projectId = sess.projectId;
        projectName = sess.projectName || projectNameById.get(projectId) || `Project ${projectId.slice(0, 8)}`;
      } else {
        const proj = this.resolveProjectForRun(
          memberConvId || (convId === 'unassigned' ? '' : convId),
          convId === 'unassigned' ? '' : convId,
          cwd,
          dbByConv,
          projectNameById,
          projectFolders,
        );
        projectId = proj.projectId;
        projectName = proj.projectName;
      }

      if (projectId === UNASSIGNED_PROJECT_ID && cwd) {
        projectId = `ws:${normalizeFsPath(cwd)}`;
        projectName = path.basename(cwd) || cwd;
      }

      return {
        ...board,
        ...(cwd ? { cwd } : {}),
        agyConversationId: convId,
        agyConversationTitle: convTitle,
        agyProjectId: projectId,
        agyProjectName: projectName,
      };
    });
  }
}
