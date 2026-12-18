import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cyclicGraph } from '../fixtures/graphs.js';
import { findCycles } from '../../src/core/findCycles.js';
import {
  startExperiment,
  runExperiment,
  computeObserved,
  ExperimentBlockedError,
} from '../../src/runner/experimentRunner.js';

// Two stub services, a -> b (hard). Killing b takes a down too. No Mongo: persistence is injected.
const graph = {
  nodes: ['a', 'b'],
  edges: [{ from: 'a', to: 'b', type: 'hard' }],
  groups: {},
};
const durations = { baseline: 400, hold: 400, recoveryMax: 1500 };
const timing = { durations, recoveryPollMs: 50, pollIntervalMs: 100, pollTimeoutMs: 80 };
const ORDER = ['BASELINE', 'INJECT', 'HOLD', 'REVERT', 'RECOVERY'];

const faults = { a: null, b: null };
const chaosBodies = [];
const servers = [];
const ports = {};

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      servers.push(server);
      resolve(server.address().port);
    });
  });
}

function stub(name) {
  return (req, res) => {
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/chaos' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        chaosBodies.push({ service: name, body });
        faults[name] = body.type ? body : null;
        json(200, { ok: true });
      });
      return;
    }
    if (req.url === '/health') {
      const down = faults[name] !== null || (name === 'a' && faults.b !== null);
      return json(200, { service: name, errorRate: down ? 1 : 0, p95Ms: 5, deps: {} });
    }
    return json(200, {});
  };
}

before(async () => {
  ports.a = await listen(stub('a'));
  ports.b = await listen(stub('b'));
});
after(() => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))));

function memoryStore() {
  const docs = new Map();
  const samples = [];
  return {
    docs,
    samples,
    create: async (doc) => {
      const created = { _id: `exp-${docs.size + 1}`, ...doc };
      docs.set(created._id, { ...created });
      return created;
    },
    update: async (id, patch) => Object.assign(docs.get(id), patch),
    insertSamples: async (batch) => samples.push(...batch),
  };
}

function options(extra = {}) {
  faults.a = null;
  faults.b = null;
  chaosBodies.length = 0;
  return {
    target: 'b',
    faultType: 'kill',
    intensity: 1,
    ...timing,
    targets: [
      { name: 'a', port: ports.a, softDeps: [] },
      { name: 'b', port: ports.b, softDeps: [] },
    ],
    gatewayUrl: `http://127.0.0.1:${ports.a}`,
    analyze: () => ({ graph, cycles: [] }),
    ...extra,
  };
}

test('every phase is passed in order, Samples carry the right phase tags, predicted and observed are stored', async () => {
  const store = memoryStore();
  const phases = [];
  const saved = await runExperiment(options({ store, onPhase: (p) => phases.push(p) }));

  assert.deepEqual(phases, [...ORDER, 'DONE']);
  assert.equal(saved.status, 'completed');
  assert.equal(saved.phase, 'DONE');

  // Samples: every phase that records appears, in order, and never goes backwards.
  const tags = store.samples.map((s) => s.phase);
  for (const phase of ['BASELINE', 'HOLD', 'RECOVERY']) assert.ok(tags.includes(phase), `no sample tagged ${phase}`);
  const rank = tags.map((t) => ORDER.indexOf(t));
  assert.ok(rank.every((r) => r >= 0), 'unknown phase tag');
  assert.deepEqual(rank, [...rank].sort((x, y) => x - y), 'phase tags must not go backwards');
  assert.ok(store.samples.every((s) => s.experimentId === saved._id));
  assert.ok(store.samples.filter((s) => s.phase === 'BASELINE').every((s) => s.state === 'HEALTHY'));
  assert.ok(store.samples.filter((s) => s.phase === 'HOLD').some((s) => s.service === 'b' && s.state === 'DOWN'));

  // predicted (faultToState + predictStates) and observed (worse than baseline during HOLD).
  const stored = store.docs.get(saved._id);
  assert.deepEqual(stored.predicted, ['a', 'b']);
  assert.deepEqual(stored.observed, ['a', 'b']);
  assert.equal(stored.status, 'completed');
  assert.ok(stored.endedAt instanceof Date);

  // The fault was posted with a TTL (second safety net) and then cleared.
  const [inject, revert] = chaosBodies.map((c) => c.body);
  assert.equal(inject.type, 'kill');
  assert.ok(inject.ttlSec >= 1, 'the injected fault must carry a TTL');
  assert.deepEqual(revert, {});
  assert.equal(faults.b, null);
});

