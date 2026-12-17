import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildGraph } from '../../src/core/buildGraph.js';
import { shopGraph, cyclicGraph } from '../fixtures/graphs.js';

const servicesDir = fileURLToPath(new URL('../../../../services/', import.meta.url));
const manifests = readdirSync(servicesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => JSON.parse(readFileSync(path.join(servicesDir, d.name, 'manifest.json'), 'utf8')));

test('buildGraph on the 8 shop manifests deep-equals the shop fixture', () => {
  assert.equal(manifests.length, 8);
  assert.deepEqual(buildGraph(manifests), shopGraph);
  assert.equal(shopGraph.nodes.length, 8);
  assert.equal(shopGraph.edges.length, 12);
});

test('buildGraph does not depend on manifest order', () => {
  assert.deepEqual(buildGraph([...manifests].reverse()), shopGraph);
});

test('cyclic fixture differs from the shop by exactly one edge', () => {
  assert.deepEqual(cyclicGraph.nodes, shopGraph.nodes);
  assert.deepEqual(cyclicGraph.groups, shopGraph.groups);
  const key = (e) => `${e.from}>${e.to}:${e.type}`;
  const shop = new Set(shopGraph.edges.map(key));
  const cyc = new Set(cyclicGraph.edges.map(key));
  assert.equal(cyclicGraph.edges.length, shopGraph.edges.length + 1);
  assert.deepEqual([...shop].filter((k) => !cyc.has(k)), []);
  assert.deepEqual([...cyc].filter((k) => !shop.has(k)), ['cache>recommender:hard']);
});

test('buildGraph does not mutate its input', () => {
  const copy = structuredClone(manifests);
  buildGraph(manifests);
  assert.deepEqual(manifests, copy);
});

test('buildGraph rejects invalid input', () => {
  const m = (o) => ({ name: 'a', dependsOn: [], groups: [], ...o });
  assert.throws(() => buildGraph('x'), /array/);
  assert.throws(() => buildGraph([m({}), m({})]), /duplicate/);
  assert.throws(() => buildGraph([m({ dependsOn: [{ service: 'zz', type: 'hard' }] })]), /unknown service/);
  assert.throws(
    () => buildGraph([m({ dependsOn: [{ service: 'b', type: 'maybe' }] }), m({ name: 'b' })]),
    /invalid type/,
  );
  assert.throws(
    () => buildGraph([m({ groups: [{ requireAtLeastOne: ['b'] }] }), m({ name: 'b' })]),
    /not one of its dependencies/,
  );
});
