import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';

const require = createRequire(import.meta.url);
globalThis.React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const clientUrl = (p) => pathToFileURL(fileURLToPath(new URL(`../../../client/src/${p}`, import.meta.url))).href;
const { createRunController, ExperimentPage, ExperimentView, latestStates, buildStartBody, isRunning } = await import(
  clientUrl('pages/ExperimentPage.js')
);
const { ApiError } = await import(clientUrl('api.js'));
const { STATE_COLORS } = await import(clientUrl('components/Graph.js'));
const h = globalThis.React.createElement;

const E = (from, to, type) => ({ from, to, type, source: 'manifest' });
const edges = [
  E('gateway', 'admin', 'soft'), E('gateway', 'browse', 'soft'), E('gateway', 'cart', 'soft'),
  E('admin', 'db', 'hard'), E('browse', 'db', 'hard'), E('browse', 'recommender', 'soft'),
  E('browse', 'cache', 'soft'), E('cart', 'payment', 'hard'), E('cart', 'db', 'hard'),
  E('payment', 'db', 'hard'), E('recommender', 'cache', 'hard'), E('cache', 'db', 'hard'),
];
const services = ['gateway', 'admin', 'browse', 'cart', 'payment', 'recommender', 'cache', 'db'];
const snapshot = (t, over = {}) =>
  services.map((service) => ({ service, t: new Date(t).toISOString(), state: over[service] ?? 'HEALTHY', phase: 'HOLD' }));

const colourOf = (html, service) => {
  const g = html.split('<g ').slice(1).find((x) => x.includes(`data-service="${service}"`));
  return /<circle[^>]*fill="([^"]+)"/.exec(g)[1];
};
const view = (state, form = { target: 'cache', faultType: 'kill', intensity: '' }) =>
  renderToStaticMarkup(h(ExperimentView, { state, form }));

test('kill on cache from the form: recommender DOWN, browse DEGRADED live, then all recover', async () => {
  // Server timeline, one entry per poll. Samples accumulate like the real GET /experiments/:id.
  const timeline = [
    { phase: 'BASELINE', samples: snapshot(1000) },
    { phase: 'HOLD', samples: [...snapshot(1000), ...snapshot(2000, { cache: 'DOWN', recommender: 'DOWN', browse: 'DEGRADED' })] },
    { phase: 'RECOVERY', samples: [...snapshot(1000), ...snapshot(2000, { cache: 'DOWN', recommender: 'DOWN', browse: 'DEGRADED' }), ...snapshot(3000, { cache: 'HEALTHY', recommender: 'DOWN' })] },
    { phase: 'DONE', samples: [...snapshot(1000), ...snapshot(3000, { recommender: 'DOWN' }), ...snapshot(4000)] },
  ];
  let step = -1;
  let started = null;
  const api = {
    getGraph: async () => ({ edges }),
    startExperiment: async (body) => ((started = body), { id: 'exp-1' }),
    getExperiment: async () => {
      step = Math.min(step + 1, timeline.length - 1);
      return { _id: 'exp-1', target: 'cache', faultType: 'kill', ...timeline[step], status: 'running' };
    },
    abort: async () => assert.fail('abort not expected'),
  };
  const c = createRunController({ api, autoPoll: false });
  await c.loadGraph();
  assert.deepEqual(c.getState().nodes.slice().sort(), [...services].sort());

  // The form hands kill to the API without an intensity.
  assert.equal(await c.start({ target: 'cache', faultType: 'kill', intensity: '' }), true);
  assert.deepEqual(started, { target: 'cache', faultType: 'kill' });

  let html = view(c.getState());
  assert.match(html, /Phase: BASELINE/);
  for (const s of services) assert.equal(colourOf(html, s), STATE_COLORS.HEALTHY, `${s} healthy in baseline`);

  assert.equal(await c.poll(), true);
  html = view(c.getState());
  assert.match(html, /Phase: HOLD/);
  assert.equal(colourOf(html, 'cache'), STATE_COLORS.DOWN);
  assert.equal(colourOf(html, 'recommender'), STATE_COLORS.DOWN);
  assert.equal(colourOf(html, 'browse'), STATE_COLORS.DEGRADED);
  assert.equal(colourOf(html, 'db'), STATE_COLORS.HEALTHY);
  assert.equal(isRunning(c.getState()), true);
  assert.match(html, /<button[^>]*name="abort"(?![^>]*disabled)/);
  assert.match(html, /<button[^>]*name="start"[^>]*disabled/, 'cannot start a second run');

  assert.equal(await c.poll(), true);
  assert.match(view(c.getState()), /Phase: RECOVERY/);

  assert.equal(await c.poll(), false, 'polling stops at DONE');
  html = view(c.getState());
  assert.match(html, /Phase: DONE/);
  for (const s of services) assert.equal(colourOf(html, s), STATE_COLORS.HEALTHY, `${s} recovered`);
  assert.equal(isRunning(c.getState()), false);
});

