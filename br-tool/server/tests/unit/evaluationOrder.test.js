import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluationOrder } from '../../src/core/evaluationOrder.js';
import { shopGraph, cyclicGraph } from '../fixtures/graphs.js';

test('shop fixture has 12 edges and places every node with nothing stuck', () => {
  assert.equal(shopGraph.edges.length, 12);
  const { order, stuck } = evaluationOrder(shopGraph);
  assert.deepEqual(stuck, []);
  assert.deepEqual([...order].sort(), [...shopGraph.nodes].sort());
});

test('for every shop edge from -> to, "to" comes before "from"', () => {
  const { order } = evaluationOrder(shopGraph);
  for (const { from, to } of shopGraph.edges) {
    assert.ok(order.indexOf(to) < order.indexOf(from), `${to} must precede ${from}`);
  }
});

test('db (no dependencies) is first and gateway (nothing depends on it) is last', () => {
  const { order } = evaluationOrder(shopGraph);
  assert.equal(order[0], 'db');
  assert.equal(order.at(-1), 'gateway');
});

test('cyclic fixture does not throw and reports the stuck nodes', () => {
  const { order, stuck } = evaluationOrder(cyclicGraph);
  // cache <-> recommender form the cycle; browse and gateway sit behind it (gateway via browse).
  assert.deepEqual(stuck, ['browse', 'cache', 'gateway', 'recommender']);
  assert.deepEqual(order, ['db', 'admin', 'payment', 'cart']);
});

test('order and stuck partition the nodes, and placed nodes still respect edge order', () => {
  const { order, stuck } = evaluationOrder(cyclicGraph);
  assert.deepEqual([...order, ...stuck].sort(), [...cyclicGraph.nodes].sort());
  const placed = new Set(order);
  for (const { from, to } of cyclicGraph.edges) {
    if (placed.has(from)) assert.ok(order.indexOf(to) < order.indexOf(from));
  }
});

test('self-loop node is stuck; empty graph gives empty result', () => {
  const loop = { nodes: ['a', 'b'], edges: [{ from: 'a', to: 'a', type: 'soft' }], groups: {} };
  assert.deepEqual(evaluationOrder(loop), { order: ['b'], stuck: ['a'] });
  assert.deepEqual(evaluationOrder({ nodes: [], edges: [], groups: {} }), { order: [], stuck: [] });
});

test('unknown node in an edge throws a clear error', () => {
  const bad = { nodes: ['a'], edges: [{ from: 'a', to: 'z', type: 'hard' }], groups: {} };
  assert.throws(() => evaluationOrder(bad), /unknown node/);
});

test('does not mutate its input and is deterministic', () => {
  const copy = structuredClone(shopGraph);
  assert.deepEqual(evaluationOrder(shopGraph), evaluationOrder(shopGraph));
  assert.deepEqual(shopGraph, copy);
});
