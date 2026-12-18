import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { FAULT_NAMES } from '../../src/core/faultNames.js';
import { FAULT_TYPES } from '../../src/models/experiment.js';

const realServices = fileURLToPath(new URL('../../../../services/', import.meta.url));
const ID = 'a'.repeat(24);
const at = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const tick = (s, phase, states) =>
  Object.entries(states).map(([service, state]) => ({ service, phase, state, t: at(s) }));

const experiment = {
  _id: ID,
  target: 'db',
  faultType: 'kill',
  intensity: 1,
  status: 'completed',
  phase: 'DONE',
  startedAt: at(0),
  endedAt: at(15),
  predicted: ['cart', 'db'],
  observed: ['browse', 'db'],
  samples: [
    ...tick(0, 'BASELINE', { db: 'HEALTHY', browse: 'HEALTHY' }),
    ...tick(1, 'HOLD', { db: 'DOWN', browse: 'HEALTHY' }),
    ...tick(3, 'HOLD', { db: 'DOWN', browse: 'DEGRADED' }),
    ...tick(10, 'REVERT', { db: 'DOWN', browse: 'DOWN' }),
    ...tick(12, 'RECOVERY', { db: 'HEALTHY', browse: 'DEGRADED' }),
    ...tick(15, 'RECOVERY', { db: 'HEALTHY', browse: 'HEALTHY' }),
  ],
};

let tmp;
let cyclicDir;
const clients = [];
const requested = [];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const fakeFetch = async (url) => {
  requested.push(url);
  if (url.endsWith('/api/experiments')) return json([experiment, { ...experiment, _id: 'b'.repeat(24) }]);
  if (url.endsWith(`/api/experiments/${ID}`)) return json(experiment);
  return json({ error: { message: 'Experiment not found' } }, 404);
};

async function connect(overrides = {}) {
  const server = createMcpServer({ servicesDir: realServices, apiBase: 'http://br.test', fetchImpl: fakeFetch, ...overrides });
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  clients.push(client);
  return client;
}

async function call(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  assert.ok(!res.isError, res.content[0].text);
  assert.deepEqual(JSON.parse(res.content[0].text), res.structuredContent);
  return res.structuredContent;
}

async function fails(client, name, args, pattern) {
  const res = await client.callTool({ name, arguments: args });
  assert.equal(res.isError, true, `${name} ${JSON.stringify(args)} should fail`);
  assert.match(res.content[0].text, pattern);
}

before(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'chaosgraph-mcp-'));
  cyclicDir = path.join(tmp, 'services');
  for (const d of readdirSync(realServices, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    mkdirSync(path.join(cyclicDir, d.name), { recursive: true });
    for (const f of ['index.js', 'manifest.json']) {
      cpSync(path.join(realServices, d.name, f), path.join(cyclicDir, d.name, f));
    }
  }
});
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  rmSync(tmp, { recursive: true, force: true });
});

test('fault names agree with the API model', () => {
  assert.deepEqual(Object.keys(FAULT_NAMES).sort(), [...FAULT_TYPES].sort());
});

test('lists seven read-only tools with closed input schemas', async () => {
  const { tools } = await (await connect()).listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'check_graph', 'get_dependency_graph', 'get_experiment', 'inspect_service',
    'list_experiments', 'predict_failure', 'rank_critical_services',
  ]);
  for (const t of tools) {
    assert.equal(t.annotations.readOnlyHint, true, t.name);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
  }
});

test('get_dependency_graph and check_graph on the shop', async () => {
  const client = await connect();
  const g = await call(client, 'get_dependency_graph');
  assert.equal(g.services.length, 8);
  assert.equal(g.edges.length, 12);
  assert.ok(g.edges.every((e) => e.inCode && e.inManifest));
  assert.deepEqual(g.redundancyGroups, { gateway: [['admin', 'browse', 'cart']] });
  assert.equal(g.evaluationOrder[0], 'db');
  assert.deepEqual(g.warnings, []);
  const c = await call(client, 'check_graph');
  assert.equal(c.blocksExperiments, false);
  assert.deepEqual(c.cycles, []);
  assert.deepEqual(c.drift, []);
});

test('inspect_service', async () => {
  const r = await call(await connect(), 'inspect_service', { service: 'cart' });
  assert.deepEqual(r.dependsOn.map((d) => d.service), ['db', 'payment']);
  assert.deepEqual(r.dependents.map((d) => [d.service, d.type]), [['gateway', 'soft']]);
  assert.deepEqual(r.memberOfGroups, [{ owner: 'gateway', members: ['admin', 'browse', 'cart'] }]);
  assert.deepEqual(r.blastRadius, ['gateway']);
});

