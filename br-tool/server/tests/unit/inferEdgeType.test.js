import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferEdgeType } from '../../src/core/inferEdgeType.js';

const obs = (from, to, callerState, calleeKilled = true) => ({ from, to, calleeKilled, callerState });
const typeOf = (result, from, to) => result.find((e) => e.from === from && e.to === to)?.type;

test('killing db: admin, cart, payment, cache, browse DOWN gives hard', () => {
  const callers = ['admin', 'cart', 'payment', 'cache', 'browse'];
  const result = inferEdgeType(callers.map((c) => obs(c, 'db', 'DOWN')));
  assert.equal(result.length, 5);
  for (const c of callers) assert.equal(typeOf(result, c, 'db'), 'hard');
});

test('killing recommender: browse DEGRADED gives soft', () => {
  assert.deepEqual(inferEdgeType([obs('browse', 'recommender', 'DEGRADED')]), [
    { from: 'browse', to: 'recommender', type: 'soft' },
  ]);
});

test('killing cache: recommender DOWN is hard, browse DEGRADED is soft', () => {
  const result = inferEdgeType([obs('recommender', 'cache', 'DOWN'), obs('browse', 'cache', 'DEGRADED')]);
  assert.equal(typeOf(result, 'recommender', 'cache'), 'hard');
  assert.equal(typeOf(result, 'browse', 'cache'), 'soft');
});

test('caller HEALTHY while callee killed is soft', () => {
  assert.equal(typeOf(inferEdgeType([obs('gateway', 'cart', 'HEALTHY')]), 'gateway', 'cart'), 'soft');
});

test('edges with no kill observation stay unknown', () => {
  const result = inferEdgeType([obs('cart', 'payment', 'DOWN', false), obs('admin', 'db', 'DOWN')]);
  assert.equal(typeOf(result, 'cart', 'payment'), 'unknown');
  assert.equal(typeOf(result, 'admin', 'db'), 'hard');
  assert.deepEqual(inferEdgeType([]), []);
});

test('conflicting kill observations: hard wins regardless of order', () => {
  const a = inferEdgeType([obs('a', 'b', 'DEGRADED'), obs('a', 'b', 'DOWN')]);
  const b = inferEdgeType([obs('a', 'b', 'DOWN'), obs('a', 'b', 'DEGRADED')]);
  assert.deepEqual(a, [{ from: 'a', to: 'b', type: 'hard' }]);
  assert.deepEqual(b, a);
});

test('does not mutate input and invalid input throws', () => {
  const input = [obs('a', 'b', 'DOWN')];
  const copy = structuredClone(input);
  inferEdgeType(input);
  assert.deepEqual(input, copy);
  assert.throws(() => inferEdgeType(null), TypeError);
  assert.throws(() => inferEdgeType([null]), TypeError);
  assert.throws(() => inferEdgeType([{ from: 'a', to: 'b', calleeKilled: true, callerState: 'BAD' }]), TypeError);
  assert.throws(() => inferEdgeType([{ from: 'a', to: 'b', calleeKilled: 'yes', callerState: 'DOWN' }]), TypeError);
  assert.throws(() => inferEdgeType([{ from: '', to: 'b', calleeKilled: true, callerState: 'DOWN' }]), TypeError);
});
