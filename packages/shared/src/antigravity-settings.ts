import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type ConversationWidthMode = 'narrow' | 'default' | 'wide' | 'fill';

interface WidthCacheEntry {
  sig: string;
  value: ConversationWidthMode;
}

const widthCache = new Map<string, WidthCacheEntry>();

/**
 * Resolve Antigravity's `config.json` path (where `userSettings.conversationWidth` is stored).
 */
export function resolveAntigravityConfigPath(overridePath?: string): string {
  const explicit = overridePath?.trim();
  if (explicit) return path.resolve(explicit);

  const envPath = process.env.AGY_CONFIG_PATH?.trim();
  if (envPath) return path.resolve(envPath);

  const appDataDir = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (appDataDir) {
    return path.resolve(appDataDir, '..', 'config', 'config.json');
  }

  return path.join(os.homedir(), '.gemini', 'config', 'config.json');
}

/**
 * Normalize raw `userSettings.conversationWidth` enum/string into a CSS `data-width` token.
 */
export function normalizeConversationWidth(raw: unknown): ConversationWidthMode {
  if (typeof raw !== 'string') return 'default';
  const v = raw.trim().toUpperCase();
  if (v === 'CONVERSATION_WIDTH_NARROW' || v === 'NARROW') return 'narrow';
  if (v === 'CONVERSATION_WIDTH_WIDE' || v === 'WIDE') return 'wide';
  if (v === 'CONVERSATION_WIDTH_FILL' || v === 'FILL') return 'fill';
  return 'default';
}

/**
 * Read `userSettings.conversationWidth` from Antigravity's `config.json` with stat caching.
 */
export function readAntigravityConversationWidth(overridePath?: string): ConversationWidthMode {
  const cfgPath = resolveAntigravityConfigPath(overridePath);
  let sig = 'missing';
  try {
    const st = fs.statSync(cfgPath);
    sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    widthCache.delete(cfgPath);
    return 'default';
  }

  const cached = widthCache.get(cfgPath);
  if (cached && cached.sig === sig) {
    return cached.value;
  }

  let value: ConversationWidthMode = 'default';
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      userSettings?: { conversationWidth?: unknown };
    };
    value = normalizeConversationWidth(parsed?.userSettings?.conversationWidth);
  } catch {
    value = 'default';
  }

  widthCache.set(cfgPath, { sig, value });
  return value;
}

/**
 * Inject or replace `data-width="<mode>"` on the root `<html ...>` opening tag for zero-flicker paint.
 */
export function injectHtmlWidthAttr(html: string, width: ConversationWidthMode): string {
  return html.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
    const cleaned = attrs.replace(/\s+data-width=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<html${cleaned} data-width="${width}">`;
  });
}
