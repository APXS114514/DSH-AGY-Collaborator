#!/usr/bin/env node
/**
 * Install the built Antigravity plugin from packages/agy-plugin into ~/.gemini/config/plugins/agy-dsh-collab.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, '..', 'packages', 'agy-plugin');
const targetRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-dsh-collab');

const REQUIRED_ENTRIES = ['plugin.json', 'mcp_config.json', 'assets', 'skills', 'agents', 'rules', 'sidecars', 'dist'];
for (const entry of REQUIRED_ENTRIES) {
  if (!fs.existsSync(path.join(srcRoot, entry))) {
    throw new Error(`Missing required plugin entry "${entry}" in ${srcRoot}. Run build first.`);
  }
}

fs.mkdirSync(targetRoot, { recursive: true });

for (const entry of REQUIRED_ENTRIES) {
  fs.cpSync(path.join(srcRoot, entry), path.join(targetRoot, entry), {
    recursive: true,
    force: true,
  });
}

console.log(`[install-agy-plugin] installed to ${targetRoot}`);
