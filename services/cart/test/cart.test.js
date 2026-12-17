import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServiceClient } from '@chaosgraph/shared/serviceClient.js';
import { createApp as createDbApp } from '../../db/index.js';
import { createApp as createPaymentApp } from '../../payment/index.js';
import { createApp, loadManifest } from '../index.js';

// Real db, payment and the service under test, each on an ephemeral port. The real shop is never started.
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

// A port nothing listens on: bind an ephemeral port, then release it.
async function deadPort() {
  const s = await listen(createDbApp());
  const port = s.address().port;
  await stop(s);
  return port;
}

// cartDbPort lets one test point only the cart's own db calls somewhere else than payment's db.
async function start({ cartDbPort } = {}) {
  const db = await listen(createDbApp());
  const dbPort = db.address().port; // captured now: address() is null once the server is closed
  const payment = await listen(createPaymentApp({ client: createServiceClient({ resolvePort: () => dbPort }) }));
  const paymentPort = payment.address().port;
  const ports = { db: cartDbPort ?? dbPort, payment: paymentPort };
  const svc = await listen(createApp({ client: createServiceClient({ resolvePort: (name) => ports[name] }) }));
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
  return {
    get: (p) => call(svcBase, 'GET', p),
    add: (b) => call(svcBase, 'POST', '/cart/add', b),
    checkout: (b) => call(svcBase, 'POST', '/cart/checkout', b),
    dbGet: (p) => call(dbBase, 'GET', p),
    dbPut: (p, b) => call(dbBase, 'PUT', p, b),
    stopDb: () => stop(db),
    stopPayment: () => stop(payment),
  };
}

test('add: creates the cart, merges qty for the same product, appends a different product', async () => {
  const shop = await start();
  const first = await shop.add({ cartId: 'c1', productId: 'p1', qty: 2 });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.items, [{ productId: 'p1', qty: 2 }]);
  const merged = await shop.add({ cartId: 'c1', productId: 'p1', qty: 3 });
  assert.deepEqual(merged.body.items, [{ productId: 'p1', qty: 5 }]);
  const appended = await shop.add({ cartId: 'c1', productId: 'p2', qty: 1 });
  assert.deepEqual(appended.body.items, [{ productId: 'p1', qty: 5 }, { productId: 'p2', qty: 1 }]);
  assert.deepEqual((await shop.dbGet('/carts/c1')).body.items, appended.body.items);
});

test('add: db stopped returns 502 or 504 within 1.5 s', async () => {
  const shop = await start();
  await shop.stopDb();
  const t0 = performance.now();
  const r = await shop.add({ cartId: 'c1', productId: 'p1', qty: 1 });
  assert.ok(performance.now() - t0 < 1500, 'responded within about 1 s');
  assert.ok([502, 504].includes(r.status), `status ${r.status}`);
});

test('add validation: bad cartId, productId or qty returns 400', async () => {
  const shop = await start();
  const bad = [
    {},
    { cartId: 42, productId: 'p1', qty: 1 },
    { cartId: 'a/b', productId: 'p1', qty: 1 },
    { cartId: 'c1', productId: '', qty: 1 },
    { cartId: 'c1', productId: 'p1', qty: 0 },
    { cartId: 'c1', productId: 'p1', qty: 1.5 },
    { cartId: 'c1', productId: 'p1', qty: '2' },
  ];
  for (const body of bad) {
    const r = await shop.add(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.error.code, 'INVALID_BODY');
  }
});

test('checkout with payment and db up: 200, correct total, one order recorded, cart emptied', async () => {
  const shop = await start();
  await shop.add({ cartId: 'c1', productId: 'p1', qty: 2 });
  await shop.add({ cartId: 'c1', productId: 'p2', qty: 1 });
  const r = await shop.checkout({ cartId: 'c1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.cartId, 'c1');
  assert.equal(r.body.total, 2 * 4999 + 1999);
  assert.equal(typeof r.body.orderId, 'string');
  assert.equal(typeof r.body.createdAt, 'string');
  assert.deepEqual((await shop.dbGet('/stats')).body, { products: 3, carts: 1, orders: 1 });
  assert.deepEqual((await shop.dbGet('/carts/c1')).body.items, []);
});

test('checkout with payment stopped: 502 or 504, cart untouched', async () => {
  const shop = await start();
  await shop.add({ cartId: 'c1', productId: 'p1', qty: 1 });
  await shop.stopPayment();
  const r = await shop.checkout({ cartId: 'c1' });
  assert.ok([502, 504].includes(r.status), `status ${r.status}`);
  assert.deepEqual((await shop.dbGet('/carts/c1')).body.items, [{ productId: 'p1', qty: 1 }]);
  assert.equal((await shop.dbGet('/stats')).body.orders, 0);
});

test('checkout with db stopped: 5xx', async () => {
  const shop = await start();
  await shop.add({ cartId: 'c1', productId: 'p1', qty: 1 });
  await shop.stopDb();
  const r = await shop.checkout({ cartId: 'c1' });
  assert.ok(r.status >= 500, `status ${r.status}`);
});

test("checkout where cart's own db call fails after payment succeeded: 5xx, order exists (known limit)", async () => {
  const shop = await start({ cartDbPort: await deadPort() });
  await shop.dbPut('/carts/c1', { items: [{ productId: 'p1', qty: 1 }] });
  const r = await shop.checkout({ cartId: 'c1' });
  assert.ok([502, 504].includes(r.status), `status ${r.status}`);
  assert.equal((await shop.dbGet('/stats')).body.orders, 1);
  assert.deepEqual((await shop.dbGet('/carts/c1')).body.items, [{ productId: 'p1', qty: 1 }]);
});

test("checkout of an empty or unknown cart: payment's 4xx passes through", async () => {
  const shop = await start();
  assert.equal((await shop.checkout({})).status, 400);
  assert.equal((await shop.checkout({ cartId: 42 })).status, 400);
  const unknown = await shop.checkout({ cartId: 'missing' });
  assert.equal(unknown.status, 404);
  await shop.dbPut('/carts/empty', { items: [] });
  const empty = await shop.checkout({ cartId: 'empty' });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, 'PAYMENT_REJECTED');
});

test('db stopped: /health reports a high errorRate and DOWN', async () => {
  const shop = await start();
  assert.equal((await shop.add({ cartId: 'c1', productId: 'p1', qty: 1 })).status, 200);
  await shop.stopDb();
  for (let i = 0; i < 6; i++) await shop.add({ cartId: 'c1', productId: 'p1', qty: 1 });
  const { status, body } = await shop.get('/health');
  assert.equal(status, 200);
  assert.equal(body.service, 'cart');
  assert.ok(body.errorRate >= 0.5, `errorRate ${body.errorRate}`);
  assert.equal(body.state, 'DOWN');
  assert.ok(body.deps.db.errorRate >= 0.5);
});

test('manifest matches code: callService literals equal dependsOn, both hard, port matches AGENTS.md', () => {
  const manifest = loadManifest();
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const called = [...new Set([...source.matchAll(/callService\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))].sort();
  assert.deepEqual(called, ['db', 'payment']);
  assert.deepEqual(called, manifest.dependsOn.map((d) => d.service).sort());
  assert.ok(manifest.dependsOn.every((d) => d.type === 'hard'));
  assert.equal(manifest.name, 'cart');
  assert.equal(manifest.port, 4003);
  assert.deepEqual(manifest.groups, []);
});
