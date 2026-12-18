import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountHealth } from '@chaosgraph/shared/health.js';
import { mountChaos } from '@chaosgraph/shared/chaosMiddleware.js';

const servers = [];
after(() => Promise.all(servers.map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); }))));

async function startStub(random) {
  const app = express();
  const { inbound } = mountHealth(app, {
    manifest: { name: 'stub', port: 4999, dependsOn: [], groups: [] },
    dependencyStats: () => ({}),
  });
  mountChaos(app, { random });
  app.get('/ok', (req, res) => res.json({ ok: true }));
  app.get('/never', () => {});
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return { base: `http://127.0.0.1:${server.address().port}`, inbound };
}

const lose = (base) =>
  fetch(`${base}/chaos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'packetLoss', intensity: 1 }),
  });
const settle = () => new Promise((r) => setTimeout(r, 50));
const call = (url) => assert.rejects(fetch(url, { signal: AbortSignal.timeout(100) }));

// random() draws: loss (0 < 1), then reset (< 0.5) or hang.
for (const [branch, draw] of [['reset', 0], ['hang', 0.9]]) {
  test(`packet loss (${branch}) counts each lost request as one error; /health and /chaos do not`, async () => {
    const { base, inbound } = await startStub(() => draw);
    await lose(base);
    await call(`${base}/ok`);
    await (await fetch(`${base}/health`)).json();
    await settle();
    const { count, errorRate } = inbound.stats();
    assert.deepEqual({ count, errorRate }, { count: 1, errorRate: 1 });
  });
}

test('a client disconnect with no injected loss is not recorded', async () => {
  const { base, inbound } = await startStub(() => 0);
  await call(`${base}/never`);
  await settle();
  assert.equal(inbound.stats().count, 0);
});
