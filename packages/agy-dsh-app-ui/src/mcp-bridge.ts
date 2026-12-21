import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { toFileUri } from './utils';

const PassthroughResultSchema = {
  safeParse: (data: unknown) => ({
    success: true as const,
    data: (data && typeof data === 'object' ? data : {}) as { isError?: boolean },
  }),
};

const MAX_IN_FLIGHT = 3;

export class McpAppBridge {
  public readonly app: App;
  private inFlight = 0;
  private waitInFlight = false;
  private queue: Array<() => void> = [];
  private connected = false;

  constructor() {
    this.app = new App({ name: 'agy-dsh-collab', version: '0.1.0' }, {});
  }

  async connect(handlers: {
    onToolInput?: (args: Record<string, unknown>) => void;
    onToolResult?: (result: { structuredContent?: unknown; isError?: boolean }) => void;
    onToolCancelled?: () => void;
    onHostContext?: (ctx: McpUiHostContext) => void;
  }): Promise<McpUiHostContext | undefined> {
    this.app.ontoolinput = ({ arguments: args }) => {
      handlers.onToolInput?.((args as Record<string, unknown>) ?? {});
    };
    this.app.ontoolresult = (result) => {
      handlers.onToolResult?.(result as { structuredContent?: unknown; isError?: boolean });
    };
    this.app.ontoolcancelled = () => {
      handlers.onToolCancelled?.();
    };
    this.app.onhostcontextchanged = (ctx) => {
      this.applyHostTheme(ctx);
      handlers.onHostContext?.(ctx);
    };

    if (!this.connected) {
      await this.app.connect();
      this.connected = true;
    }
    const ctx = this.app.getHostContext();
    if (ctx) {
      this.applyHostTheme(ctx);
      handlers.onHostContext?.(ctx);
    }
    return ctx;
  }

  applyHostTheme(ctx: McpUiHostContext): void {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  }

  private async runQueued<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inFlight >= MAX_IN_FLIGHT) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.inFlight += 1;
    try {
      return await fn();
    } finally {
      this.inFlight -= 1;
      const next = this.queue.shift();
      next?.();
    }
  }

  private extractResultPayload<T>(
    name: string,
    result: { isError?: boolean; structuredContent?: unknown; content?: Array<{ type: string; text?: string }> },
  ): T {
    if (result.isError) {
      const errText = (result.content ?? [])
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      throw new Error(errText || `Tool ${name} returned error`);
    }
    if (result.structuredContent !== undefined) {
      return result.structuredContent as T;
    }
    const textBlock = (result.content ?? []).find(
      (b): b is { type: 'text'; text: string } => b.type === 'text',
    );
    if (textBlock) {
      return JSON.parse(textBlock.text) as T;
    }
    return {} as T;
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    return this.runQueued(async () => {
      const result = await this.app.callServerTool({ name, arguments: args });
      return this.extractResultPayload<T>(name, result);
    });
  }

  /**
   * Dedicated single-slot long-poll channel (separate from MAX_IN_FLIGHT=3 user action queue
   * so background waiting never blocks UI clicks while keeping total host calls <= 4).
   */
  async callWaitTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T | null> {
    if (this.waitInFlight) return null;
    this.waitInFlight = true;
    try {
      const result = await this.app.callServerTool({ name, arguments: args });
      return this.extractResultPayload<T>(name, result);
    } finally {
      this.waitInFlight = false;
    }
  }

  async openWorkspaceFile(absOrRelPath: string): Promise<{ ok: boolean; note?: string }> {
    const uri = toFileUri(absOrRelPath);
    try {
      const res = (await this.app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        } as never,
        PassthroughResultSchema as never,
      )) as { isError?: boolean };
      if (res?.isError) {
        return { ok: false, note: `Host could not open ${uri} in side pane.` };
      }
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, note: msg.includes('-32601') ? 'fileView not supported on this host.' : msg };
    }
  }
}
