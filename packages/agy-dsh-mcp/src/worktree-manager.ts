import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { getCollabPaths, sanitizeId, type WorktreeInfo } from '@agy-dsh-collab/shared';

const execFileAsync = promisify(execFile);
const MAX_WT_DIFF_BYTES = 180_000;

async function execGit(
  cwd: string,
  args: string[],
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    const e = err as { stdout?: unknown; stderr?: unknown; message?: string };
    return {
      ok: false,
      stdout: typeof e.stdout === 'string' ? e.stdout : '',
      stderr: typeof e.stderr === 'string' ? e.stderr : e.message || 'git command failed',
    };
  }
}

function sanitizeBranchSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'worker';
}

export interface CreateWorktreeOptions {
  collabHome?: string;
  memberName?: string;
  baseRef?: string;
}

/**
 * Create an isolated Git worktree inside `<AGY_DSH_COLLAB_HOME>/worktrees/<taskId>` sharing
 * the target repository's `.git` object store cleanly (no `git push`, zero target repo worktree clutter).
 */
export async function createTaskWorktree(
  repoCwd: string,
  taskId: string,
  options: CreateWorktreeOptions = {},
): Promise<WorktreeInfo> {
  const resolvedCwd = path.resolve(repoCwd);
  const topRes = await execGit(resolvedCwd, ['rev-parse', '--show-toplevel']);
  if (!topRes.ok || !topRes.stdout.trim()) {
    throw new Error(
      `workspace: "worktree" requires a Git repository; "${resolvedCwd}" is not inside a Git work tree. Use workspace: "inherit" instead.`,
    );
  }
  const repoRoot = path.resolve(topRes.stdout.trim());

  const targetRef = options.baseRef?.trim() || 'HEAD';
  const baseRes = await execGit(repoRoot, ['rev-parse', targetRef]);
  if (!baseRes.ok || !baseRes.stdout.trim()) {
    throw new Error(`Cannot resolve baseRef "${targetRef}" in ${repoRoot}: ${baseRes.stderr.trim()}`);
  }
  const baseCommit = baseRes.stdout.trim();

  const paths = getCollabPaths(options.collabHome);
  fs.mkdirSync(paths.worktreesDir, { recursive: true });
  const worktreePath = path.join(paths.worktreesDir, sanitizeId(taskId));
  const safeMember = sanitizeBranchSegment(options.memberName || 'dsh');
  const suffix = sanitizeId(taskId).slice(-6);
  const branch = `agy-dsh/${safeMember}-${suffix}`;

  const addRes = await execGit(repoRoot, ['worktree', 'add', '-b', branch, worktreePath, baseCommit]);
  if (!addRes.ok) {
    throw new Error(`Failed to create git worktree (${worktreePath}): ${addRes.stderr.trim()}`);
  }

  return {
    repoRoot,
    worktreePath,
    branch,
    baseCommit,
    status: 'active',
  };
}

export interface WorktreeStatusReport {
  exists: boolean;
  repoRoot: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  aheadCommits: number;
  unmergedCommits: number;
  dirtyFiles: string[];
  untrackedFiles: string[];
  status: WorktreeInfo['status'];
}

export async function getWorktreeStatus(wt: WorktreeInfo): Promise<WorktreeStatusReport> {
  const exists = fs.existsSync(wt.worktreePath);
  let aheadCommits = 0;
  let unmergedCommits = 0;
  const dirtyFiles: string[] = [];
  const untrackedFiles: string[] = [];

  if (exists) {
    const countRes = await execGit(wt.worktreePath, ['rev-list', '--count', `${wt.baseCommit}..HEAD`]);
    if (countRes.ok) {
      aheadCommits = Number.parseInt(countRes.stdout.trim(), 10) || 0;
    }

    const statusRes = await execGit(wt.worktreePath, ['status', '--porcelain']);
    if (statusRes.ok) {
      for (const line of statusRes.stdout.split(/\r?\n/)) {
        if (line.length < 4) continue;
        const code = line.slice(0, 2);
        const file = line.slice(3).trim();
        if (code === '??') untrackedFiles.push(file);
        else dirtyFiles.push(file);
      }
    }
  }

  // Detect un-integrated commits vs repoRoot HEAD (accounts for both merge AND cherry-pick via `git cherry`).
  if (fs.existsSync(wt.repoRoot) && wt.status !== 'merged' && wt.status !== 'cleaned') {
    const branchCheck = await execGit(wt.repoRoot, ['rev-parse', '--verify', wt.branch]);
    if (branchCheck.ok) {
      const cherryRes = await execGit(wt.repoRoot, ['cherry', 'HEAD', wt.branch]);
      if (cherryRes.ok) {
        const lines = cherryRes.stdout.split(/\r?\n/).filter((l) => l.startsWith('+ '));
        unmergedCommits = lines.length;
      } else {
        unmergedCommits = aheadCommits;
      }
    }
  }

  return {
    exists,
    repoRoot: wt.repoRoot,
    worktreePath: wt.worktreePath,
    branch: wt.branch,
    baseCommit: wt.baseCommit,
    aheadCommits,
    unmergedCommits,
    dirtyFiles,
    untrackedFiles,
    status: wt.status,
  };
}

export interface WorktreeDiffReport {
  branch: string;
  baseCommit: string;
  commits: string[];
  stat: string;
  diff: string;
  truncated: boolean;
}

