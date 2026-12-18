import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCycles } from '../../src/core/findCycles.js';
import { shopGraph, cyclicGraph } from '../fixtures/graphs.js';

const g = (nodes, edges) => ({ nodes, edges, groups: {} });

test('shop fixture has no cycles', () => {
  assert.deepEqual(findCycles(shopGraph), []);
});

test('cyclic fixture has exactly cache -> recommender -> cache with severity error', () => {
  assert.deepEqual(findCycles(cyclicGraph), [
    { path: ['cache', 'recommender', 'cache'], severity: 'error' },
  ]);
});

test('a soft-only cycle is a warning', () => {
  const graph = g(['a', 'b'], [
    { from: 'a', to: 'b', type: 'soft' },
    { from: 'b', to: 'a', type: 'soft' },
  ]);
  assert.deepEqual(findCycles(graph), [{ path: ['a', 'b', 'a'], severity: 'warning' }]);
});

test('one hard edge anywhere on the path makes it an error', () => {
  const graph = g(['a', 'b', 'c'], [
    { from: 'a', to: 'b', type: 'soft' },
    { from: 'b', to: 'c', type: 'soft' },
    { from: 'c', to: 'a', type: 'hard' },
  ]);
  assert.deepEqual(findCycles(graph), [{ path: ['a', 'b', 'c', 'a'], severity: 'error' }]);
});

test('a self-loop is found', () => {
  const graph = g(['a'], [{ from: 'a', to: 'a', type: 'hard' }]);
  assert.deepEqual(findCycles(graph), [{ path: ['a', 'a'], severity: 'error' }]);
});

test('two disjoint cycles are both found', () => {
  const graph = g(['a', 'b', 'c', 'd'], [
    { from: 'a', to: 'b', type: 'hard' },
    { from: 'b', to: 'a', type: 'hard' },
    { from: 'c', to: 'd', type: 'soft' },
    { from: 'd', to: 'c', type: 'soft' },
  ]);
  assert.deepEqual(findCycles(graph), [
    { path: ['a', 'b', 'a'], severity: 'error' },
    { path: ['c', 'd', 'c'], severity: 'warning' },
  ]);
});

test('the path excludes nodes that merely lead into the cycle', () => {
  const graph = g(['a', 'b', 'c'], [
    { from: 'a', to: 'b', type: 'hard' },
    { from: 'b', to: 'c', type: 'hard' },
    { from: 'c', to: 'b', type: 'hard' },
  ]);
  assert.deepEqual(findCycles(graph), [{ path: ['b', 'c', 'b'], severity: 'error' }]);
});

test('a hard cycle overlapping an already-explored soft cycle is still an error', () => {
  const graph = g(['a', 'b', 'c'], [
    { from: 'a', to: 'b', type: 'soft' },
    { from: 'b', to: 'a', type: 'soft' },
    { from: 'a', to: 'c', type: 'hard' },
    { from: 'c', to: 'b', type: 'soft' },
  ]);
  assert.deepEqual(findCycles(graph), [
    { path: ['a', 'b', 'a'], severity: 'warning' },
    { path: ['a', 'c', 'b', 'a'], severity: 'error' },
  ]);
});

test('every hard edge that lies on a cycle appears in an error cycle (all 3-node graphs)', () => {
  const nodes = ['a', 'b', 'c'];
  const pairs = nodes.flatMap((from) => nodes.map((to) => ({ from, to })));
  // Each ordered pair is absent, soft or hard.
  for (let code = 0; code < 3 ** pairs.length; code++) {
    const edges = [];
    pairs.forEach((pair, i) => {
      const kind = Math.floor(code / 3 ** i) % 3;
      if (kind) edges.push({ ...pair, type: kind === 2 ? 'hard' : 'soft' });
    });
    const reaches = (from, to, seen = new Set()) =>
      from === to || (!seen.has(from) && !!seen.add(from) && edges.some((e) => e.from === from && reaches(e.to, to, seen)));
    const errors = findCycles(g(nodes, edges)).filter((c) => c.severity === 'error');
    for (const e of edges.filter((x) => x.type === 'hard' && reaches(x.to, x.from))) {
      assert.ok(
        errors.some(({ path }) => path.some((n, i) => n === e.from && path[i + 1] === e.to)),
        `${e.from} -> ${e.to} missed in ${JSON.stringify(edges)}`,
      );
    }
  }
});

test('an edge to an unknown node throws', () => {
  assert.throws(() => findCycles(g(['a'], [{ from: 'a', to: 'x', type: 'hard' }])), /unknown node/);
});

test('does not mutate its input', () => {
  const copy = structuredClone(cyclicGraph);
  findCycles(cyclicGraph);
  assert.deepEqual(cyclicGraph, copy);
});
