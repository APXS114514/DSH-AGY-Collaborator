import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultCollabHome } from '../src/paths.js';
import { locateDshPackageRoot } from '../src/dsh-locate.js';
import { DshDesktopIncompleteError, resolveDshRuntime } from '../src/dsh-runtime.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('DSH launch selection', () => {
  const origExecPath = process.execPath;
  afterEach(() => {
    Object.defineProperty(process, 'execPath', { value: origExecPath, configurable: true, writable: true });
  });

  function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh 安装 & '));
    tmpDirs.push(root);
    const fakeExecPath = path.join(root, 'fake-node', 'bin', path.basename(origExecPath));
    Object.defineProperty(process, 'execPath', { value: fakeExecPath, configurable: true, writable: true });
    const pkg = path.join(root, 'node_modules', '@deepseek-ai', 'dsh');
    const bin = path.join(pkg, 'lib', 'bin.js');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, '');
    return { root, pkg, bin };
  }

  it('keeps npm CLI arguments and respects custom SDK commands without adding another profile', () => {
    const { root, pkg, bin } = fixture();
    const patch = path.join(root, 'agent team.yml');
    const env = { PATH: root, AGY_DSH_ROOT: pkg };
    expect(resolveDshRuntime({ env, patchPaths: [patch] })).toEqual({
      source: 'npm', command: process.execPath, args: [bin, '--profile', 'sdk', '--patch', patch], env: {},
    });
    const custom = { ...env, AGY_DSH_SDK_COMMAND: JSON.stringify(['runner', '--profile', 'sdk']) };
    expect(resolveDshRuntime({ env: custom, patchPaths: [patch] })).toEqual({
      source: 'custom', command: 'runner', args: ['--profile', 'sdk', '--patch', patch], env: {},
    });
    expect(resolveDshRuntime({ env: custom, profile: 'web' }).args).toEqual([bin, '--profile', 'web']);
    expect(() => resolveDshRuntime({ env: { AGY_DSH_SDK_COMMAND: '[]' } })).toThrow(/AGY_DSH_SDK_COMMAND/);
  });

  it.runIf(process.platform === 'win32')('uses Desktop without PATH, preserves patches and prefers compatible npm', () => {
    const { root, pkg } = fixture();
    const desktop = path.join(root, 'Programs', 'DeepSeek Harness');
    const cliDir = path.join(desktop, 'resources', 'runtime', 'cli', 'bin');
    fs.mkdirSync(cliDir, { recursive: true });
    const exe = path.join(desktop, 'DeepSeek Harness.exe');
    const archive = path.join(desktop, 'resources', 'app.asar');
    for (const file of [exe, archive, path.join(cliDir, 'dsh.cmd')]) fs.writeFileSync(file, '');
    const env = { LOCALAPPDATA: root, PATH: '' };
    const patch = path.join(root, 'board.yml');
    const original = process.env.ELECTRON_RUN_AS_NODE;
    const runtime = resolveDshRuntime({ env, patchPaths: [patch] });
    expect(runtime).toEqual({
      source: 'desktop', command: exe, env: { ELECTRON_RUN_AS_NODE: '1' },
      args: ['--expose-internals', path.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'),
        '--profile', 'sdk', '--patch', patch],
    });
    expect(process.env.ELECTRON_RUN_AS_NODE).toBe(original);
    expect(resolveDshRuntime({ env: { PATH: cliDir } }).command).toBe(exe);
    env.PATH = root;
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ engines: { node: '>=18.0.0' } }));
    expect(resolveDshRuntime({ env }).source).toBe('npm');
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ engines: { node: '^98.0.0 || >=99.0.0' } }));
    expect(resolveDshRuntime({ env }).source).toBe('desktop');
    expect(resolveDshRuntime({ env: { ...env, AGY_DSH_ROOT: pkg } }).source).toBe('npm');
  });

  it.runIf(process.platform === 'win32')('checks the CLI in directory-like ASARs and skips incomplete Desktop installs', () => {
    const { root, pkg } = fixture();
    const desktop = path.join(root, 'Programs', 'DeepSeek Harness');
    const resources = path.join(desktop, 'resources');
    const launcher = path.join(resources, 'runtime', 'cli', 'bin', 'dsh.cmd');
    const cli = path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
    fs.mkdirSync(path.dirname(launcher), { recursive: true });
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(path.join(desktop, 'DeepSeek Harness.exe'), '');
    fs.writeFileSync(launcher, '');
    const env = { LOCALAPPDATA: root, PATH: '' };
    expect(() => resolveDshRuntime({ env })).toThrow(DshDesktopIncompleteError);
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ engines: { node: '>=99.0.0' } }));
    expect(resolveDshRuntime({ env: { ...env, PATH: root } }).source).toBe('npm');
    const native = path.join(root, 'bin', 'dsh.exe');
    fs.mkdirSync(path.dirname(native));
    fs.writeFileSync(native, '');
    expect(resolveDshRuntime({ env: { ...env, PATH: path.dirname(native) } }).command).toBe(native);
    fs.writeFileSync(cli, '');
    expect(resolveDshRuntime({ env })).toMatchObject({
      source: 'desktop', args: ['--expose-internals', cli, '--profile', 'sdk'], env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ engines: { node: '>=18.0.0' } }));
    expect(resolveDshRuntime({ env: { ...env, PATH: root } }).source).toBe('npm');
  });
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
