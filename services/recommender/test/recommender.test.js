import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServiceClient } from '@chaosgraph/shared/serviceClient.js';
import { createApp as createDbApp } from '../../db/index.js';
import { createApp as createCacheApp } from '../../cache/index.js';
import { createApp, loadManifest } from '../index.js';

// Real db, cache and the service under test, each on an ephemeral port. The real shop is never started.
const servers = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((resolve) => (s.closeAllConnections(), s.close(resolve)))));
});

async function listen(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return server;
}

const stop = (server) => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)));

async function start() {
  const db = await listen(createDbApp());
  const dbPort = db.address().port; // captured now: address() is null once the server is closed
  const cache = await listen(createCacheApp({ client: createServiceClient({ resolvePort: () => dbPort }) }));
  const cachePort = cache.address().port;
  const svc = await listen(createApp({ client: createServiceClient({ resolvePort: () => cachePort }) }));
  const svcBase = `http://127.0.0.1:${svc.address().port}`;
  const cacheBase = `http://127.0.0.1:${cachePort}`;
  const call = async (base, method, path, body) => {
    const init = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const r = await fetch(base + path, init);
    return { status: r.status, body: await r.json() };
  };
  return {
    get: (p) => call(svcBase, 'GET', p),
    setViews: (id, views) => call(cacheBase, 'PUT', `/views/${id}`, { views }),
    stopDb: () => stop(db),
    stopCache: () => stop(cache),
  };
}

test('cache up: GET /recommend returns 200 with all three product ids, most viewed first', async () => {
  const shop = await start();
  await shop.setViews('p1', 1);
  await shop.setViews('p2', 9);
  await shop.setViews('p3', 5);
  const r = await shop.get('/recommend');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { productIds: ['p2', 'p3', 'p1'] });
});

test('cache up, no views yet: ties are broken by product id', async () => {
  const shop = await start();
  const r = await shop.get('/recommend');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { productIds: ['p1', 'p2', 'p3'] });
});

test('cache stopped: GET /recommend returns 502 or 504 within 1.5 s', async () => {
  const shop = await start();
  await shop.stopCache();
  const t0 = performance.now();
  const r = await shop.get('/recommend');
  assert.ok(performance.now() - t0 < 1500, 'responded within about 1 s');
  assert.ok([502, 504].includes(r.status), `status ${r.status}`);
  assert.equal(typeof r.body.error.code, 'string');
});

test('cache up but db stopped: GET /recommend returns 5xx (hard chain through cache)', async () => {
  const shop = await start();
  await shop.stopDb();
  const r = await shop.get('/recommend');
  assert.ok(r.status >= 500, `status ${r.status}`);
});

test('cache stopped: /health reports a high errorRate and DOWN', async () => {
  const shop = await start();
  assert.equal((await shop.get('/recommend')).status, 200);
  await shop.stopCache();
  for (let i = 0; i < 6; i++) await shop.get('/recommend');
  const { status, body } = await shop.get('/health');
  assert.equal(status, 200);
  assert.equal(body.service, 'recommender');
  assert.ok(body.errorRate >= 0.5, `errorRate ${body.errorRate}`);
  assert.equal(body.state, 'DOWN');
  assert.ok(body.deps.cache.errorRate >= 0.5);
});

test('manifest matches code: callService literals equal dependsOn, port matches AGENTS.md', () => {
  const manifest = loadManifest();
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const called = [...new Set([...source.matchAll(/callService\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))].sort();
  assert.deepEqual(called, manifest.dependsOn.map((d) => d.service).sort());
  assert.deepEqual(manifest.dependsOn, [{ service: 'cache', type: 'hard' }]);
  assert.equal(manifest.name, 'recommender');
  assert.equal(manifest.port, 4005);
  assert.deepEqual(manifest.groups, []);
});

test('unknown route returns 404 JSON', async () => {
  const shop = await start();
  const r = await shop.get('/nothing');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'NOT_FOUND');
});