test('the fault is cleared even when an error is thrown inside HOLD', async () => {
  const store = memoryStore();
  const boom = new Error('hold exploded');
  const run = await startExperiment(
    options({
      store,
      onPhase: (p) => {
        if (p === 'HOLD') {
          assert.notEqual(faults.b, null, 'fault must be active while HOLD begins');
          throw boom;
        }
      },
    }),
  );
  await assert.rejects(run.done, boom);
  assert.equal(faults.b, null, 'REVERT must have cleared the fault');
  assert.deepEqual(chaosBodies.map((c) => c.body).at(-1), {});
  const stored = store.docs.get(run.experimentId);
  assert.equal(stored.status, 'failed');
  assert.equal(stored.phase, 'ABORTED');
  assert.ok(stored.endedAt instanceof Date);
});

test('abort during HOLD reverts the fault and saves the experiment as aborted', async () => {
  const store = memoryStore();
  const run = await startExperiment(
    options({ store, durations: { ...durations, hold: 5000 }, onPhase: () => {} }),
  );
  setTimeout(() => run.abort(), 700);
  const saved = await run.done;
  assert.equal(saved.status, 'aborted');
  assert.equal(faults.b, null);
});

test('a cyclic analysis blocks the start: no experiment, no fault, no samples', async () => {
  const store = memoryStore();
  const cycles = findCycles(cyclicGraph);
  assert.ok(cycles.some((c) => c.severity === 'error'));
  await assert.rejects(
    startExperiment(options({ store, analyze: () => ({ graph: cyclicGraph, cycles }) })),
    (err) => err instanceof ExperimentBlockedError && err.code === 'HARD_CYCLE' && err.cycles.length > 0,
  );
  assert.equal(store.docs.size, 0);
  assert.equal(store.samples.length, 0);
  assert.equal(chaosBodies.length, 0);
});

test('a soft-only cycle (warning) does not block', async () => {
  const store = memoryStore();
  const run = await startExperiment(
    options({ store, analyze: () => ({ graph, cycles: [{ path: ['a', 'b', 'a'], severity: 'warning' }] }) }),
  );
  assert.equal((await run.done).status, 'completed');
});

test('invalid input throws before anything starts', async () => {
  await assert.rejects(startExperiment(options({ faultType: 'meteor' })), /faultType/);
  await assert.rejects(startExperiment(options({ target: 'nope' })), /unknown target/);
  await assert.rejects(startExperiment(options({ faultType: 'fault-injection', intensity: 7 })), /intensity/);
});

test('computeObserved: only services worse in HOLD than in BASELINE', () => {
  const s = (phase, service, state) => ({ phase, service, state });
  assert.deepEqual(
    computeObserved([
      s('BASELINE', 'a', 'HEALTHY'),
      s('HOLD', 'a', 'DOWN'),
      s('BASELINE', 'b', 'DEGRADED'),
      s('HOLD', 'b', 'DEGRADED'),
      s('BASELINE', 'c', 'HEALTHY'),
      s('HOLD', 'c', 'HEALTHY'),
      s('RECOVERY', 'c', 'DOWN'),
    ]),
    ['a'],
  );
  assert.throws(() => computeObserved([s('HOLD', 'a', 'BROKEN')]), /unknown state/);
});

test('a poller that cannot be built leaves the experiment failed, not running', async () => {
  const store = memoryStore();
  await assert.rejects(
    startExperiment({
      target: 'b',
      faultType: 'kill',
      ...timing,
      pollIntervalMs: 80,
      analyze: () => ({ graph, cycles: [] }),
      targets: [{ name: 'b', port: ports.b, softDeps: [] }],
      gatewayUrl: `http://127.0.0.1:${ports.b}`,
      store,
    }),
    /timeoutMs/,
  );
  const [saved] = store.docs.values();
  assert.equal(saved.status, 'failed');
  assert.equal(saved.phase, 'ABORTED');
  assert.ok(saved.endedAt);
});