export async function getWorktreeDiff(wt: WorktreeInfo): Promise<WorktreeDiffReport> {
  if (!fs.existsSync(wt.worktreePath)) {
    throw new Error(`Worktree path does not exist: ${wt.worktreePath}`);
  }
  const logRes = await execGit(wt.worktreePath, ['log', '--oneline', `${wt.baseCommit}..HEAD`]);
  const commits = logRes.ok
    ? logRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

  const statRes = await execGit(wt.worktreePath, ['diff', '--stat', wt.baseCommit]);
  const diffRes = await execGit(wt.worktreePath, ['diff', '--no-color', wt.baseCommit]);
  const rawDiff = diffRes.ok ? diffRes.stdout : '';
  const truncated = Buffer.byteLength(rawDiff, 'utf8') > MAX_WT_DIFF_BYTES;
  const diff = truncated ? `${rawDiff.slice(0, MAX_WT_DIFF_BYTES)}\n... [diff truncated]` : rawDiff;

  return {
    branch: wt.branch,
    baseCommit: wt.baseCommit,
    commits,
    stat: statRes.ok ? statRes.stdout.trim() : '',
    diff,
    truncated,
  };
}

export interface WorktreeIntegrateResult {
  integrated: boolean;
  mode: 'merge' | 'cherry_pick';
  branch: string;
  summary: string;
}

/**
 * Integrate committed changes from a task worktree back into `wt.repoRoot` via `merge --no-ff` or `cherry-pick`.
 * Never invokes `git push`.
 */
export async function integrateWorktree(
  wt: WorktreeInfo,
  mode: 'merge' | 'cherry_pick',
): Promise<WorktreeIntegrateResult> {
  const status = await getWorktreeStatus(wt);
  if (!status.exists) {
    throw new Error(`Worktree does not exist at ${wt.worktreePath}`);
  }
  if (status.dirtyFiles.length > 0 || status.untrackedFiles.length > 0) {
    throw new Error(
      `Worktree has uncommitted changes (${status.dirtyFiles.length} modified, ${status.untrackedFiles.length} untracked). Commit changes inside the worktree before integrating.`,
    );
  }
  if (status.aheadCommits === 0) {
    throw new Error(`Worktree branch ${wt.branch} has no commits ahead of ${wt.baseCommit.slice(0, 8)}.`);
  }

  const rootDirty = await execGit(wt.repoRoot, ['status', '--porcelain', '--untracked-files=no']);
  if (rootDirty.ok && rootDirty.stdout.trim().length > 0) {
    throw new Error(
      `Main repository (${wt.repoRoot}) has uncommitted tracked changes; commit or stash them before integrating ${wt.branch}.`,
    );
  }

  if (mode === 'merge') {
    const mergeRes = await execGit(wt.repoRoot, [
      'merge',
      '--no-ff',
      wt.branch,
      '-m',
      `Merge DSH worktree ${wt.branch}`,
    ]);
    if (!mergeRes.ok) {
      await execGit(wt.repoRoot, ['merge', '--abort']);
      throw new Error(`Merge conflict integrating ${wt.branch}: ${mergeRes.stderr.trim() || mergeRes.stdout.trim()}`);
    }
    return {
      integrated: true,
      mode,
      branch: wt.branch,
      summary: mergeRes.stdout.trim() || `Merged ${wt.branch} into ${wt.repoRoot}`,
    };
  }

  const pickRes = await execGit(wt.repoRoot, ['cherry-pick', `${wt.baseCommit}..${wt.branch}`]);
  if (!pickRes.ok) {
    await execGit(wt.repoRoot, ['cherry-pick', '--abort']);
    throw new Error(`Cherry-pick conflict integrating ${wt.branch}: ${pickRes.stderr.trim() || pickRes.stdout.trim()}`);
  }
  return {
    integrated: true,
    mode,
    branch: wt.branch,
    summary: pickRes.stdout.trim() || `Cherry-picked ${status.aheadCommits} commit(s) from ${wt.branch}`,
  };
}

export interface WorktreeCleanupResult {
  cleaned: boolean;
  branchDeleted: boolean;
  worktreePath: string;
  branch: string;
}

/**
 * Safely remove an isolated worktree and its temporary branch.
 * Refuses removal when dirty files or unmerged commits exist unless `force: true` is passed.
 */
export async function cleanupWorktree(
  wt: WorktreeInfo,
  options: { force?: boolean } = {},
): Promise<WorktreeCleanupResult> {
  const status = await getWorktreeStatus(wt);
  const hasUnsaved =
    status.dirtyFiles.length > 0 || status.untrackedFiles.length > 0 || status.unmergedCommits > 0;

  if (hasUnsaved && !options.force) {
    throw new Error(
      `Refusing to cleanup worktree ${wt.branch} with unsaved work (${status.unmergedCommits} unmerged commit(s), ${status.dirtyFiles.length} dirty, ${status.untrackedFiles.length} untracked). Integrate first or pass force: true.`,
    );
  }

  if (status.exists) {
    const args = options.force ? ['worktree', 'remove', '--force', wt.worktreePath] : ['worktree', 'remove', wt.worktreePath];
    const rmRes = await execGit(wt.repoRoot, args);
    if (!rmRes.ok) {
      throw new Error(`git worktree remove failed: ${rmRes.stderr.trim()}`);
    }
  } else {
    await execGit(wt.repoRoot, ['worktree', 'prune']);
  }

  let delBranchRes = await execGit(wt.repoRoot, ['branch', options.force ? '-D' : '-d', wt.branch]);
  if (!delBranchRes.ok && !options.force && status.unmergedCommits === 0) {
    // Cherry-picked commits have distinct SHAs vs HEAD even when `git cherry` reports 0 unmerged commits
    delBranchRes = await execGit(wt.repoRoot, ['branch', '-D', wt.branch]);
  }
  return {
    cleaned: true,
    branchDeleted: delBranchRes.ok,
    worktreePath: wt.worktreePath,
    branch: wt.branch,
  };
}
