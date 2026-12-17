import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyHealth } from '../../src/core/classifyHealth.js';
import { computeState } from '@chaosgraph/shared/health.js';

const up = (o = {}) => ({ reachable: true, errorRate: 0, p95Ms: 10, deps: {}, ...o });

test('errorRate boundaries: 0.049 HEALTHY, 0.05 DEGRADED, 0.5 DOWN', () => {
  assert.equal(classifyHealth(up({ errorRate: 0.049 })), 'HEALTHY');
  assert.equal(classifyHealth(up({ errorRate: 0.05 })), 'DEGRADED');
  assert.equal(classifyHealth(up({ errorRate: 0.499 })), 'DEGRADED');
  assert.equal(classifyHealth(up({ errorRate: 0.5 })), 'DOWN');
});

test('p95 boundary: 499 HEALTHY, 500 DEGRADED', () => {
  assert.equal(classifyHealth(up({ p95Ms: 499 })), 'HEALTHY');
  assert.equal(classifyHealth(up({ p95Ms: 500 })), 'DEGRADED');
});

test('unreachable is DOWN whatever the numbers', () => {
  assert.equal(classifyHealth({ reachable: false, errorRate: 0, p95Ms: 0, deps: {} }), 'DOWN');
  assert.equal(classifyHealth({ reachable: false }), 'DOWN');
});

test('soft dependency at 0.5 gives DEGRADED; at 0.49 does not', () => {
  const deps = { cache: { errorRate: 0.5 } };
  assert.equal(classifyHealth(up({ deps }), ['cache']), 'DEGRADED');
  assert.equal(classifyHealth(up({ deps }), new Set(['cache'])), 'DEGRADED');
  assert.equal(classifyHealth(up({ deps: { cache: { errorRate: 0.49 } } }), ['cache']), 'HEALTHY');
});

test('hard dependency at 0.5 does not by itself change the state', () => {
  const deps = { db: { errorRate: 0.5 } };
  assert.equal(classifyHealth(up({ deps }), ['cache']), 'HEALTHY');
  assert.equal(classifyHealth(up({ deps })), 'HEALTHY');
});

test('a slow soft dependency does not count (only errorRate does)', () => {
  const deps = { cache: { errorRate: 0, p95Ms: 5000 } };
  assert.equal(classifyHealth(up({ deps }), ['cache']), 'HEALTHY');
});

test('own errorRate outranks soft dependency rule', () => {
  const deps = { cache: { errorRate: 1 } };
  assert.equal(classifyHealth(up({ errorRate: 0.6, deps }), ['cache']), 'DOWN');
});

test('malformed input throws', () => {
  assert.throws(() => classifyHealth(null), TypeError);
  assert.throws(() => classifyHealth({ errorRate: 0, p95Ms: 0 }), TypeError);
  assert.throws(() => classifyHealth(up({ errorRate: NaN })), TypeError);
  assert.throws(() => classifyHealth(up(), 'cache'), TypeError);
});

test('parity with shared/health.js computeState on a grid of samples', () => {
  const soft = ['cache'];
  const rates = [0, 0.049, 0.05, 0.3, 0.499, 0.5, 1];
  const p95s = [0, 499, 500, 2000];
  const depRates = [undefined, 0, 0.49, 0.5, 1];
  let n = 0;
  for (const errorRate of rates) {
    for (const p95Ms of p95s) {
      for (const d of depRates) {
        for (const depName of ['cache', 'db']) {
          const deps = d === undefined ? {} : { [depName]: { ok: d < 0.5, errorRate: d } };
          const expected = computeState({ errorRate, p95Ms, deps, softDeps: new Set(soft) });
          assert.equal(classifyHealth({ reachable: true, errorRate, p95Ms, deps }, soft), expected);
          n++;
        }
      }
    }
  }
  assert.equal(n, 7 * 4 * 5 * 2);
});
