import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../src/config/env.js';

test('POLL_INTERVAL_MS at or below the probe timeout is rejected at startup', () => {
  for (const value of ['1', '500', '800']) {
    assert.throws(() => loadConfig({ NODE_ENV: 'test', POLL_INTERVAL_MS: value }), /POLL_INTERVAL_MS must be greater than/);
  }
  assert.equal(loadConfig({ NODE_ENV: 'test', POLL_INTERVAL_MS: '801' }).pollIntervalMs, 801);
});
