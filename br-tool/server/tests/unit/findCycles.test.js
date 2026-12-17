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

test('an edge to an unknown node throws', () => {
  assert.throws(() => findCycles(g(['a'], [{ from: 'a', to: 'x', type: 'hard' }])), /unknown node/);
});

test('does not mutate its input', () => {
  const copy = structuredClone(cyclicGraph);
  findCycles(cyclicGraph);
  assert.deepEqual(cyclicGraph, copy);
});
