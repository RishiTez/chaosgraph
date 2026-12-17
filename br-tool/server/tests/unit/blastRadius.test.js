import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blastRadius } from '../../src/core/blastRadius.js';
import { shopGraph, cyclicGraph } from '../fixtures/graphs.js';

test('blastRadius(db) is the other 7 services', () => {
  const expected = shopGraph.nodes.filter((n) => n !== 'db').sort();
  assert.equal(expected.length, 7);
  assert.deepEqual(blastRadius(shopGraph, 'db'), expected);
});

test('blastRadius(cache) is recommender, browse, gateway', () => {
  assert.deepEqual(blastRadius(shopGraph, 'cache'), ['browse', 'gateway', 'recommender']);
});

test('blastRadius(gateway) is empty', () => {
  assert.deepEqual(blastRadius(shopGraph, 'gateway'), []);
});

test('the target is never in its own result', () => {
  for (const g of [shopGraph, cyclicGraph]) {
    for (const n of g.nodes) assert.ok(!blastRadius(g, n).includes(n));
  }
});

test('terminates on the cyclic fixture, and cycle members reach each other', () => {
  assert.deepEqual(blastRadius(cyclicGraph, 'cache'), ['browse', 'gateway', 'recommender']);
  assert.deepEqual(blastRadius(cyclicGraph, 'recommender'), ['browse', 'cache', 'gateway']);
});

test('unknown target throws', () => {
  assert.throws(() => blastRadius(shopGraph, 'nope'), /unknown target/);
});
