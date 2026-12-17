import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
globalThis.React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const clientUrl = (p) => pathToFileURL(fileURLToPath(new URL(`../../../client/src/${p}`, import.meta.url))).href;
const { timePoints, phaseSpans, statesAt, Timeline } = await import(clientUrl('components/Timeline.js'));
const h = globalThis.React.createElement;

const services = ['gateway', 'admin', 'browse', 'cart', 'payment', 'recommender', 'cache', 'db'];
const at = (sec, phase, over = {}) =>
  services.map((service) => ({ service, phase, t: new Date(1_000_000 + sec * 1000).toISOString(), state: over[service] ?? 'HEALTHY' }));

// Kill cache: recommender DOWN (hard), browse DEGRADED (soft), then full recovery.
const blast = { cache: 'DOWN', recommender: 'DOWN', browse: 'DEGRADED' };
const samples = [
  ...at(0, 'BASELINE'), ...at(1, 'BASELINE'),
  ...at(2, 'HOLD', blast), ...at(3, 'HOLD', blast),
  ...at(4, 'RECOVERY', { recommender: 'DOWN' }),
  ...at(5, 'RECOVERY'),
];
const shuffled = [...samples].reverse(); // API order must not matter

test('time points are distinct and ascending; phases are marked in order', () => {
  assert.deepEqual(timePoints(shuffled).map((t) => (t - 1_000_000) / 1000), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(phaseSpans(shuffled), [
    { phase: 'BASELINE', startIndex: 0, endIndex: 1 },
    { phase: 'HOLD', startIndex: 2, endIndex: 3 },
    { phase: 'RECOVERY', startIndex: 4, endIndex: 5 },
  ]);
});

test('dragging to BASELINE shows all HEALTHY', () => {
  const s = statesAt(shuffled, 0);
  assert.equal(Object.keys(s).length, 8);
  assert.ok(Object.values(s).every((v) => v === 'HEALTHY'));
});

test('dragging into HOLD shows the blast radius', () => {
  for (const i of [2, 3]) {
    const s = statesAt(shuffled, i);
    assert.equal(s.cache, 'DOWN');
    assert.equal(s.recommender, 'DOWN');
    assert.equal(s.browse, 'DEGRADED');
    assert.equal(s.db, 'HEALTHY');
    assert.equal(s.gateway, 'HEALTHY');
  }
});

test('dragging to the end shows recovery', () => {
  const s = statesAt(shuffled, 5);
  assert.ok(Object.values(s).every((v) => v === 'HEALTHY'));
  assert.equal(statesAt(shuffled, 4).recommender, 'DOWN'); // mid-recovery is still visible
});

test('a service not yet sampled is absent; bad index throws; empty run is empty', () => {
  const partial = [{ service: 'db', phase: 'BASELINE', t: '2026-01-01T00:00:00Z', state: 'HEALTHY' },
    { service: 'cart', phase: 'BASELINE', t: '2026-01-01T00:00:01Z', state: 'DOWN' }];
  assert.deepEqual(statesAt(partial, 0), { db: 'HEALTHY' });
  assert.throws(() => statesAt(samples, 6), RangeError);
  assert.throws(() => statesAt(samples, -1), RangeError);
  assert.deepEqual(statesAt([], 0), {});
});

test('Timeline renders a slider over every time point with the phases marked', () => {
  const html = renderToStaticMarkup(h(Timeline, { samples, index: 2 }));
  assert.match(html, /type="range"/);
  assert.match(html, /max="5"/);
  assert.match(html, /value="2"/);
  for (const p of ['BASELINE', 'HOLD', 'RECOVERY']) assert.match(html, new RegExp(`data-phase="${p}"`));
  assert.match(html, /t\+2s - HOLD/);
  assert.match(renderToStaticMarkup(h(Timeline, { samples: [], index: 0 })), /No samples recorded/);
});
