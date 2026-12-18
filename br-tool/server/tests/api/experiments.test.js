import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cpSync, mkdtempSync, rmSync, readdirSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';

// Two stub services, a -> b (hard), served from real manifests in a temp dir. No Mongo.
const graph = { nodes: ['a', 'b'], edges: [{ from: 'a', to: 'b', type: 'hard' }], groups: {} };
const realServices = fileURLToPath(new URL('../../../../services/', import.meta.url));
const faults = { a: null, b: null };
const servers = [];
const ports = {};
let tmp;

function listen(name) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const json = (body) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/chaos' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const body = JSON.parse(raw || '{}');
          faults[name] = body.type ? body : null;
          json({ ok: true });
        });
        return;
      }
      if (req.url === '/health') {
        const down = faults[name] !== null || (name === 'a' && faults.b !== null);
        return json({ service: name, errorRate: down ? 1 : 0, p95Ms: 5, deps: {} });
      }
      return json({});
    });
    server.listen(0, '127.0.0.1', () => {
      servers.push(server);
      resolve(server.address().port);
    });
  });
}

function memoryStore() {
  const docs = new Map();
  const samples = [];
  return {
    create: async (doc) => {
      const created = { _id: `exp-${docs.size + 1}`, ...doc };
      docs.set(created._id, { ...created });
      return created;
    },
    update: async (id, patch) => Object.assign(docs.get(id), patch),
    insertSamples: async (batch) => samples.push(...batch),
    list: async () => [...docs.values()],
    get: async (id) => docs.get(id) ?? null,
    samples: async (id) => samples.filter((s) => s.experimentId === id),
  };
}

const durations = { baseline: 300, hold: 300, recoveryMax: 1500 };
const runOptions = () => ({
  recoveryPollMs: 50,
  pollTimeoutMs: 80,
  targets: [
    { name: 'a', port: ports.a, softDeps: [] },
    { name: 'b', port: ports.b, softDeps: [] },
  ],
  gatewayUrl: `http://127.0.0.1:${ports.a}`,
  analyze: () => ({ graph, cycles: [] }),
});

function makeApp({ extra = {}, servicesPath = tmp, durationsMs = durations } = {}) {
  const config = loadConfig({ NODE_ENV: 'test', PORT: '0', SERVICES_PATH: servicesPath });
  const store = memoryStore();
  const app = createApp(
    { ...config, phaseDurationsMs: durationsMs, pollIntervalMs: 100 },
    { experimentStore: store, runOptions: { ...runOptions(), ...extra } },
  );
  return { app, store };
}

async function waitFor(app, id, status) {
  for (let i = 0; i < 100; i++) {
    const res = await request(app).get(`/api/experiments/${id}`);
    if (res.body.status === status) return res;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`experiment ${id} never reached status ${status}`);
}

before(async () => {
  ports.a = await listen('a');
  ports.b = await listen('b');
  // Copy the real manifests so loadTargets/analysis dirs exist; routes use injected targets/analyze.
  tmp = mkdtempSync(path.join(tmpdir(), 'chaosgraph-exp-'));
  for (const d of readdirSync(realServices, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    mkdirSync(path.join(tmp, d.name), { recursive: true });
    for (const f of ['index.js', 'manifest.json']) cpSync(path.join(realServices, d.name, f), path.join(tmp, d.name, f));
  }
});
after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

const body = { target: 'b', faultType: 'kill', intensity: 1 };

test('start, poll until DONE, fetch with samples, predicted and observed', async () => {
  faults.a = faults.b = null;
  const { app } = makeApp();
  const start = await request(app).post('/api/experiments').send(body);
  assert.equal(start.status, 202);
  assert.ok(start.body.id);

  const done = await waitFor(app, start.body.id, 'completed');
  assert.equal(done.body.phase, 'DONE');
  assert.deepEqual(done.body.predicted, ['a', 'b']);
  assert.deepEqual(done.body.observed, ['a', 'b']);
  assert.ok(done.body.samples.length > 0);
  assert.ok(done.body.samples.some((s) => s.phase === 'HOLD' && s.service === 'b' && s.state === 'DOWN'));

  const list = await request(app).get('/api/experiments');
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 1);
  assert.equal(faults.b, null);

  const missing = await request(app).get('/api/experiments/nope');
  assert.equal(missing.status, 404);
  assert.equal(typeof missing.body.error.message, 'string');
});

test('a second start while one runs gets 409, then a new start is accepted after it ends', async () => {
  faults.a = faults.b = null;
  const { app } = makeApp();
  const first = await request(app).post('/api/experiments').send(body);
  assert.equal(first.status, 202);
  const second = await request(app).post('/api/experiments').send(body);
  assert.equal(second.status, 409);
  assert.match(second.body.error.message, /already running/);
  await waitFor(app, first.body.id, 'completed');
  const third = await request(app).post('/api/experiments').send(body);
  assert.equal(third.status, 202);
  await waitFor(app, third.body.id, 'completed');
});

