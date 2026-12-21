import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TimelineEvent } from '@agy-dsh-collab/shared';
import {
  buildUnifiedDiffFromEditEvent,
  computeChangedFiles,
  eventMatchesFile,
  getFileDiff,
} from '../src/diff-service.js';

function detailFor(args: Record<string, unknown>, output?: string): string {
  const sections = [`$ args:\n${JSON.stringify(args)}`];
  if (output !== undefined) sections.push(`$ output:\n${output}`);
  return sections.join('\n\n');
}

function makeEvent(overrides: Partial<TimelineEvent>): TimelineEvent {
  return {
    seq: 0,
    id: 'ev_test',
    timestamp: '2026-12-07T00:00:00.000Z',
    kind: 'edited',
    title: 'Edited',
    hasDetail: true,
    ...overrides,
  };
}

describe('getFileDiff per-step unified diff reconstruction', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-diff-'));
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('reconstructs an exact single-edit hunk in a non-git folder instead of the whole file', async () => {
    fs.writeFileSync(
      path.join(cwd, 'src/styles.css'),
      [
        '/* header comment */',
        '.alpha {',
        '  color: red;',
        '}',
        '.beta {',
        '  color: blue;',
        '}',
        '/* footer */',
        'body { margin: 0; }',
      ].join('\n'),
      'utf8',
    );

    const oldString = '.alpha {\n  color: red;\n}\n.beta {\n  color: blue;\n}';
    const newString = '.alpha {\n  color: green;\n}\n.beta {\n  color: black;\n}';
    const event = makeEvent({
      id: 'ev_edit_single',
      toolName: 'edit',
      filePath: 'src/styles.css',
      detail: detailFor({ path: 'src/styles.css', old_string: oldString, new_string: newString }),
    });

    const diff = await getFileDiff(cwd, 'src/styles.css', { event });

    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(2);
    expect(diff.status).toBe('modified');
    expect(diff.diff).toContain('--- a/src/styles.css');
    expect(diff.diff).toContain('+++ b/src/styles.css');
    expect(diff.diff).toContain('@@ -1,6 +1,6 @@');
    expect(diff.diff).toContain('-  color: red;');
    expect(diff.diff).toContain('+  color: green;');
    expect(diff.diff).toContain('-  color: blue;');
    expect(diff.diff).toContain('+  color: black;');
    // The unchanged remainder of the file must not be reported as added lines.
    expect(diff.diff).not.toContain('+/* header comment */');
    expect(diff.diff).not.toContain('+/* footer */');
  });

  it('renders one clean LCS hunk per multi_edit chunk and sums exact counts', async () => {
    const event = makeEvent({
      id: 'ev_multi',
      toolName: 'multi_edit',
      filePath: 'src/app.ts',
      detail: detailFor({
        path: 'src/app.ts',
        edits: [
          { old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 10;\nconst b = 2;' },
          { old_string: 'run();\nstop();', new_string: 'start();\nstop();' },
        ],
      }),
    });

    const diff = await getFileDiff(cwd, 'src/app.ts', { event });

    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(2);
    expect((diff.diff.match(/^@@ /gm) ?? []).length).toBe(2);
    expect(diff.diff.match(/^--- a\/src\/app\.ts$/gm)).toHaveLength(1);
    expect(diff.diff).toContain('-const a = 1;');
    expect(diff.diff).toContain('+const a = 10;');
    expect(diff.diff).toContain('-run();');
    expect(diff.diff).toContain('+start();');
  });

  it('normalizes and counts an apply_patch payload from tool arguments', async () => {
    const patch = ['@@ -1,3 +1,3 @@', ' alpha', '-beta', '+BETA', ' gamma'].join('\n');
    const event = makeEvent({
      id: 'ev_patch',
      toolName: 'apply_patch',
      filePath: 'src/app.ts',
      detail: detailFor({ path: 'src/app.ts', patch }),
    });

    const diff = await getFileDiff(cwd, 'src/app.ts', { event });

    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.status).toBe('modified');
    expect(diff.diff).toContain('--- a/src/app.ts');
    expect(diff.diff).toContain('+++ b/src/app.ts');
    expect(diff.diff).toContain('-beta');
    expect(diff.diff).toContain('+BETA');
  });

  it('builds an added-file diff for a write tool event', async () => {
    const event = makeEvent({
      id: 'ev_write',
      toolName: 'write',
      filePath: 'src/new.ts',
      detail: detailFor({
        path: 'src/new.ts',
        content: 'export const x = 1;\nexport const y = 2;',
      }),
    });

    const diff = await getFileDiff(cwd, 'src/new.ts', { event });

    expect(diff.status).toBe('added');
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(0);
    expect(diff.diff).toContain('new file mode 100644');
    expect(diff.diff).toContain('@@ -0,0 +1,2 @@');
    expect(diff.diff).toContain('+export const x = 1;');
  });

  it('combines fallbackEvents when no eventId is supplied', async () => {
    fs.writeFileSync(
      path.join(cwd, 'src/lib.ts'),
      'UNRELATED WHOLE FILE CONTENT\n'.repeat(40),
      'utf8',
    );

    const first = makeEvent({
      id: 'ev_fallback_a',
      toolName: 'edit',
      filePath: 'src/lib.ts',
      detail: detailFor({ path: 'src/lib.ts', old_string: 'alpha\nbeta', new_string: 'alpha\nBETA' }),
    });
    const second = makeEvent({
      id: 'ev_fallback_b',
      toolName: 'edit',
      filePath: 'src/lib.ts',
      detail: detailFor({ path: 'src/lib.ts', old_string: 'x\ny', new_string: 'X\nY' }),
    });

    const diff = await getFileDiff(cwd, 'src/lib.ts', { fallbackEvents: [first, second] });

    expect(diff.additions).toBe(3);
    expect(diff.deletions).toBe(3);
    expect((diff.diff.match(/^@@ /gm) ?? []).length).toBe(2);
    expect(diff.diff.match(/^--- a\/src\/lib\.ts$/gm)).toHaveLength(1);
    expect(diff.diff).not.toContain('UNRELATED WHOLE FILE CONTENT');
  });

  it('returns an empty diff for a non-git file with no recorded edit events', async () => {
    fs.writeFileSync(path.join(cwd, 'notes.txt'), 'line one\nline two\nline three\n', 'utf8');

    const diff = await getFileDiff(cwd, 'notes.txt');

    expect(diff.additions).toBe(0);
    expect(diff.deletions).toBe(0);
    expect(diff.diff).toBe('');
  });

  it('extracts only the target file hunks from a multi-file apply_patch event', async () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@',
      '-alphaOld',
      '+alphaNew',
      '*** Update File: src/b.ts',
      '@@',
      '-betaOld',
      '+betaNew',
      '*** End Patch',
    ].join('\n');
    const event = makeEvent({
      id: 'ev_multi_patch',
      toolName: 'apply_patch',
      filePath: 'src/a.ts',
      changedFiles: [
        { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 },
        { path: 'src/b.ts', status: 'modified', additions: 1, deletions: 1 },
      ],
      detail: detailFor({ input: patch }),
    });

    const diffB = await getFileDiff(cwd, 'src/b.ts', { event });
    expect(diffB.additions).toBe(1);
    expect(diffB.deletions).toBe(1);
    expect(diffB.diff).toContain('-betaOld');
    expect(diffB.diff).toContain('+betaNew');
    expect(diffB.diff).not.toContain('alphaOld');
    expect(diffB.diff).not.toContain('alphaNew');

    const builtA = buildUnifiedDiffFromEditEvent('src/a.ts', event, cwd);
    expect(builtA?.diff).toContain('-alphaOld');
    expect(builtA?.diff).not.toContain('betaOld');
  });

  it('preserves summed per-file additions and deletions from editedFileSummaries in non-git workspaces', async () => {
    fs.writeFileSync(path.join(cwd, 'src', 'sum.ts'), 'export const x = 1;\n', 'utf8');
    const files = await computeChangedFiles(
      cwd,
      { isGitRepo: false, preExistingDirty: new Set() },
      ['src/sum.ts'],
      [{ path: 'src/sum.ts', status: 'modified', additions: 7, deletions: 3 }],
    );
    expect(files).toEqual([
      { path: 'src/sum.ts', status: 'modified', additions: 7, deletions: 3 },
    ]);
  });

  it('matches files listed in event.changedFiles even when event.filePath points elsewhere', async () => {
    const event = makeEvent({
      filePath: 'src/first.ts',
      changedFiles: [
        { path: 'src/first.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 'src/second.ts', status: 'modified', additions: 2, deletions: 1 },
      ],
    });
    expect(eventMatchesFile(cwd, event, 'src/second.ts')).toBe(true);
    expect(eventMatchesFile(cwd, event, 'src/first.ts')).toBe(true);
    expect(eventMatchesFile(cwd, event, 'src/other.ts')).toBe(false);

    const patch = [
      '*** Begin Patch',
      '*** Update File: src/one.ts',
      '@@',
      '-one',
      '+ONE',
      '*** Update File: src/two.ts',
      '@@',
      '-two',
      '+TWO',
      '*** End Patch',
    ].join('\n');
    const patchEvent = makeEvent({
      id: 'ev_secondary',
      toolName: 'apply_patch',
      filePath: 'src/one.ts',
      changedFiles: [
        { path: 'src/one.ts', status: 'modified', additions: 1, deletions: 1 },
        { path: 'src/two.ts', status: 'modified', additions: 1, deletions: 1 },
      ],
      detail: detailFor({ input: patch }),
    });
    const diff = await getFileDiff(cwd, 'src/two.ts', { fallbackEvents: [patchEvent] });
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.diff).toContain('-two');
    expect(diff.diff).toContain('+TWO');
    expect(diff.diff).not.toContain('one');
  });
});
