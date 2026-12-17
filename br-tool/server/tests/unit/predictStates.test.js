import { test } from 'node:test';
import assert from 'node:assert/strict';
import { predictStates } from '../../src/core/predictStates.js';
import { shopGraph, cyclicGraph } from '../fixtures/graphs.js';

const states = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.state]));

test('db DOWN: all 8 DOWN, gateway through its group', () => {
  const r = predictStates(shopGraph, { db: 'DOWN' });
  assert.equal(Object.keys(r).length, 8);
  for (const s of Object.values(states(r))) assert.equal(s, 'DOWN');
  assert.match(r.gateway.reason, /group/);
});

test('cache DOWN: recommender DOWN, browse DEGRADED, gateway HEALTHY', () => {
  const s = states(predictStates(shopGraph, { cache: 'DOWN' }));
  assert.equal(s.recommender, 'DOWN');
  assert.equal(s.browse, 'DEGRADED');
  assert.equal(s.gateway, 'HEALTHY');
});

test('payment DEGRADED: cart DEGRADED, gateway HEALTHY', () => {
  const s = states(predictStates(shopGraph, { payment: 'DEGRADED' }));
  assert.equal(s.cart, 'DEGRADED');
  assert.equal(s.gateway, 'HEALTHY');
});

test('recommender DEGRADED: browse HEALTHY (soft DEGRADED does not propagate)', () => {
  const s = states(predictStates(shopGraph, { recommender: 'DEGRADED' }));
  assert.equal(s.browse, 'HEALTHY');
  assert.equal(s.gateway, 'HEALTHY');
});

test('admin, browse and cart all DOWN: gateway DOWN', () => {
  const r = predictStates(shopGraph, { admin: 'DOWN', browse: 'DOWN', cart: 'DOWN' });
  assert.equal(r.gateway.state, 'DOWN');
});

test('no faults: everything HEALTHY with a reason', () => {
  const r = predictStates(shopGraph, {});
  for (const v of Object.values(r)) {
    assert.equal(v.state, 'HEALTHY');
    assert.ok(v.reason.length > 0);
  }
});

test('final state is the worse of own and derived', () => {
  const r = predictStates(shopGraph, { browse: 'DOWN', cache: 'DOWN' });
  assert.equal(r.browse.state, 'DOWN');
  const r2 = predictStates(shopGraph, { browse: 'DEGRADED', cache: 'DOWN' });
  assert.equal(r2.browse.state, 'DEGRADED');
  const r3 = predictStates(shopGraph, { cart: 'DEGRADED', db: 'DOWN' });
  assert.equal(r3.cart.state, 'DOWN');
});

test('cyclic fixture: stuck services are "undefined", others still predicted', () => {
  const r = predictStates(cyclicGraph, {});
  for (const n of ['recommender', 'cache', 'browse', 'gateway']) assert.equal(r[n].state, 'undefined', n);
  for (const n of ['db', 'admin', 'payment', 'cart']) assert.equal(r[n].state, 'HEALTHY', n);
});

test('invalid input throws', () => {
  assert.throws(() => predictStates(shopGraph, { nope: 'DOWN' }), /unknown service/);
  assert.throws(() => predictStates(shopGraph, { db: 'BROKEN' }), /invalid own state/);
});
