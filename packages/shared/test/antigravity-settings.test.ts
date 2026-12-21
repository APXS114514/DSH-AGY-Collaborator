import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeCollabChangeBus,
  getCollabChangeBus,
  injectHtmlWidthAttr,
  normalizeConversationWidth,
  readAntigravityConversationWidth,
} from '../src/index.js';

describe('Antigravity conversationWidth settings reader & watcher', () => {
  let tempDir: string;
  let cfgPath: string;
  let collabHome: string;
  const origCfgEnv = process.env.AGY_CONFIG_PATH;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-width-test-'));
    cfgPath = path.join(tempDir, 'config.json');
    collabHome = path.join(tempDir, 'collab-home');
    fs.mkdirSync(collabHome, { recursive: true });
    process.env.AGY_CONFIG_PATH = cfgPath;
  });

  afterEach(() => {
    closeCollabChangeBus(collabHome);
    if (origCfgEnv === undefined) {
      delete process.env.AGY_CONFIG_PATH;
    } else {
      process.env.AGY_CONFIG_PATH = origCfgEnv;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('normalizes all Antigravity ConversationWidth enum variants and injects HTML data-width', () => {
    expect(normalizeConversationWidth('CONVERSATION_WIDTH_NARROW')).toBe('narrow');
    expect(normalizeConversationWidth('CONVERSATION_WIDTH_DEFAULT')).toBe('default');
    expect(normalizeConversationWidth('CONVERSATION_WIDTH_WIDE')).toBe('wide');
    expect(normalizeConversationWidth('CONVERSATION_WIDTH_FILL')).toBe('fill');
    expect(normalizeConversationWidth(undefined)).toBe('default');

    expect(injectHtmlWidthAttr('<html lang="en">', 'fill')).toBe('<html lang="en" data-width="fill">');
    expect(injectHtmlWidthAttr('<html lang="en" data-width="narrow">', 'wide')).toBe(
      '<html lang="en" data-width="wide">',
    );
  });

  it('reads config.json with caching and wakes CollabChangeBus on width changes', async () => {
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ userSettings: { conversationWidth: 'CONVERSATION_WIDTH_NARROW' } }),
    );
    expect(readAntigravityConversationWidth()).toBe('narrow');

    const bus = getCollabChangeBus(collabHome);
    const revBefore = bus.getRev();
    const waitPromise = bus.waitForChange(revBefore, 3000);

    setTimeout(() => {
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({ userSettings: { conversationWidth: 'CONVERSATION_WIDTH_FILL' } }),
      );
    }, 60);

    const woken = await waitPromise;
    expect(woken.changed).toBe(true);
    expect(readAntigravityConversationWidth()).toBe('fill');
  });
});
