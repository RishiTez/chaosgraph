import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServiceClient } from '@chaosgraph/shared/serviceClient.js';
import { createApp as createDbApp } from '../../db/index.js';
import { createApp, loadManifest } from '../index.js';

// Real db and the service under test, each on an ephemeral port. The real shop is never started.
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

async function start() {
  const db = await listen(createDbApp());
  const dbPort = db.address().port; // captured now: address() is null once the server is closed
  const client = createServiceClient({ resolvePort: () => dbPort });
  const svc = await listen(createApp({ client }));
  const base = `http://127.0.0.1:${svc.address().port}`;
  const call = async (method, path, body) => {
    const init = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const r = await fetch(base + path, init);
    return { status: r.status, body: await r.json() };
  };
  const stopDb = () => new Promise((resolve) => (db.closeAllConnections(), db.close(resolve)));
  return { get: (p) => call('GET', p), put: (p, b) => call('PUT', p, b), stopDb };
}

test('db up: PUT then GET /views/p1 returns 200 with the stored count', async () => {
  const cache = await start();
  const put = await cache.put('/views/p1', { views: 5 });
  assert.equal(put.status, 200);
  assert.deepEqual(put.body, { productId: 'p1', views: 5 });
  const got = await cache.get('/views/p1');
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, { productId: 'p1', views: 5 });
});

test('db up: GET of a product never set returns 0 views', async () => {
  const cache = await start();
  const got = await cache.get('/views/p2');
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, { productId: 'p2', views: 0 });
});

test('db stopped: both routes return 502 or 504 within 1.5 s', async () => {
  const cache = await start();
  await cache.stopDb();
  for (const run of [() => cache.get('/views/p1'), () => cache.put('/views/p1', { views: 1 })]) {
    const t0 = performance.now();
    const r = await run();
    assert.ok(performance.now() - t0 < 1500, 'responded within about 1 s');
    assert.ok([502, 504].includes(r.status), `status ${r.status}`);
  }
});

test('db stopped: /health reports a high errorRate and DOWN', async () => {
  const cache = await start();
  assert.equal((await cache.get('/views/p1')).status, 200);
  await cache.stopDb();
  for (let i = 0; i < 3; i++) await cache.get('/views/p1');
  const { status, body } = await cache.get('/health');
  assert.equal(status, 200);
  assert.equal(body.service, 'cache');
  assert.ok(body.errorRate >= 0.5, `errorRate ${body.errorRate}`);
  assert.equal(body.state, 'DOWN');
  assert.ok(body.deps.db.errorRate >= 0.5);
});

test('manifest matches code: callService literals equal dependsOn, port matches AGENTS.md', () => {
  const manifest = loadManifest();
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const called = [...new Set([...source.matchAll(/callService\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))].sort();
  assert.deepEqual(called, manifest.dependsOn.map((d) => d.service).sort());
  assert.deepEqual(manifest.dependsOn, [{ service: 'db', type: 'hard' }]);
  assert.equal(manifest.name, 'cache');
  assert.equal(manifest.port, 4006);
  assert.deepEqual(manifest.groups, []);
});

test('validation: unknown product is 404, bad views is 400, bad id is 400, unknown route is 404', async () => {
  const cache = await start();
  assert.equal((await cache.get('/views/nope')).status, 404);
  assert.equal((await cache.put('/views/p1', { views: -1 })).status, 400);
  assert.equal((await cache.put('/views/p1', { views: 1.5 })).status, 400);
  assert.equal((await cache.put('/views/p1', {})).status, 400);
  assert.equal((await cache.get('/views/a%2Fb')).status, 400);
  const missing = await cache.get('/nothing');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
});
