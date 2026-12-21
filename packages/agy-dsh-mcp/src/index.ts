#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { runBoardMcpCli } from './board-mcp-entry.js';
import { createCollabMcpServer } from './server.js';

export { createCollabMcpServer } from './server.js';
export { TaskManager, formatStatusCard, toStructuredTaskView } from './task-manager.js';
export { EventMapper } from './event-mapper.js';
export { ApprovalGateQueue, evaluateApprovalPolicy } from './approval-gate.js';

async function main() {
  if (process.argv.includes('--board-mcp')) {
    await runBoardMcpCli(process.argv.slice(2));
    return;
  }

  const { server, taskManager } = createCollabMcpServer();
  const transport = new StdioServerTransport();

  const shutdown = async () => {
    await taskManager.shutdownAll();
    await server.close().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await server.connect(transport);
}

const isDirectEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith('mcp-server.mjs') ||
    process.argv[1].endsWith('index.ts') ||
    process.argv[1].endsWith('index.js'));

if (isDirectEntry) {
  main().catch((err) => {
    process.stderr.write(`[agy-dsh-mcp] fatal: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
  });
}
