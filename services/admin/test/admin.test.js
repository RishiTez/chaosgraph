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
  const get = async (path, origin = base) => {
    const r = await fetch(origin + path);
    return { status: r.status, body: await r.json() };
  };
  const dbBase = `http://127.0.0.1:${dbPort}`;
  const stopDb = () => new Promise((resolve) => (db.closeAllConnections(), db.close(resolve)));
  return { get, dbGet: (p) => get(p, dbBase), stopDb };
}

test('db up: GET /admin/stats returns 200 equal to db /stats', async () => {
  const admin = await start();
  const got = await admin.get('/admin/stats');
  assert.equal(got.status, 200);
  const direct = await admin.dbGet('/stats');
  assert.deepEqual(got.body, direct.body);
  assert.deepEqual(got.body, { products: 3, carts: 0, orders: 0 });
});

test('db stopped: GET /admin/stats returns 502 or 504 within 1.5 s', async () => {
  const admin = await start();
  await admin.stopDb();
  const t0 = performance.now();
  const r = await admin.get('/admin/stats');
  assert.ok(performance.now() - t0 < 1500, 'responded within about 1 s');
  assert.ok([502, 504].includes(r.status), `status ${r.status}`);
});

test('db stopped: /health reports a high errorRate and DOWN', async () => {
  const admin = await start();
  assert.equal((await admin.get('/admin/stats')).status, 200);
  await admin.stopDb();
  for (let i = 0; i < 3; i++) await admin.get('/admin/stats');
  const { status, body } = await admin.get('/health');
  assert.equal(status, 200);
  assert.equal(body.service, 'admin');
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
  assert.equal(manifest.name, 'admin');
  assert.equal(manifest.port, 4001);
  assert.deepEqual(manifest.groups, []);
});

test('an unknown route returns a 404 JSON error', async () => {
  const admin = await start();
  const r = await admin.get('/nothing');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'NOT_FOUND');
});
