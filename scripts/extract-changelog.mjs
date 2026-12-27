#!/usr/bin/env node
/**
 * Extract release notes for a tag (e.g. `v2.9.6`) from CHANGELOG.md.
 *
 * Usage: node scripts/extract-changelog.mjs <tag> [changelogPath]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawTag = (process.argv[2] ?? '').trim();
if (!rawTag) {
  console.error('Usage: node scripts/extract-changelog.mjs <tag> [changelogPath]');
  process.exit(1);
}

const tag = rawTag.startsWith('v') ? rawTag : `v${rawTag}`;
const version = tag.slice(1);
const changelogPath = path.resolve(process.argv[3] || path.join(repoRoot, 'CHANGELOG.md'));

const installSection = [
  '### Installation',
  '',
  `Download \`agy-dsh-collab-${tag}.zip\`, extract it, and run:`,
  '',
  '- **Windows**: `install.cmd` (Antigravity plugin) or `install-all.cmd` (also installs the DSH Web UI board)',
  '- **macOS / Linux**: `./install.sh` or `./install.sh --all`',
  '',
  'Restart Antigravity (and `dsh web` if installed with `--all`).',
].join('\n');

let body = '';
let fullChangelogUrl = '';

if (fs.existsSync(changelogPath)) {
  const lines = fs.readFileSync(changelogPath, 'utf8').split(/\r?\n/);
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingRe = new RegExp(`^##\\s+\\[${escapedVersion}\\](?:\\s|$)`);
  const nextHeadingRe = /^##\s+\[/;
  const linkDefRe = /^\[([^\]]+)\]:\s*(\S+)\s*$/;

  let inSection = false;
  const collected = [];
  for (const line of lines) {
    const linkMatch = line.match(linkDefRe);
    if (linkMatch) {
      if (linkMatch[1] === version) {
        fullChangelogUrl = linkMatch[2];
      }
      if (inSection) inSection = false;
      continue;
    }
    if (inSection) {
      if (nextHeadingRe.test(line)) {
        inSection = false;
        continue;
      }
      collected.push(line);
      continue;
    }
    if (headingRe.test(line)) {
      inSection = true;
    }
  }

  body = collected.join('\n').trim();
}

const parts = [];
if (body) {
  parts.push(body);
} else {
  parts.push(`Release **${tag}** of **DSH-AGY-Collaborator** (\`agy-dsh-collab\`).`);
}
parts.push(installSection);
if (fullChangelogUrl) {
  parts.push(`**Full Changelog**: ${fullChangelogUrl}`);
}

process.stdout.write(`${parts.join('\n\n')}\n`);
