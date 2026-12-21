import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupWorktree,
  createTaskWorktree,
  getWorktreeDiff,
  getWorktreeStatus,
  integrateWorktree,
} from '../src/worktree-manager.js';

describe('WorktreeManager isolated git worktree lifecycle', () => {
  let collabHome: string;
  let repoDir: string;
  let nonGitDir: string;

  beforeEach(() => {
    collabHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-wt-home-'));
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-wt-repo-'));
    nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-wt-nongit-'));

    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Repo\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
  });

  afterEach(() => {
    fs.rmSync(collabHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    fs.rmSync(nonGitDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  it('rejects non-git directories with guidance to use workspace: "inherit"', async () => {
    await expect(
      createTaskWorktree(nonGitDir, 'task_nongit', { collabHome, memberName: 'w1' }),
    ).rejects.toThrow(/workspace: "inherit"/);
  });

  it('creates isolated worktree, protects unmerged changes, supports merge & cherry_pick, and cleans up safely', async () => {
    // 1. Merge flow
    const wt1 = await createTaskWorktree(repoDir, 'task_wt_merge1', {
      collabHome,
      memberName: 'coder-a',
    });
    expect(wt1.worktreePath.startsWith(path.join(collabHome, 'worktrees'))).toBe(true);
    expect(wt1.branch).toMatch(/^agy-dsh\/coder-a-/);

    fs.writeFileSync(path.join(wt1.worktreePath, 'feature-a.txt'), 'hello merge\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: wt1.worktreePath });
    execFileSync('git', ['commit', '-m', 'Add feature A'], { cwd: wt1.worktreePath });

    const status1 = await getWorktreeStatus(wt1);
    expect(status1.aheadCommits).toBe(1);
    expect(status1.unmergedCommits).toBe(1);

    const diff1 = await getWorktreeDiff(wt1);
    expect(diff1.commits[0]).toContain('Add feature A');
    expect(diff1.diff).toContain('+hello merge');

    // Anti-deletion guard prevents deleting unmerged branch without force
    await expect(cleanupWorktree(wt1)).rejects.toThrow(/Refusing to cleanup worktree/);

    const mergeRes = await integrateWorktree(wt1, 'merge');
    expect(mergeRes.integrated).toBe(true);
    expect(fs.existsSync(path.join(repoDir, 'feature-a.txt'))).toBe(true);

    const clean1 = await cleanupWorktree(wt1);
    expect(clean1.cleaned).toBe(true);
    expect(clean1.branchDeleted).toBe(true);

    // 2. Cherry-pick flow
    const wt2 = await createTaskWorktree(repoDir, 'task_wt_pick2', {
      collabHome,
      memberName: 'coder-b',
    });
    fs.writeFileSync(path.join(wt2.worktreePath, 'feature-b.txt'), 'hello pick\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: wt2.worktreePath });
    execFileSync('git', ['commit', '-m', 'Add feature B'], { cwd: wt2.worktreePath });

    const pickRes = await integrateWorktree(wt2, 'cherry_pick');
    expect(pickRes.integrated).toBe(true);
    expect(fs.existsSync(path.join(repoDir, 'feature-b.txt'))).toBe(true);

    const clean2 = await cleanupWorktree(wt2);
    expect(clean2.cleaned).toBe(true);
    expect(clean2.branchDeleted).toBe(true);

    // 3. Forced cleanup drops dirty uncommitted worktree when force=true
    const wt3 = await createTaskWorktree(repoDir, 'task_wt_force3', {
      collabHome,
      memberName: 'coder-c',
    });
    fs.writeFileSync(path.join(wt3.worktreePath, 'untracked.txt'), 'scratch\n', 'utf8');
    await expect(cleanupWorktree(wt3)).rejects.toThrow(/Refusing to cleanup worktree/);
    const clean3 = await cleanupWorktree(wt3, { force: true });
    expect(clean3.cleaned).toBe(true);
    expect(clean3.branchDeleted).toBe(true);
  }, 15_000);
});
