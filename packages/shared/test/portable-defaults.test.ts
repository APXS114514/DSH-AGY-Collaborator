import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultCollabHome } from '../src/paths.js';
import { locateDshPackageRoot } from '../src/dsh-locate.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('portable defaults', () => {
  it('defaults to ~/.dsh-agy-collab across all platforms', () => {
    const expected = path.resolve(os.homedir(), '.dsh-agy-collab');
    expect(defaultCollabHome('win32')).toBe(expected);
    expect(defaultCollabHome('darwin')).toBe(expected);
    expect(defaultCollabHome('linux')).toBe(expected);
  });

  it('locates a DSH install via AGY_DSH_ROOT and via PATH shims', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-locate-'));
    tmpDirs.push(root);
    const pkg = path.join(root, 'prefix', 'node_modules', '@deepseek-ai', 'dsh');
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'lib', 'bin.js'), '');

    expect(locateDshPackageRoot({ AGY_DSH_ROOT: pkg, PATH: '' } as NodeJS.ProcessEnv)).toBe(pkg);
    expect(locateDshPackageRoot({ PATH: path.join(root, 'prefix') } as NodeJS.ProcessEnv)).toBe(pkg);
  });
});
