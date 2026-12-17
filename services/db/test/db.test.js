import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../index.js';

// Each app listens on an ephemeral port. The real shop is never started.
const servers = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
});

async function start(options) {
  const app = createApp(options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const init = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const r = await fetch(base + path, init);
    return { status: r.status, body: await r.json() };
  };
  return { get: (p) => call('GET', p), put: (p, b) => call('PUT', p, b), post: (p, b) => call('POST', p, b) };
}

const cartBody = { items: [{ productId: 'p1', qty: 2 }] };

test('a PUT followed by a GET returns the stored cart', async () => {
  const db = await start();
  const put = await db.put('/carts/c1', cartBody);
  assert.equal(put.status, 200);
  const got = await db.get('/carts/c1');
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, { id: 'c1', items: cartBody.items });
});

test('/health is HEALTHY with errorRate 0 after successful traffic', async () => {
  const db = await start();
  await db.get('/products');
  await db.put('/carts/c1', cartBody);
  await db.get('/carts/c1');
  const { status, body } = await db.get('/health');
  assert.equal(status, 200);
  assert.equal(body.service, 'db');
  assert.equal(body.state, 'HEALTHY');
  assert.equal(body.errorRate, 0);
  assert.deepEqual(body.deps, {});
});

test('restarting loses data: a second app does not see the first app\'s cart', async () => {
  const first = await start();
  await first.put('/carts/c1', cartBody);
  const second = await start();
  const got = await second.get('/carts/c1');
  assert.equal(got.status, 404);
  assert.equal(got.body.error.code, 'NOT_FOUND');
});

test('products are seeded, listable and gettable; unknown id is 404', async () => {
  const db = await start();
  const list = await db.get('/products');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body) && list.body.length >= 3);
  const one = await db.get(`/products/${list.body[0].id}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.body, list.body[0]);
  const missing = await db.get('/products/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
});

test('PUT /carts/:id with an invalid body is 400 and leaves the cart unchanged', async () => {
  const db = await start();
  await db.put('/carts/c1', cartBody);
  for (const bad of [{}, { items: 'x' }, { items: [{ productId: '', qty: 1 }] }, { items: [{ productId: 'p1', qty: 0 }] }, { items: [{ productId: 'p1', qty: 1.5 }] }]) {
    const r = await db.put('/carts/c1', bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.error.code, 'INVALID_BODY');
  }
  assert.deepEqual((await db.get('/carts/c1')).body.items, cartBody.items);
});

test('POST /orders returns 201 and /stats counts rise', async () => {
  const db = await start();
  const before = (await db.get('/stats')).body;
  assert.ok(before.products >= 3);
  assert.equal(before.orders, 0);
  await db.put('/carts/c1', cartBody);
  const order = await db.post('/orders', { cartId: 'c1', items: cartBody.items, total: 1998 });
  assert.equal(order.status, 201);
  assert.equal(typeof order.body.id, 'string');
  assert.equal(order.body.cartId, 'c1');
  assert.equal(order.body.total, 1998);
  const after = (await db.get('/stats')).body;
  assert.equal(after.orders, 1);
  assert.equal(after.carts, 1);
});

test('POST /orders with an invalid body is 400', async () => {
  const db = await start();
  for (const bad of [{}, { cartId: 1, items: [], total: 1 }, { cartId: 'c1', items: 'x', total: 1 }, { cartId: 'c1', items: [], total: -1 }]) {
    const r = await db.post('/orders', bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.error.code, 'INVALID_BODY');
  }
});

test('manifest declares db on port 4007 with no dependencies', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'db');
  assert.equal(manifest.port, 4007);
  assert.deepEqual(manifest.dependsOn, []);
});

test('an active fault fails routes with 500 but never /health', async () => {
  const db = await start();
  const set = await db.post('/chaos', { type: 'fault', intensity: 1, ttlSec: 30 });
  assert.equal(set.status, 200);
  const r = await db.get('/products');
  assert.equal(r.status, 500);
  const health = await db.get('/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.service, 'db');
});
