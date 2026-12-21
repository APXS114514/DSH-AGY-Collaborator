import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const libDir = path.join(pkgRoot, 'lib');
fs.mkdirSync(libDir, { recursive: true });

// 1. Host entry (Node ESM, @agy-dsh-collab/shared bundled in so zero external npm deps)
await esbuild.build({
  entryPoints: [path.join(pkgRoot, 'src', 'host', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: path.join(libDir, 'index.js'),
  sourcemap: true,
  external: ['node:*'],
});

// 2. Client entry (Browser lazy CJS wrapped for window.__ModuleLoader__.load)
const clientRes = await esbuild.build({
  entryPoints: [path.join(pkgRoot, 'src', 'client', 'index.tsx')],
  bundle: true,
  write: false,
  platform: 'browser',
  target: 'es2022',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  sourcemap: false,
});

const clientBody = clientRes.outputFiles[0]?.text ?? '';
const wrappedClient = [
  'window.__ModuleLoader__.load({id:"dsh-agy-collab-board",factory:require=>{',
  'var module={exports:{}};var exports=module.exports;',
  'Object.defineProperty(exports,Symbol.toStringTag,{value:"Module"});',
  clientBody,
  'return module.exports}});',
  '',
].join('\n');

fs.writeFileSync(path.join(libDir, 'client.js'), wrappedClient, 'utf8');
console.log('[dsh-collab-board] built lib/index.js and lib/client.js');