test('a cyclic manifest gets 409 and starts nothing', async () => {
  faults.a = faults.b = null;
  const dir = mkdtempSync(path.join(tmpdir(), 'chaosgraph-cyc-'));
  try {
    cpSync(tmp, dir, { recursive: true });
    // cache -> recommender (hard) closes a hard cycle with recommender -> cache.
    const file = path.join(dir, 'cache', 'manifest.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    manifest.dependsOn.push({ service: 'recommender', type: 'hard' });
    writeFileSync(file, JSON.stringify(manifest));
    const config = loadConfig({ NODE_ENV: 'test', PORT: '0', SERVICES_PATH: dir });
    const store = memoryStore();
    const app = createApp({ ...config, phaseDurationsMs: durations }, { experimentStore: store });
    const res = await request(app).post('/api/experiments').send({ target: 'db', faultType: 'kill' });
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /cycle/);
    assert.equal((await request(app).get('/api/experiments')).body.length, 0);
    assert.equal(faults.b, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('abort works and the fault is cleared', async () => {
  faults.a = faults.b = null;
  const { app } = makeApp({ durationsMs: { baseline: 200, hold: 10000, recoveryMax: 1500 } });
  const start = await request(app).post('/api/experiments').send(body);
  assert.equal(start.status, 202);
  for (let i = 0; i < 100 && faults.b === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.notEqual(faults.b, null, 'fault must be active before the abort');

  const abort = await request(app).post(`/api/experiments/${start.body.id}/abort`);
  assert.equal(abort.status, 200);
  assert.equal(abort.body.status, 'aborted');
  assert.equal(faults.b, null, 'REVERT must have cleared the fault');

  const again = await request(app).post(`/api/experiments/${start.body.id}/abort`);
  assert.equal(again.status, 409);
  assert.equal((await request(app).post('/api/experiments/nope/abort')).status, 404);
});

test('bad input gets 400 in the common error shape', async () => {
  const { app } = makeApp();
  const cases = [
    {},
    { target: 'zzz', faultType: 'kill' },
    { target: 'b', faultType: 'meteor' },
    { target: 'b', faultType: 'fault-injection', intensity: 7 },
    { target: 'b', faultType: 'kill', intensity: 'high' },
    { target: 'b', faultType: 'kill', intensity: -1 },
    { target: 'b', faultType: 'kill', extra: 1 },
  ];
  for (const c of cases) {
    const res = await request(app).post('/api/experiments').send(c);
    assert.equal(res.status, 400, JSON.stringify(c));
    assert.deepEqual(Object.keys(res.body), ['error']);
    assert.equal(typeof res.body.error.message, 'string');
  }
  const malformed = await request(app).post('/api/experiments').set('content-type', 'application/json').send('{bad');
  assert.equal(malformed.status, 400);
  assert.equal(typeof malformed.body.error.message, 'string');
});

test('GET /experiment-defaults reports the configured defaults and the limits', async () => {
  const { app } = makeApp({ durationsMs: { baseline: 10000, hold: 45000, recoveryMax: 30000 } });
  const res = await request(app).get('/api/experiment-defaults');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.defaults, { baselineSec: 10, holdSec: 45, recoveryMaxSec: 30 });
  assert.deepEqual(res.body.limits.holdSec, { min: 5, max: 600 });
});

test('POST /experiments rejects durations outside the limits or not whole seconds', async () => {
  const { app, store } = makeApp();
  const bad = [
    { baselineSec: 4 }, { baselineSec: 301 }, { holdSec: 601 }, { holdSec: 12.5 },
    { holdSec: '30' }, { recoveryMaxSec: 0 }, { recoveryMaxSec: null },
  ];
  for (const fields of bad) {
    const res = await request(app).post('/api/experiments').send({ target: 'b', faultType: 'kill', ...fields });
    assert.equal(res.status, 400, JSON.stringify(fields));
    assert.match(res.body.error.message, new RegExp(`${Object.keys(fields)[0]} must be a whole number`));
  }
  assert.deepEqual(await store.list(), []);
});

test('chosen durations are used and persisted, the fault TTL outlasts HOLD, and abort still reverts', async () => {
  const { app } = makeApp();
  const start = await request(app).post('/api/experiments').send({ target: 'b', faultType: 'kill', holdSec: 600 });
  assert.equal(start.status, 202);
  for (let i = 0; i < 100 && faults.b === null; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(faults.b.ttlSec, 610);

  const res = await request(app).post(`/api/experiments/${start.body.id}/abort`);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'aborted');
  assert.equal(res.body.ttlSec, 610);
  assert.deepEqual(res.body.durations, { baselineSec: 0.3, holdSec: 600, recoveryMaxSec: 1.5 });
  assert.equal(faults.b, null);
});
