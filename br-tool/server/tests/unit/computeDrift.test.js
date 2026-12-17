import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDrift } from '../../src/core/computeDrift.js';

const e = (from, to, type) => (type ? { from, to, type } : { from, to });

test('one extra code edge, one missing code edge and one type mismatch give exactly those three items', () => {
  const code = [e('a', 'b'), e('a', 'c'), e('x', 'y')];
  const manifest = [e('a', 'b', 'hard'), e('a', 'c', 'soft'), e('a', 'gone', 'hard')];
  const observed = [e('a', 'b', 'hard'), e('a', 'c', 'hard')];
  assert.deepEqual(computeDrift(code, manifest, observed), [
    { kind: 'type-mismatch', from: 'a', to: 'c', declared: 'soft', observed: 'hard' },
    { kind: 'stale', from: 'a', to: 'gone' },
    { kind: 'undeclared', from: 'x', to: 'y' },
  ]);
});

test('identical inputs return []', () => {
  const edges = [e('a', 'b', 'hard'), e('b', 'c', 'soft')];
  assert.deepEqual(computeDrift(edges, edges, edges), []);
});

test('observed may be empty or omitted and then no type drift is reported', () => {
  const edges = [e('a', 'b', 'hard')];
  assert.deepEqual(computeDrift(edges, edges, []), []);
  assert.deepEqual(computeDrift(edges, edges), []);
});

test('observed edges without a type produce no type drift', () => {
  assert.deepEqual(computeDrift([e('a', 'b')], [e('a', 'b', 'hard')], [e('a', 'b')]), []);
});

test('malformed edges throw', () => {
  assert.throws(() => computeDrift([{ from: 'a' }], [], []), TypeError);
  assert.throws(() => computeDrift('x', [], []), TypeError);
});
