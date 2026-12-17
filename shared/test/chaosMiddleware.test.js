import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { execFile } from 'node:child_process';
import { mountHealth } from '@chaosgraph/shared/health.js';
import { createServiceClient } from '@chaosgraph/shared/serviceClient.js';
import { mountChaos, faultHandlers, OVERLOAD_MAX_IN_FLIGHT } from '@chaosgraph/shared/chaosMiddleware.js';

// Throwaway stub services on ephemeral ports. The real shop is never started.
const servers = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
});

function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (d) => (t += d) };
}

const manifest = { name: 'stub', port: 4999, dependsOn: [], groups: [] };

async function startStub({ clock = fakeClock(), random = () => 0.99, handlers } = {}) {
  const app = express();
  // Documented mount order: health first, then chaos, then shop routes.
  mountHealth(app, { manifest, dependencyStats: () => ({}), now: clock.now });
  const chaos = mountChaos(app, { now: clock.now, random, ...(handlers ? { handlers } : {}) });
  app.get('/ok', (req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => {
    const r = await fetch(base + path);
    return { status: r.status, body: await r.json() };
  };
  const post = async (body, { raw = false } = {}) => {
    const init = { method: 'POST' };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = raw ? body : JSON.stringify(body);
    }
    const r = await fetch(`${base}/chaos`, init);
    return { status: r.status, body: await r.json() };
  };
  return { get, post, clock, chaos, base };
}

// --- done-when cases ---

test('fault intensity 1: every normal route returns 500 while active', async () => {
  const stub = await startStub();
  const set = await stub.post({ type: 'fault', intensity: 1, ttlSec: 5 });
  assert.equal(set.status, 200);
  for (let i = 0; i < 10; i++) {
    const r = await stub.get('/ok');
    assert.equal(r.status, 500);
    assert.equal(r.body.error.code, 'CHAOS_FAULT');
  }
});

test('/health answers 200 on every call while the fault is active', async () => {
  const stub = await startStub();
  await stub.post({ type: 'fault', intensity: 1, ttlSec: 5 });
  for (let i = 0; i < 5; i++) {
    await stub.get('/ok');
    const h = await stub.get('/health');
    assert.equal(h.status, 200);
    assert.equal(h.body.service, 'stub');
  }
});

test('service recovers by itself once ttlSec has passed, with no clearing call', async () => {
  const stub = await startStub();
  await stub.post({ type: 'fault', intensity: 1, ttlSec: 5 });
  stub.clock.advance(4_999);
  assert.equal((await stub.get('/ok')).status, 500);
  stub.clock.advance(1);
  assert.equal((await stub.get('/ok')).status, 200);
  assert.equal(stub.chaos.getActive(), null);
});

test('intensity 0 never fails, even when random returns its lowest value', async () => {
  const stub = await startStub({ random: () => 0 });
  const set = await stub.post({ type: 'fault', intensity: 0, ttlSec: 5 });
  assert.equal(set.status, 200);
  for (let i = 0; i < 20; i++) assert.equal((await stub.get('/ok')).status, 200);
});

test('POST /chaos with an empty body clears an active fault immediately', async () => {
  const stub = await startStub();
  await stub.post({ type: 'fault', intensity: 1, ttlSec: 60 });
  assert.equal((await stub.get('/ok')).status, 500);
  const cleared = await stub.post(undefined);
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body, { active: null });
  assert.equal((await stub.get('/ok')).status, 200);
});

test('POST /chaos with {} also clears', async () => {
  const stub = await startStub();
  await stub.post({ type: 'fault', intensity: 1 });
  assert.equal((await stub.post({})).status, 200);
  assert.equal((await stub.get('/ok')).status, 200);
});

test('/chaos is never faulted: a second POST succeeds under an intensity 1 fault', async () => {
  const stub = await startStub();
  await stub.post({ type: 'fault', intensity: 1, ttlSec: 60 });
  const again = await stub.post({ type: 'fault', intensity: 0, ttlSec: 60 });
  assert.equal(again.status, 200);
  assert.equal((await stub.get('/ok')).status, 200);
});

// --- defaults ---