test('a 409 from the server shows its message verbatim and leaves the form usable', async () => {
  const message = 'experiment blocked: hard dependency cycle cache -> recommender -> cache';
  const api = {
    getGraph: async () => ({ edges }),
    startExperiment: async () => {
      throw new ApiError(message, 409);
    },
  };
  const c = createRunController({ api, autoPoll: false });
  await c.loadGraph();
  assert.equal(await c.start({ target: 'cache', faultType: 'kill', intensity: '' }), false);
  const state = c.getState();
  assert.equal(state.experimentId, null);
  assert.equal(state.busy, false);
  const html = view(state);
  assert.match(html, /role="alert"/);
  assert.ok(html.includes(`Error: ${message.replaceAll('>', '&gt;')}`), 'message shown verbatim (HTML-escaped)');
  assert.doesNotMatch(html, /<button[^>]*name="start"[^>]*disabled/, 'can try again');
});

test('intensity is disabled for kill and enabled, with a range, for the other faults', () => {
  const state = { nodes: services, edges, samples: [], experimentId: null, experiment: null, error: null, busy: false };
  const kill = view(state, { target: 'db', faultType: 'kill', intensity: '' });
  assert.match(/<input[^>]*name="intensity"[^>]*>/.exec(kill)[0], /disabled/);
  const loss = view(state, { target: 'db', faultType: 'packet-loss', intensity: 0.5 });
  const input = /<input[^>]*name="intensity"[^>]*>/.exec(loss)[0];
  assert.doesNotMatch(input, /disabled/);
  assert.match(input, /max="1"/);
  for (const s of services) assert.match(kill, new RegExp(`<option[^>]*value="${s}"`));
});

test('client-side validation rejects bad intensity before any request', async () => {
  assert.throws(() => buildStartBody({ target: 'db', faultType: 'packet-loss', intensity: 2 }), /between 0 and 1/);
  assert.throws(() => buildStartBody({ target: '', faultType: 'kill' }), /target/);
  assert.deepEqual(buildStartBody({ target: 'db', faultType: 'overload', intensity: '3' }), { target: 'db', faultType: 'overload', intensity: 3 });
  let called = false;
  const c = createRunController({ api: { startExperiment: async () => (called = true) }, autoPoll: false });
  assert.equal(await c.start({ target: 'db', faultType: 'fault-injection', intensity: 7 }), false);
  assert.equal(called, false);
  assert.match(c.getState().error.message, /between 0 and 1/);
});

test('abort calls the API and the run ends', async () => {
  const calls = [];
  const api = {
    getGraph: async () => ({ edges }),
    startExperiment: async () => ({ id: 'x' }),
    getExperiment: async () => ({ _id: 'x', phase: calls.includes('abort') ? 'ABORTED' : 'HOLD', samples: [] }),
    abort: async (id) => (calls.push('abort'), { _id: id, phase: 'ABORTED' }),
  };
  const c = createRunController({ api, autoPoll: false });
  await c.start({ target: 'db', faultType: 'kill', intensity: '' });
  assert.equal(isRunning(c.getState()), true);
  await c.abort();
  assert.deepEqual(calls, ['abort']);
  assert.equal(isRunning(c.getState()), false);
  assert.match(view(c.getState()), /Phase: ABORTED/);
});

test('latestStates keeps the newest sample per service', () => {
  const s = latestStates([
    { service: 'a', t: '2026-01-01T00:00:02Z', state: 'DOWN' },
    { service: 'a', t: '2026-01-01T00:00:01Z', state: 'HEALTHY' },
    { service: 'b', t: '2026-01-01T00:00:01Z', state: 'DEGRADED' },
  ]);
  assert.deepEqual(s, { a: 'DOWN', b: 'DEGRADED' });
  assert.deepEqual(latestStates(undefined), {});
});

