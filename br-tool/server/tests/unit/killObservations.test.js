import { test } from 'node:test';
import assert from 'node:assert/strict';
import { killObservations } from '../../src/core/killObservations.js';

const edges = [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'c', to: 'b' }];
const run = (baseline, hold) => ({
  target: 'b',
  samples: [
    ...Object.entries(baseline).map(([service, state]) => ({ phase: 'BASELINE', service, state })),
    ...Object.entries(hold).map(([service, state]) => ({ phase: 'HOLD', service, state })),
  ],
});
const healthy = { a: 'HEALTHY', b: 'HEALTHY', c: 'HEALTHY' };

test('direct callers only, with their worst HOLD state', () => {
  const r = run(healthy, { a: 'DEGRADED', b: 'DOWN', c: 'DOWN' });
  assert.deepEqual(killObservations([{ from: 'x', to: 'a' }, ...edges], [r]), [
    { from: 'a', to: 'b', calleeKilled: true, callerState: 'DEGRADED' },
    { from: 'c', to: 'b', calleeKilled: true, callerState: 'DOWN' },
  ]);
});

test('no evidence, no observation', () => {
  // target never went DOWN
  assert.deepEqual(killObservations(edges, [run(healthy, { a: 'HEALTHY', b: 'HEALTHY', c: 'HEALTHY' })]), []);
  // no HOLD samples for the callers
  assert.deepEqual(killObservations(edges, [run(healthy, { b: 'DOWN' })]), []);
  // callers already unhealthy before the kill
  assert.deepEqual(
    killObservations(edges, [run({ a: 'DEGRADED', c: 'DOWN' }, { a: 'DOWN', b: 'DOWN', c: 'DOWN' })]),
    [],
  );
});

test('a DOWN caller with a second DOWN dependency is not attributed to the killed one', () => {
  const r = run(healthy, { a: 'DOWN', b: 'DOWN', c: 'DOWN' });
  assert.deepEqual(killObservations(edges, [r]).map((o) => o.from), ['c']);
});

test('a caller with failing requests that stays up is not evidence of a soft edge', () => {
  const r = run(healthy, { a: 'DEGRADED', b: 'DOWN', c: 'DEGRADED' });
  r.samples.find((s) => s.phase === 'HOLD' && s.service === 'a').errorRate = 0.2;
  assert.deepEqual(killObservations(edges, [r]).map((o) => o.from), ['c']);
});