test('default intensity is 0.5: random 0.49 fails, 0.5 passes', async () => {
  let r = 0.49;
  const stub = await startStub({ random: () => r });
  const set = await stub.post({ type: 'fault' });
  assert.equal(set.body.active.intensity, 0.5);
  assert.equal((await stub.get('/ok')).status, 500);
  r = 0.5;
  assert.equal((await stub.get('/ok')).status, 200);
});

test('default ttl is 60 s: alive at 59.9 s, expired at 60 s', async () => {
  const stub = await startStub({ random: () => 0 });
  const start = stub.clock.now();
  const set = await stub.post({ type: 'fault', intensity: 1 });
  assert.equal(set.body.active.expiresAt, start + 60_000);
  stub.clock.advance(59_900);
  assert.equal((await stub.get('/ok')).status, 500);
  stub.clock.advance(100);
  assert.equal((await stub.get('/ok')).status, 200);
});

test('a new POST replaces the active fault', async () => {
  const stub = await startStub();
  await stub.post({ type: 'fault', intensity: 1, ttlSec: 60 });
  await stub.post({ type: 'fault', intensity: 0.25, ttlSec: 10 });
  assert.equal(stub.chaos.getActive().intensity, 0.25);
});

// --- validation ---

const invalid = [
  ['unsupported type', { type: 'packetloss' }, 'UNSUPPORTED_FAULT_TYPE'],
  ['missing type with other keys', { intensity: 1 }, 'UNSUPPORTED_FAULT_TYPE'],
  ['intensity above 1', { type: 'fault', intensity: 1.5 }, 'INVALID_INTENSITY'],
  ['negative intensity', { type: 'fault', intensity: -0.1 }, 'INVALID_INTENSITY'],
  ['string intensity', { type: 'fault', intensity: '1' }, 'INVALID_INTENSITY'],
  ['zero ttl', { type: 'fault', ttlSec: 0 }, 'INVALID_TTL'],
  ['negative ttl', { type: 'fault', ttlSec: -5 }, 'INVALID_TTL'],
  ['non-numeric ttl', { type: 'fault', ttlSec: 'soon' }, 'INVALID_TTL'],
  ['array body', [1, 2], 'INVALID_BODY'],
  ['string body', 'hi', 'INVALID_BODY'],
];
for (const [name, body, code] of invalid) {
  test(`400 ${code} for ${name}, and no fault becomes active`, async () => {
    const stub = await startStub();
    const r = await stub.post(body);
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, code);
    assert.equal(stub.chaos.getActive(), null);
  });
}

test('400 INVALID_BODY for malformed JSON', async () => {
  const stub = await startStub();
  const r = await stub.post('{not json', { raw: true });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'INVALID_BODY');
});

test('a rejected POST leaves the previous fault untouched', async () => {
  const stub = await startStub();
  await stub.post({ type: 'fault', intensity: 1, ttlSec: 60 });
  assert.equal((await stub.post({ type: 'fault', intensity: 7 })).status, 400);
  assert.equal(stub.chaos.getActive().intensity, 1);
});

// --- construction and extensibility ---

test('mountChaos rejects a bad app, clock, random or handlers', () => {
  const app = express();
  assert.throws(() => mountChaos(null), TypeError);
  assert.throws(() => mountChaos({}), TypeError);
  assert.throws(() => mountChaos(app, { now: 5 }), TypeError);
  assert.throws(() => mountChaos(app, { random: 'x' }), TypeError);
  assert.throws(() => mountChaos(app, { handlers: null }), TypeError);
});

test('faultHandlers ships exactly the fault types implemented so far', () => {
  assert.deepEqual(Object.keys(faultHandlers).sort(), ['fault', 'kill', 'overload', 'packetLoss']);
});

test('a new type needs only one registry entry', async () => {
  const handlers = {
    ...faultHandlers,
    teapot: {
      defaultIntensity: 1,
      validateIntensity: (v) => Number.isFinite(v),
      apply: ({ res }) => res.status(418).json({ teapot: true }),
    },
  };
  const stub = await startStub({ handlers });
  assert.equal((await stub.post({ type: 'teapot' })).status, 200);
  assert.equal((await stub.get('/ok')).status, 418);
  assert.equal((await stub.get('/health')).status, 200);
});

// --- kill ---

// Resolves {reset: true} when the connection fails, else {status}.
async function tryGet(stub, path) {
  try {
    const r = await fetch(stub.base + path);
    return { reset: false, status: r.status };
  } catch {
    return { reset: true };
  }
}