// Just enough of React's hooks to run the page component without a DOM: effects rerun when deps change.
function mountPage(props) {
  const real = globalThis.React;
  const slots = [];
  let tree;
  const render = (next) => {
    let i = 0;
    const effects = [];
    globalThis.React = {
      createElement: real.createElement,
      useRef: (v) => (slots[i++] ??= { current: v }),
      useState(v) {
        const slot = (slots[i++] ??= { value: v });
        return [slot.value, (n) => (slot.value = typeof n === 'function' ? n(slot.value) : n)];
      },
      useEffect(fn, deps) {
        const slot = (slots[i++] ??= {});
        if (!slot.deps || deps.some((d, k) => d !== slot.deps[k])) effects.push(fn);
        slot.deps = deps;
      },
    };
    try {
      tree = ExperimentPage(next);
      effects.forEach((fn) => fn());
      i = 0;
      tree = ExperimentPage(next); // pick up state set by the effects
    } finally {
      globalThis.React = real;
    }
    return tree.props;
  };
  return { render: (over = {}) => render({ ...props, ...over }) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const noGraph = () => new ApiError('No graph snapshot yet; run POST /analyze first', 404);

test('a graph passed to the page replaces the missing or stale one and clears the error', async () => {
  const page = mountPage({
    api: {
      getGraph: async () => {
        throw noGraph();
      },
    },
  });
  page.render();
  await settle();
  assert.match(page.render().state.error.message, /No graph snapshot yet/);

  const first = page.render({ graph: { edges } });
  assert.equal(first.state.error, null);
  assert.deepEqual(first.state.nodes, [...services].sort());
  first.onChange({ target: 'cache' });

  const retyped = edges.map((e) => (e.from === 'cart' && e.to === 'payment' ? E('cart', 'payment', 'soft') : e));
  const second = page.render({ graph: { edges: retyped } });
  assert.deepEqual(second.state.edges, retyped);
  assert.equal(second.form.target, 'cache', 'selected target is kept');
});

test('a new graph leaves a running experiment alone', async () => {
  const samples = snapshot(1000, { cache: 'DOWN' });
  const c = createRunController({
    api: {
      startExperiment: async () => ({ id: 'x' }),
      getExperiment: async () => ({ _id: 'x', phase: 'HOLD', samples }),
    },
    autoPoll: false,
  });
  await c.start({ target: 'cache', faultType: 'kill', intensity: '' });
  const before = c.getState();
  c.setGraph({ edges });
  const after = c.getState();
  for (const key of ['experimentId', 'experiment', 'samples', 'busy']) assert.equal(after[key], before[key], key);
  assert.equal(isRunning(after), true);
});

test('a late reply to the first graph load cannot overwrite a newer graph', async () => {
  let fail;
  const c = createRunController({ api: { getGraph: () => new Promise((_, reject) => (fail = reject)) }, autoPoll: false });
  const loading = c.loadGraph();
  c.setGraph({ edges });
  fail(noGraph());
  await loading;
  assert.equal(c.getState().error, null);
  assert.deepEqual(c.getState().edges, edges);
});

test('the page module is served to the browser and mounted by main.js', async () => {
  const app = createApp(loadConfig({ NODE_ENV: 'test', PORT: '0' }), {
    experimentStore: { list: async () => [], get: async () => null, samples: async () => [] },
  });
  assert.equal((await request(app).get('/src/pages/ExperimentPage.js')).status, 200);
  assert.match((await request(app).get('/src/main.js')).text, /h\(ExperimentPage, \{ graph: snapshot \}\)/);
});

test('duration fields are prefilled with the server defaults and only edits are sent', async () => {
  const durationDefaults = {
    defaults: { baselineSec: 10, holdSec: 30, recoveryMaxSec: 30 },
    limits: { baselineSec: { min: 5, max: 300 }, holdSec: { min: 5, max: 600 }, recoveryMaxSec: { min: 5, max: 600 } },
  };
  const c = createRunController({ api: { getExperimentDefaults: async () => durationDefaults }, autoPoll: false });
  await c.loadDefaults();
  const input = (form, name) => new RegExp(`<input[^>]*name="${name}"[^>]*>`).exec(view(c.getState(), form))[0];
  const base = { target: 'db', faultType: 'kill', intensity: '' };
  assert.match(input(base, 'holdSec'), /value="30"/);
  assert.match(input(base, 'holdSec'), /max="600"/);
  assert.match(input({ ...base, holdSec: '120' }, 'holdSec'), /value="120"/);
  assert.match(input({ ...base, holdSec: '' }, 'holdSec'), /value=""/);
  assert.match(view(c.getState(), base), /Hold \(s\), recommended 30/);

  assert.deepEqual(buildStartBody(base), { target: 'db', faultType: 'kill' });
  assert.deepEqual(buildStartBody({ ...base, holdSec: '120', baselineSec: '' }), { target: 'db', faultType: 'kill', holdSec: 120 });
  assert.deepEqual(
    buildStartBody({ target: 'db', faultType: 'overload', intensity: 2, recoveryMaxSec: '60' }),
    { target: 'db', faultType: 'overload', intensity: 2, recoveryMaxSec: 60 },
  );
});
