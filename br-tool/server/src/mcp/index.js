// stdio entry point. stdout carries the MCP protocol only; anything else goes to stderr.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './server.js';

const servicesDir = process.env.SERVICES_PATH?.trim()
  ? path.resolve(process.env.SERVICES_PATH.trim())
  : fileURLToPath(new URL('../../../../services/', import.meta.url));
const apiBase = process.env.BR_URL?.trim() || 'http://127.0.0.1:4100';

try {
  await createMcpServer({ servicesDir, apiBase }).connect(new StdioServerTransport());
} catch (err) {
  console.error(`chaosgraph MCP server failed to start: ${err.message}`);
  process.exit(1);
}
