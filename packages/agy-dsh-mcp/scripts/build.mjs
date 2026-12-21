import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.join(pkgRoot, 'dist');
fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(pkgRoot, 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: path.join(distDir, 'mcp-server.mjs'),
  sourcemap: true,
  banner: {
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      'const require = __createRequire(import.meta.url);',
    ].join('\n'),
  },
  external: ['node:*'],
});

await esbuild.build({
  entryPoints: [path.join(pkgRoot, 'src', 'sidecar-main.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: path.join(distDir, 'sidecar-main.mjs'),
  sourcemap: true,
  banner: {
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      'const require = __createRequire(import.meta.url);',
    ].join('\n'),
  },
  external: ['node:*', 'sidecar_sdk'],
});

console.log('[agy-dsh-mcp] built dist/mcp-server.mjs and dist/sidecar-main.mjs');
