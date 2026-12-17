import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as thresholds from '@chaosgraph/shared/thresholds.js';

test('thresholds match AGENTS.md 4.3', () => {
  assert.equal(thresholds.DOWN_ERROR_RATE, 0.5);
  assert.equal(thresholds.DEGRADED_ERROR_RATE, 0.05);
  assert.equal(thresholds.DEGRADED_P95_MS, 500);
  assert.equal(thresholds.SOFT_DEP_DOWN_ERROR_RATE, 0.5);
});

test('thresholds exports constants only', () => {
  assert.deepEqual(Object.keys(thresholds).sort(), [
    'DEGRADED_ERROR_RATE',
    'DEGRADED_P95_MS',
    'DOWN_ERROR_RATE',
    'SOFT_DEP_DOWN_ERROR_RATE',
  ]);
  for (const value of Object.values(thresholds)) {
    assert.equal(typeof value, 'number');
  }
});