test('kill: ordinary requests are reset and /health is unreachable', async () => {
  const stub = await startStub();
  const set = await stub.post({ type: 'kill', ttlSec: 5 });
  assert.equal(set.status, 200);
  assert.equal((await tryGet(stub, '/ok')).reset, true);
  assert.equal((await tryGet(stub, '/health')).reset, true);
});

test('kill: intensity is ignored', async () => {
  const stub = await startStub();
  const set = await stub.post({ type: 'kill', intensity: 0, ttlSec: 5 });
  assert.equal(set.status, 200);
  assert.equal((await tryGet(stub, '/ok')).reset, true);
});

test('kill: POST /chaos still works and clearing restores service', async () => {
  const stub = await startStub();
  await stub.post({ type: 'kill', ttlSec: 5 });
  assert.equal((await tryGet(stub, '/ok')).reset, true);
  const cleared = await stub.post({});
  assert.equal(cleared.status, 200);
  assert.equal((await tryGet(stub, '/ok')).status, 200);
  assert.equal((await tryGet(stub, '/health')).status, 200);
});

test('kill: after the TTL both /ok and /health work again', async () => {
  const stub = await startStub();
  await stub.post({ type: 'kill', ttlSec: 5 });
  assert.equal((await tryGet(stub, '/health')).reset, true);
  stub.clock.advance(5001);
  assert.equal((await tryGet(stub, '/ok')).status, 200);
  assert.equal((await tryGet(stub, '/health')).status, 200);
});

// --- packetLoss ---

// A caller built on the real serviceClient, pointed at a stub's ephemeral port.
function callerFor(stub, timeoutMs) {
  const port = Number(new URL(stub.base).port);
  return createServiceClient({ resolvePort: () => port, timeoutMs });
}

test('packetLoss at intensity 1: every caller times out at about 1 s and failures are recorded', async () => {
  // random 0.99: always lost (0.99 < 1), and the second draw (>= 0.5) picks hang, not reset.
  const stub = await startStub({ random: () => 0.99 });
  assert.equal((await stub.post({ type: 'packetLoss', intensity: 1, ttlSec: 30 })).status, 200);
  const client = callerFor(stub); // default 1000 ms timeout
  const started = Date.now();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => client.callService('stub', '/ok').then(() => null, (e) => e)),
  );
  const elapsed = Date.now() - started;
  for (const e of results) {
    assert.equal(e?.kind, 'timeout');
    assert.ok(e.durationMs >= 900 && e.durationMs < 1500, `duration ${e.durationMs}`);
  }
  assert.ok(elapsed >= 900 && elapsed < 2000, `elapsed ${elapsed}`);
  const stats = client.dependencyStats().stub;
  assert.equal(stats.count, 5);
  assert.equal(stats.errorRate, 1);
  assert.equal(stats.ok, false);
});

test('packetLoss at intensity 1 with the reset branch: callers fail with a network error', async () => {
  const stub = await startStub({ random: () => 0.1 }); // lost, then < 0.5 picks reset
  await stub.post({ type: 'packetLoss', intensity: 1, ttlSec: 30 });
  const client = callerFor(stub, 300);
  const err = await client.callService('stub', '/ok').then(() => null, (e) => e);
  assert.equal(err?.kind, 'network');
  assert.equal(client.dependencyStats().stub.errorRate, 1);
});

test('packetLoss at 0.5: about half of the callers fail, /health is unaffected', async () => {
  const stub = await startStub({ random: Math.random });
  await stub.post({ type: 'packetLoss', intensity: 0.5, ttlSec: 30 });
  const client = callerFor(stub, 300);
  const n = 80;
  const results = await Promise.all(
    Array.from({ length: n }, () => client.callService('stub', '/ok').then(() => 'ok', () => 'fail')),
  );
  const rate = results.filter((r) => r === 'fail').length / n;
  assert.ok(rate > 0.25 && rate < 0.75, `failure rate ${rate}`);
  for (let i = 0; i < 10; i++) assert.equal((await stub.get('/health')).status, 200);
});

