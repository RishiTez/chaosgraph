import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FAULT_NAMES } from '../core/faultNames.js';
import { createToolHandlers } from './tools.js';

const serviceName = z.string().min(1).describe('Service name, as listed by get_dependency_graph');

const fault = z.strictObject({
  service: serviceName,
  type: z.enum(Object.keys(FAULT_NAMES)),
  intensity: z
    .number()
    .min(0)
    .optional()
    .describe(
      'fault-injection and packet-loss: probability 0..1. overload: load multiplier (about 1.7 or more degrades). ' +
        'Required for overload. Ignored for kill. Default 0.5 for fault-injection and packet-loss.',
    ),
});

// name -> {title, description, input (zod shape), local (reads only this machine's disk)}
const TOOLS = {
  get_dependency_graph: {
    title: 'Dependency graph',
    description:
      'Start here to learn the system: all services, dependency edges (A -> B means A depends on B), hard/soft type, ' +
      'whether each edge is in code and/or manifest, redundancy groups and evaluation order.',
    input: {},
    local: true,
  },
  check_graph: {
    title: 'Check cycles and drift',
    description:
      'Use to audit the architecture: dependency cycles with severity, drift between code and manifests, scanner ' +
      'warnings, and whether a hard cycle currently blocks experiments.',
    input: {},
    local: true,
  },
  inspect_service: {
    title: 'Inspect one service',
    description:
      'Use for questions about one service: its direct dependencies and dependents, group membership, and blast ' +
      'radius (every service that can reach it, directly or transitively).',
    input: { service: serviceName },
    local: true,
  },
  predict_failure: {
    title: 'Predict a failure',
    description:
      'Use for "what breaks if X fails?". Predicts the state of every service under one or more simultaneous faults. ' +
      'This is a static prediction; nothing is injected.',
    input: { faults: z.array(fault).min(1).describe('Simultaneous faults, at most one per service') },
    local: true,
  },
  rank_critical_services: {
    title: 'Rank critical services',
    description:
      'Use for "which service matters most?". Predicts the effect of killing each service and sorts worst first.',
    input: {},
    local: true,
  },
  list_experiments: {
    title: 'List experiments',
    description:
      'Lists past chaos experiments, newest first, to find an id for get_experiment. Needs the BR tool running.',
    input: { limit: z.number().int().min(1).max(100).default(10) },
    local: false,
  },
  get_experiment: {
    title: 'Summarize an experiment',
    description:
      'Use for "was the prediction right?": predicted vs observed blast radius, and per affected service the worst ' +
      'state, time to impact and time to recover (seconds, null if it never happened). Needs the BR tool running.',
    input: { id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'id must be 24 hex characters, from list_experiments') },
    local: false,
  },
};

/**
 * Build the read-only MCP server (not yet connected to a transport).
 * In: {servicesDir, apiBase (BR tool origin, without /api), fetchImpl?}.
 */
export function createMcpServer({ servicesDir, apiBase, fetchImpl = globalThis.fetch }) {
  if (typeof servicesDir !== 'string' || servicesDir === '') throw new Error('createMcpServer: servicesDir is required');
  if (!/^https?:\/\//.test(apiBase ?? '')) throw new Error(`createMcpServer: apiBase must be an http(s) URL, got "${apiBase}"`);
  const handlers = createToolHandlers({ servicesDir, apiBase, fetchImpl });
  const server = new McpServer({ name: 'chaosgraph', version: '0.1.0' });

  for (const [name, { title, description, input, local }] of Object.entries(TOOLS)) {
    server.registerTool(
      name,
      {
        title,
        description,
        inputSchema: z.strictObject(input),
        annotations: { readOnlyHint: true, openWorldHint: !local },
      },
      // A thrown Error is turned into an isError result carrying its message by the SDK.
      async (args) => {
        const result = await handlers[name](args);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      },
    );
  }
  return server;
}
