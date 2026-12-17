import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faultToState } from '../../src/core/faultToState.js';

test('kill is DOWN for any intensity', () => {
  for (const intensity of [0, 0.3, 1, 5, undefined]) {
    assert.equal(faultToState({ type: 'kill', intensity }), 'DOWN');
  }
});

for (const type of ['fault', 'packetLoss']) {
  test(`${type}: 0.3 DEGRADED, 0.6 DOWN, 0.04 HEALTHY`, () => {
    assert.equal(faultToState({ type, intensity: 0.3 }), 'DEGRADED');
    assert.equal(faultToState({ type, intensity: 0.6 }), 'DOWN');
    assert.equal(faultToState({ type, intensity: 0.04 }), 'HEALTHY');
  });
}

test('overload: intensity 1 HEALTHY, 2 DEGRADED (p95 600)', () => {
  assert.equal(faultToState({ type: 'overload', intensity: 1 }), 'HEALTHY');
  assert.equal(faultToState({ type: 'overload', intensity: 2 }), 'DEGRADED');
});

test('invalid input throws', () => {
  assert.throws(() => faultToState(null), TypeError);
  assert.throws(() => faultToState({ type: 'nope', intensity: 1 }), TypeError);
  assert.throws(() => faultToState({ type: 'fault', intensity: 1.5 }), TypeError);
  assert.throws(() => faultToState({ type: 'overload', intensity: -1 }), TypeError);
  assert.throws(() => faultToState({ type: 'fault' }), TypeError);
});