test('packetLoss at intensity 0 never loses a request; invalid intensity is rejected', async () => {
  const stub = await startStub({ random: () => 0 });
  await stub.post({ type: 'packetLoss', intensity: 0, ttlSec: 30 });
  assert.equal((await tryGet(stub, '/ok')).status, 200);
  const bad = await stub.post({ type: 'packetLoss', intensity: 1.5 });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_INTENSITY');
});

test('packetLoss expires with its TTL', async () => {
  const stub = await startStub({ random: () => 0.1 });
  await stub.post({ type: 'packetLoss', intensity: 1, ttlSec: 5 });
  assert.equal((await tryGet(stub, '/ok')).reset, true);
  stub.clock.advance(5001);
  assert.equal((await tryGet(stub, '/ok')).status, 200);
});

// --- overload ---

async function timedGet(stub, path) {
  const t0 = performance.now();
  const r = await fetch(stub.base + path);
  await r.arrayBuffer();
  return { status: r.status, ms: performance.now() - t0 };
}

const p95 = (xs) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1];

// The load must come from another process: in-process clients share the server's busy event loop,
// so their requests would arrive one at a time and the in-flight count would never build up.
function loadFromChild(url, n) {
  const script = `
    const [url, n] = [process.argv[1], Number(process.argv[2])];
    const one = async () => { const t0 = performance.now(); const r = await fetch(url); await r.arrayBuffer(); return { status: r.status, ms: performance.now() - t0 }; };
    Promise.all(Array.from({ length: n }, one)).then((rs) => console.log(JSON.stringify(rs)));
  `;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', script, url, String(n)], (err, stdout) => (err ? reject(err) : resolve(JSON.parse(stdout))));
  });
}

test('overload at intensity 2 under concurrency: p95 passes 500 ms and the cap yields 503s', async () => {
  const stub = await startStub();
  assert.equal((await stub.post({ type: 'overload', intensity: 2, ttlSec: 60 })).status, 200);
  const n = OVERLOAD_MAX_IN_FLIGHT + 8;
  const results = await loadFromChild(`${stub.base}/ok`, n);
  const ok = results.filter((r) => r.status === 200);
  const rejected = results.filter((r) => r.status === 503);
  assert.ok(rejected.length >= 1, `expected some 503s, got ${rejected.length}`);
  assert.equal(ok.length + rejected.length, n);
  assert.ok(p95(ok.map((r) => r.ms)) > 500, `p95 ${p95(ok.map((r) => r.ms))}`);
});

test('overload: /health and /chaos are exempt from the cap', async () => {
  const stub = await startStub();
  await stub.post({ type: 'overload', intensity: 1, ttlSec: 60 });
  const burst = Array.from({ length: OVERLOAD_MAX_IN_FLIGHT + 4 }, () => timedGet(stub, '/ok'));
  const health = await Promise.all(Array.from({ length: 5 }, () => timedGet(stub, '/health')));
  for (const h of health) assert.equal(h.status, 200);
  assert.equal((await stub.post({ type: 'overload', intensity: 1, ttlSec: 60 })).status, 200);
  await Promise.all(burst);
});

test('overload: the in-flight counter is released, so the cap does not stick after a burst', async () => {
  const stub = await startStub();
  await stub.post({ type: 'overload', intensity: 0.5, ttlSec: 60 });
  await Promise.all(Array.from({ length: OVERLOAD_MAX_IN_FLIGHT + 4 }, () => timedGet(stub, '/ok')));
  const after = await Promise.all(Array.from({ length: OVERLOAD_MAX_IN_FLIGHT }, () => timedGet(stub, '/ok')));
  assert.ok(after.every((r) => r.status === 200), 'no 503 once the burst has drained');
});

test('overload: latency returns to normal after the TTL', async () => {
  const stub = await startStub();
  await stub.post({ type: 'overload', intensity: 2, ttlSec: 5 });
  const slow = await timedGet(stub, '/ok');
  assert.ok(slow.ms >= 550, `slow ${slow.ms}`);
  stub.clock.advance(5001);
  const fast = await timedGet(stub, '/ok');
  assert.equal(fast.status, 200);
  assert.ok(fast.ms < 200, `fast ${fast.ms}`);
});

test('overload: invalid intensity is rejected', async () => {
  const stub = await startStub();
  for (const intensity of [-1, 11, 'x']) {
    const bad = await stub.post({ type: 'overload', intensity });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'INVALID_INTENSITY');
  }
});
