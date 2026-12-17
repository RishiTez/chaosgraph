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
  const svcBase = `http://127.0.0.1:${svc.address().port}`;
  const dbBase = `http://127.0.0.1:${dbPort}`;
  const call = async (base, method, path, body) => {
    const init = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const r = await fetch(base + path, init);
    return { status: r.status, body: await r.json() };
  };
  const stopDb = () => new Promise((resolve) => (db.closeAllConnections(), db.close(resolve)));
  return {
    get: (p) => call(svcBase, 'GET', p),
    pay: (b) => call(svcBase, 'POST', '/pay', b),
    dbGet: (p) => call(dbBase, 'GET', p),
    dbPut: (p, b) => call(dbBase, 'PUT', p, b),
    stopDb,
  };
}

const cart = { items: [{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 1 }] };

test('db up: POST /pay returns 200, prices the cart itself and records one order', async () => {
  const payment = await start();
  await payment.dbPut('/carts/c1', cart);
  const r = await payment.pay({ cartId: 'c1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.cartId, 'c1');
  assert.equal(r.body.total, 2 * 4999 + 1999);
  assert.equal(typeof r.body.orderId, 'string');
  assert.equal(typeof r.body.createdAt, 'string');
  assert.deepEqual((await payment.dbGet('/stats')).body, { products: 3, carts: 1, orders: 1 });
});

test('a caller-supplied total is ignored', async () => {
  const payment = await start();
  await payment.dbPut('/carts/c1', cart);
  const r = await payment.pay({ cartId: 'c1', total: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 11997);
});

test('db stopped: POST /pay returns 502 or 504 within 1.5 s', async () => {
  const payment = await start();
  await payment.stopDb();
  const t0 = performance.now();
  const r = await payment.pay({ cartId: 'c1' });
  assert.ok(performance.now() - t0 < 1500, 'responded within about 1 s');
  assert.ok([502, 504].includes(r.status), `status ${r.status}`);
});

test('db stopped: /health reports a high errorRate and DOWN', async () => {
  const payment = await start();
  await payment.dbPut('/carts/c1', cart);
  assert.equal((await payment.pay({ cartId: 'c1' })).status, 200);
  await payment.stopDb();
  for (let i = 0; i < 6; i++) await payment.pay({ cartId: 'c1' });
  const { status, body } = await payment.get('/health');
  assert.equal(status, 200);
  assert.equal(body.service, 'payment');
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
  assert.equal(manifest.name, 'payment');
  assert.equal(manifest.port, 4004);
  assert.deepEqual(manifest.groups, []);
});

test('validation: missing cartId 400, unknown cart 404, empty cart 400, unknown route 404', async () => {
  const payment = await start();
  assert.equal((await payment.pay({})).status, 400);
  assert.equal((await payment.pay({ cartId: 42 })).status, 400);
  assert.equal((await payment.pay({ cartId: 'missing' })).status, 404);
  await payment.dbPut('/carts/empty', { items: [] });
  const empty = await payment.pay({ cartId: 'empty' });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, 'EMPTY_CART');
  const missing = await payment.get('/nothing');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
});
