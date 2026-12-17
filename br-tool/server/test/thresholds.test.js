import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as thresholds from '@chaosgraph/shared/thresholds.js';

test('br-server sees the shared thresholds by package name', () => {
  assert.equal(thresholds.DOWN_ERROR_RATE, 0.5);
  assert.equal(thresholds.DEGRADED_ERROR_RATE, 0.05);
  assert.equal(thresholds.DEGRADED_P95_MS, 500);
  assert.equal(thresholds.SOFT_DEP_DOWN_ERROR_RATE, 0.5);
});

test('br-server import is the same module instance as a second import', async () => {
  const again = await import('@chaosgraph/shared/thresholds.js');
  assert.equal(again, thresholds);
});
