#!/usr/bin/env node
/**
 * Bump the workspace SemVer in lockstep across every manifest.
 *
 * Usage:
 *   node scripts/bump-version.mjs <patch|minor|major|X.Y.Z> [--dry-run]
 *
 * The current version is read from packages/agy-plugin/plugin.json, then the
 * same `version` field is written to all workspace manifests with 2-space JSON
 * indentation and a trailing newline.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFESTS = [
  'package.json',
  'packages/shared/package.json',
  'packages/agy-dsh-mcp/package.json',
  'packages/agy-dsh-app-ui/package.json',
  'packages/agy-plugin/package.json',
  'packages/agy-plugin/plugin.json',
  'packages/agy-plugin/sidecars/dsh_board/package.json',
  'packages/dsh-collab-board/package.json',
];
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const USAGE = 'Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z> [--dry-run]';

const log = (message) => console.log(`[bump-version] ${message}`);
const fail = (message) => {
  console.error(`[bump-version] ERROR: ${message}`);
  process.exit(1);
};

const dryRun = process.argv.includes('--dry-run');
const args = process.argv.slice(2).filter((arg) => arg !== '--dry-run');
if (args.length !== 1) {
  console.error(USAGE);
  process.exit(1);
}
const requested = args[0];

let current;
try {
  current = JSON.parse(fs.readFileSync(path.join(root, 'packages/agy-plugin/plugin.json'), 'utf8')).version;
} catch (error) {
  fail(`cannot read packages/agy-plugin/plugin.json: ${error.message}`);
}
const currentMatch = typeof current === 'string' ? SEMVER.exec(current) : null;
if (!currentMatch) fail(`invalid current version "${current}" in packages/agy-plugin/plugin.json`);

const [major, minor, patch] = currentMatch.slice(1).map(Number);
let next;
if (requested === 'patch') next = `${major}.${minor}.${patch + 1}`;
else if (requested === 'minor') next = `${major}.${minor + 1}.0`;
else if (requested === 'major') next = `${major + 1}.0.0`;
else {
  if (!SEMVER.test(requested)) {
    console.error(`[bump-version] ERROR: invalid version "${requested}"\n${USAGE}`);
    process.exit(1);
  }
  next = requested;
}

const manifests = MANIFESTS.map((relativePath) => {
  const file = path.join(root, relativePath);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`cannot read ${relativePath}: ${error.message}`);
  }
  if (typeof data.version !== 'string' || !SEMVER.test(data.version)) {
    fail(`missing or invalid version in ${relativePath}`);
  }
  return { file, relativePath, data, version: data.version };
});

log(`${dryRun ? '(dry-run) ' : ''}${current} -> ${next}`);
if (dryRun) {
  for (const manifest of manifests) {
    console.log(`  ${manifest.relativePath} (${manifest.version} -> ${next})`);
  }
  log(`(dry-run) would update ${manifests.length} manifests`);
} else {
  for (const manifest of manifests) {
    manifest.data.version = next;
    fs.writeFileSync(manifest.file, `${JSON.stringify(manifest.data, null, 2)}\n`, 'utf8');
  }
  log(`updated ${manifests.length} manifests`);
}
