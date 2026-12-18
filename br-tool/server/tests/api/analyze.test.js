import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';

const realServices = fileURLToPath(new URL('../../../../services/', import.meta.url));
let tmp;
let servicesDir;
let app;
const saved = [];
let runs = [];
const experimentStore = {
  list: async () => runs,
  samples: async (id) => runs.find((r) => r._id === id).samples,
};
const store = {
  save: async (doc) => {
    saved.push(doc);
    return doc;
  },
  latest: async () => saved.at(-1) ?? null,
};

// Copy only index.js and manifest.json of each service: all the analyzer reads.
before(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'chaosgraph-analyze-'));
  servicesDir = path.join(tmp, 'services');
  for (const d of readdirSync(realServices, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    mkdirSync(path.join(servicesDir, d.name), { recursive: true });
    for (const f of ['index.js', 'manifest.json']) {
      cpSync(path.join(realServices, d.name, f), path.join(servicesDir, d.name, f));
    }
  }
  app = createApp(loadConfig({ NODE_ENV: 'test', PORT: '0', SERVICES_PATH: servicesDir }), { snapshotStore: store, experimentStore });
});
after(() => rmSync(tmp, { recursive: true, force: true }));

test('GET /graph is a JSON 404 before any analysis', async () => {
  const res = await request(app).get('/api/graph');
  assert.equal(res.status, 404);
  assert.match(res.body.error.message, /POST \/analyze/);
});

test('shop as shipped: no cycles, no drift', async () => {
  const res = await request(app).post('/api/analyze');
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.cycles, []);
  assert.deepEqual(res.body.drift, []);
  assert.ok(res.body.edges.some((e) => e.source === 'code'));
  assert.ok(res.body.edges.some((e) => e.source === 'manifest'));
  assert.ok(res.body.createdAt);
});

test('callService("recommender") added to cache: error cycle and undeclared drift; removing it clears both', async () => {
  const file = path.join(servicesDir, 'cache', 'index.js');
  const original = readFileSync(file, 'utf8');
  writeFileSync(file, `${original}\nasync function badFixture(callService) { await callService("recommender", "/x"); }\n`);
  try {
    const bad = await request(app).post('/api/analyze');
    assert.equal(bad.status, 201);
    assert.deepEqual(bad.body.cycles, [{ path: ['cache', 'recommender', 'cache'], severity: 'error' }]);
    assert.deepEqual(bad.body.drift, [{ kind: 'undeclared', from: 'cache', to: 'recommender' }]);

    const got = await request(app).get('/api/graph');
    assert.equal(got.status, 200);
    assert.deepEqual(got.body, bad.body);
  } finally {
    writeFileSync(file, original);
  }
  const clean = await request(app).post('/api/analyze');
  assert.deepEqual(clean.body.cycles, []);
  assert.deepEqual(clean.body.drift, []);
});

test('POST /analyze rejects a request body', async () => {
  const res = await request(app).post('/api/analyze').send({ x: 1 });
  assert.equal(res.status, 400);
  assert.ok(res.body.error.message);
});

test('a completed kill experiment yields observed edges and type-mismatch drift', async () => {
  const sample = (phase, service, state) => ({ phase, service, state });
  const samples = [
    ...['browse', 'recommender', 'cache'].map((s) => sample('BASELINE', s, 'HEALTHY')),
    sample('HOLD', 'cache', 'DOWN'),
    sample('HOLD', 'recommender', 'HEALTHY'), // declared hard, survived the kill
    sample('HOLD', 'browse', 'DEGRADED'),
  ];
  const run = { _id: 'k1', target: 'cache', faultType: 'kill', status: 'completed', samples };
  runs = [run, { ...run, _id: 'k2', status: 'aborted' }, { ...run, _id: 'k3', faultType: 'overload' }];
  try {
    const res = await request(app).post('/api/analyze');
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.edges.filter((e) => e.source === 'observed'), [
      { from: 'browse', to: 'cache', type: 'soft', source: 'observed' },
      { from: 'recommender', to: 'cache', type: 'soft', source: 'observed' },
    ]);
    assert.deepEqual(res.body.drift, [
      { kind: 'type-mismatch', from: 'recommender', to: 'cache', declared: 'hard', observed: 'soft' },
    ]);
    assert.deepEqual(res.body.cycles, []);
  } finally {
    runs = [];
  }
});