test('predict_failure: single, multiple (redundancy group) and default intensity', async () => {
  const client = await connect();
  const db = await call(client, 'predict_failure', { faults: [{ service: 'db', type: 'kill' }] });
  assert.equal(db.affected.length, 8);
  assert.equal(db.undefined, undefined);

  const group = await call(client, 'predict_failure', {
    faults: ['admin', 'browse', 'cart'].map((service) => ({ service, type: 'kill' })),
  });
  assert.equal(group.predicted.find((p) => p.service === 'gateway').state, 'DOWN');

  const soft = await call(client, 'predict_failure', { faults: [{ service: 'recommender', type: 'fault-injection' }] });
  assert.equal(soft.targets[0].intensity, 0.5);
  assert.equal(soft.targets[0].ownState, 'DOWN');
  assert.deepEqual(soft.affected, ['browse', 'recommender']);
});

test('rank_critical_services puts db first', async () => {
  const { ranking } = await call(await connect(), 'rank_critical_services');
  assert.equal(ranking.length, 8);
  assert.equal(ranking[0].service, 'db');
  assert.equal(ranking[0].downCount, 7);
});

test('a cycle is reported, blocks experiments and yields undefined predictions; disk is re-read', async () => {
  const client = await connect({ servicesDir: cyclicDir });
  assert.equal((await call(client, 'check_graph')).blocksExperiments, false);
  const file = path.join(cyclicDir, 'cache', 'index.js');
  const original = readFileSync(file, 'utf8');
  writeFileSync(file, `${original}\nasync function bad(callService) { await callService("recommender", "/x"); }\n`);
  try {
    const check = await call(client, 'check_graph');
    assert.equal(check.blocksExperiments, true);
    assert.deepEqual(check.cycles, [{ path: ['cache', 'recommender', 'cache'], severity: 'error' }]);
    assert.deepEqual(check.drift, [{ kind: 'undeclared', from: 'cache', to: 'recommender' }]);
    const p = await call(client, 'predict_failure', { faults: [{ service: 'db', type: 'kill' }] });
    for (const s of ['browse', 'cache', 'gateway', 'recommender']) assert.ok(p.undefined.includes(s), s);
    assert.match(p.note, /cycle/);
    const rank = await call(client, 'rank_critical_services');
    assert.ok(rank.undefined.includes('cache'));
    const g = await call(client, 'get_dependency_graph');
    assert.ok(g.unordered.includes('cache'));
  } finally {
    writeFileSync(file, original);
  }
});

test('bad input is an actionable isError', async () => {
  const client = await connect();
  const kill = { service: 'db', type: 'kill' };
  await fails(client, 'inspect_service', { service: 'nope' }, /Valid services: admin, browse/);
  await fails(client, 'inspect_service', { service: 'db', extra: 1 }, /extra/);
  await fails(client, 'predict_failure', { faults: [] }, /faults/);
  await fails(client, 'predict_failure', { faults: [kill, kill] }, /more than one/);
  await fails(client, 'predict_failure', { faults: [{ service: 'nope', type: 'kill' }] }, /Valid services/);
  await fails(client, 'predict_failure', { faults: [{ service: 'db', type: 'melt' }] }, /packet-loss/);
  await fails(client, 'predict_failure', { faults: [{ service: 'db', type: 'packet-loss', intensity: 2 }] }, /0\.\.1/);
  await fails(client, 'predict_failure', { faults: [{ service: 'db', type: 'overload', intensity: -1 }] }, /intensity/);
  await fails(client, 'predict_failure', { faults: [{ service: 'db', type: 'overload' }] }, /explicit intensity/);
  await fails(client, 'list_experiments', { limit: 0 }, /limit/);
  const before = requested.length;
  await fails(client, 'get_experiment', { id: '../graph' }, /24 hex/);
  assert.equal(requested.length, before, 'an invalid id must never reach the URL');
  await fails(await connect({ servicesDir: path.join(tmp, 'missing') }), 'check_graph', {}, /Cannot analyze/);
});

test('list_experiments and get_experiment summarize without raw samples', async () => {
  const client = await connect();
  const list = await call(client, 'list_experiments', { limit: 1 });
  assert.equal(list.total, 2);
  assert.equal(list.experiments.length, 1);
  assert.equal(list.experiments[0].samples, undefined);

  const e = await call(client, 'get_experiment', { id: ID });
  assert.equal(e.samples, undefined);
  assert.equal(e.sampleCount, 12);
  assert.deepEqual(e.comparison, { matched: ['db'], unexpected: ['browse'], missed: ['cart'] });
  assert.deepEqual(e.affected, [
    { service: 'browse', worstState: 'DOWN', timeToImpactSec: 2, timeToRecoverSec: 5 },
    { service: 'db', worstState: 'DOWN', timeToImpactSec: 0, timeToRecoverSec: 2 },
  ]);
  assert.equal(e.timeToImpactSec, 0);
  assert.equal(e.timeToRecoverSec, 5);
  await fails(client, 'get_experiment', { id: 'c'.repeat(24) }, /404: Experiment not found/);
});

test('unreachable BR tool explains how to start it; analysis still works', async () => {
  const client = await connect({
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  await fails(client, 'list_experiments', {}, /unreachable.*npm start/);
  await fails(client, 'get_experiment', { id: ID }, /unreachable/);
  await call(client, 'rank_critical_services');
});
