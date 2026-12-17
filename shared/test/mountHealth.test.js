import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { computeState, softDependencies, mountHealth, createRecorder } from '@chaosgraph/shared/health.js';

// Throwaway stub services on ephemeral ports. The real shop is never started.
const servers = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
});

function fakeClock(start = 0) {
  let t = start;
  return { now: () => t, advance: (d) => (t += d) };
}

const manifestWith = (dependsOn = []) => ({ name: 'stub', port: 4999, dependsOn, groups: [] });

async function startStub({ manifest = manifestWith(), depStats = {}, clock = fakeClock(), inbound } = {}) {
  const app = express();
  const mounted = mountHealth(app, {
    manifest,
    dependencyStats: () => depStats,
    now: clock.now,
    ...(inbound ? { inbound } : {}),
  });
  let n = 0;
  app.get('/flaky', (req, res) => {
    n += 1;
    res.status(n % 2 === 0 ? 500 : 200).json({ n });
  });
  app.get('/ok', (req, res) => res.json({ ok: true }));
  app.get('/missing', (req, res) => res.status(404).json({ error: 'nope' }));
  app.get('/slow', (req, res) => {
    clock.advance(600);
    res.json({ slow: true });
  });
  app.get('/chaos', (req, res) => res.json({ chaos: true }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => {
    const r = await fetch(base + path);
    return { status: r.status, body: await r.json() };
  };
  return { get, mounted, clock };
}

// A request's 'finish' event can land just after the client has its response, so poll briefly.
async function health(stub, expectCount) {
  for (let i = 0; i < 50; i++) {
    const { body } = await stub.get('/health');
    if (expectCount === undefined || stub.mounted.inbound.stats().count >= expectCount) return body;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('inbound recorder never reached expected count');
}

test('route failing half the time: errorRate 0.5 and state DOWN after 20 requests', async () => {
  const stub = await startStub();
  for (let i = 0; i < 20; i++) await stub.get('/flaky');
  const h = await health(stub, 20);
  assert.equal(h.errorRate, 0.5);
  assert.equal(h.state, 'DOWN');
  assert.equal(h.service, 'stub');
});

test('soft dependency failing every call: own errorRate 0 but state DEGRADED', async () => {
  const stub = await startStub({
    manifest: manifestWith([{ service: 'cache', type: 'soft' }]),
    depStats: { cache: { ok: false, errorRate: 1, count: 10, p95Ms: 3 } },
  });
  for (let i = 0; i < 5; i++) await stub.get('/ok');
  const h = await health(stub, 5);
  assert.equal(h.errorRate, 0);
  assert.equal(h.state, 'DEGRADED');
  assert.deepEqual(h.deps, { cache: { ok: false, errorRate: 1 } });
});

test('same failing dependency declared hard does not change own state', async () => {
  const stub = await startStub({
    manifest: manifestWith([{ service: 'db', type: 'hard' }]),
    depStats: { db: { ok: false, errorRate: 1, count: 10, p95Ms: 3 } },
  });
  await stub.get('/ok');
  const h = await health(stub, 1);
  assert.equal(h.errorRate, 0);
  assert.equal(h.state, 'HEALTHY');
});

test('a dependency absent from the manifest never affects state', async () => {
  const stub = await startStub({ depStats: { stranger: { ok: false, errorRate: 1, count: 3, p95Ms: 1 } } });
  await stub.get('/ok');
  const h = await health(stub, 1);
  assert.equal(h.state, 'HEALTHY');
});

test('calls to /health and /chaos never change errorRate or recorder contents', async () => {
  const stub = await startStub();
  for (let i = 0; i < 4; i++) await stub.get('/flaky'); // 2 ok, 2 failures
  await health(stub, 4);
  const before = stub.mounted.inbound.stats();
  const sizeBefore = stub.mounted.inbound.size();
  for (let i = 0; i < 50; i++) await stub.get('/health');
  for (let i = 0; i < 5; i++) await stub.get('/chaos');
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(stub.mounted.inbound.stats(), before);
  assert.equal(stub.mounted.inbound.size(), sizeBefore);
  assert.equal(before.errorRate, 0.5);
});

test('4xx responses count as successes', async () => {
  const stub = await startStub();
  for (let i = 0; i < 10; i++) await stub.get('/missing');
  const h = await health(stub, 10);
  assert.equal(h.errorRate, 0);
  assert.equal(h.state, 'HEALTHY');
});

test('response has exactly the documented shape', async () => {
  const stub = await startStub({
    manifest: manifestWith([{ service: 'cache', type: 'soft' }]),
    depStats: { cache: { ok: true, errorRate: 0, count: 4, p95Ms: 2 } },
  });
  const { status, body } = await stub.get('/health');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['deps', 'errorRate', 'p95Ms', 'service', 'state']);
  assert.deepEqual(body.deps, { cache: { ok: true, errorRate: 0 } });
});

test('empty window: errorRate 0, p95Ms 0, HEALTHY', async () => {
  const stub = await startStub();
  const { body } = await stub.get('/health');
  assert.equal(body.errorRate, 0);
  assert.equal(body.p95Ms, 0);
  assert.equal(body.state, 'HEALTHY');
});

test('slow route: p95Ms at least 500 gives DEGRADED', async () => {
  const stub = await startStub();
  for (let i = 0; i < 5; i++) await stub.get('/slow');
  const h = await health(stub, 5);
  assert.equal(h.errorRate, 0);
  assert.ok(h.p95Ms >= 500);
  assert.equal(h.state, 'DEGRADED');
});

test('an injected inbound recorder is the one used', async () => {
  const clock = fakeClock();
  const inbound = createRecorder({ now: clock.now });
  const stub = await startStub({ clock, inbound });
  assert.equal(stub.mounted.inbound, inbound);
  await stub.get('/ok');
  await health(stub, 1);
  assert.equal(inbound.stats().count, 1);
});

test('computeState threshold boundaries', () => {
  const base = { errorRate: 0, p95Ms: 0, deps: {}, softDeps: new Set() };
  assert.equal(computeState({ ...base, errorRate: 0.5 }), 'DOWN');
  assert.equal(computeState({ ...base, errorRate: 0.49 }), 'DEGRADED');
  assert.equal(computeState({ ...base, errorRate: 0.05 }), 'DEGRADED');
  assert.equal(computeState({ ...base, errorRate: 0.0499 }), 'HEALTHY');
  assert.equal(computeState({ ...base, p95Ms: 500 }), 'DEGRADED');
  assert.equal(computeState({ ...base, p95Ms: 499 }), 'HEALTHY');
  const soft = new Set(['cache']);
  assert.equal(computeState({ ...base, softDeps: soft, deps: { cache: { errorRate: 0.5 } } }), 'DEGRADED');
  assert.equal(computeState({ ...base, softDeps: soft, deps: { cache: { errorRate: 0.49 } } }), 'HEALTHY');
  assert.equal(computeState({ ...base, errorRate: 0.6, softDeps: soft, deps: { cache: { errorRate: 1 } } }), 'DOWN');
});

test('computeState rejects bad input', () => {
  assert.throws(() => computeState({ errorRate: NaN, p95Ms: 0, deps: {}, softDeps: new Set() }), TypeError);
  assert.throws(() => computeState({ errorRate: 0, p95Ms: 0, deps: null, softDeps: new Set() }), TypeError);
});

test('softDependencies returns only the soft names and validates the manifest', () => {
  const m = manifestWith([
    { service: 'db', type: 'hard' },
    { service: 'cache', type: 'soft' },
  ]);
  assert.deepEqual([...softDependencies(m)], ['cache']);
  assert.throws(() => softDependencies(manifestWith([{ service: 'x', type: 'maybe' }])), TypeError);
  assert.throws(() => softDependencies({ name: 'x' }), TypeError);
  assert.throws(() => softDependencies(null), TypeError);
});

test('mountHealth validates its arguments at mount time', () => {
  const ok = { manifest: manifestWith(), dependencyStats: () => ({}) };
  assert.throws(() => mountHealth(express(), { ...ok, manifest: undefined }), TypeError);
  assert.throws(() => mountHealth(express(), { ...ok, dependencyStats: undefined }), TypeError);
  assert.throws(() => mountHealth(express(), { ...ok, manifest: manifestWith([{ service: 'x', type: 'maybe' }]) }), TypeError);
  assert.throws(() => mountHealth({}, ok), TypeError);
  assert.throws(() => mountHealth(express(), { ...ok, inbound: {} }), TypeError);
});
