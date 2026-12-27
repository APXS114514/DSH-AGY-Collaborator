#!/usr/bin/env node
/**
 * Install the built Antigravity plugin from packages/agy-plugin into ~/.gemini/config/plugins/agy-dsh-collab.
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installAgyFiles } from './agy-install-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, '..', 'packages', 'agy-plugin');
const targetRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-dsh-collab');

if (process.argv.includes('--uninstall')) {
  throw new Error('Use the release bundle\'s `node install.mjs --uninstall` to uninstall the plugin.');
}
const dryRun = process.argv.includes('--dry-run');
await installAgyFiles(srcRoot, targetRoot, { dryRun, skipVerify: process.argv.includes('--skip-verify') });
console.log(`[install-agy-plugin] ${dryRun ? '(dry-run) install' : 'installed'} to ${targetRoot}`);
