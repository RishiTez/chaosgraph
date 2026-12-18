import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import express from 'express';
import { createServiceClient } from '@chaosgraph/shared/serviceClient.js';
import { createApp, loadManifest } from '../index.js';

// Stub browse, cart and admin plus the gateway under test, each on an ephemeral port.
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

function stubBrowse() {
  const app = express();
  app.get('/products', (req, res) => res.json({ products: [{ id: 'p1' }] }));
  return app;
}

function stubCart() {
  const app = express();
  app.use(express.json());
  app.post('/cart/add', (req, res) => {
    if (req.body?.productId === 'bad') return res.status(400).json({ error: { code: 'BAD', message: 'bad product' } });
    return res.json({ added: req.body });
  });
  return app;
}

function stubAdmin() {
  const app = express();
  app.get('/admin/stats', (req, res) => res.json({ orders: 3 }));
  return app;
}

async function start({ gatewayOptions = {} } = {}) {
  const browse = await listen(stubBrowse());
  const cart = await listen(stubCart());
  const admin = await listen(stubAdmin());
  const ports = { browse: browse.address().port, cart: cart.address().port, admin: admin.address().port };
  const gw = await listen(
    createApp({ client: createServiceClient({ resolvePort: (name) => ports[name] }), ...gatewayOptions }),
  );
  const base = `http://127.0.0.1:${gw.address().port}`;
  const call = async (method, path, body) => {
    const init = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const r = await fetch(base + path, init);
    return { status: r.status, body: await r.json() };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, body) => call('POST', p, body),
    stopBrowse: () => stop(browse),
    stopCart: () => stop(cart),
    stopAdmin: () => stop(admin),
  };
}

test('all up: each route is proxied, POST body forwarded, browse prefix stripped', async () => {
  const shop = await start();
  const b = await shop.get('/browse/products');
  assert.equal(b.status, 200);
  assert.deepEqual(b.body, { products: [{ id: 'p1' }] });
  const c = await shop.post('/cart/add', { productId: 'p1', qty: 2 });
  assert.equal(c.status, 200);
  assert.deepEqual(c.body, { added: { productId: 'p1', qty: 2 } });
  const a = await shop.get('/admin/stats');
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { orders: 3 });
});

test('browse stopped: /browse is 502, /cart and /admin still work, gateway is not DOWN', async () => {
  const shop = await start();
  await shop.stopBrowse();

  const b = await shop.get('/browse/products');
  assert.equal(b.status, 502);
  assert.equal(b.body.error.code, 'UPSTREAM_UNAVAILABLE');

  for (let i = 0; i < 3; i++) {
    assert.equal((await shop.post('/cart/add', { productId: 'p1' })).status, 200);
    assert.equal((await shop.get('/admin/stats')).status, 200);
  }

  const h = await shop.get('/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.service, 'gateway');
  assert.notEqual(h.body.state, 'DOWN');
});

test('all three stopped: every route is 502 and /health reports DOWN', async () => {
  const shop = await start();
  await shop.stopBrowse();
  await shop.stopCart();
  await shop.stopAdmin();

  assert.equal((await shop.get('/browse/products')).status, 502);
  assert.equal((await shop.post('/cart/add', { productId: 'p1' })).status, 502);
  assert.equal((await shop.get('/admin/stats')).status, 502);

  const h = await shop.get('/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.state, 'DOWN');
});

test('upstream 4xx passes through with its status instead of becoming 502', async () => {
  const shop = await start();
  const r = await shop.post('/cart/add', { productId: 'bad' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'UPSTREAM_REJECTED');
});

test('unknown path: 404 with the JSON error shape', async () => {
  const shop = await start();
  const r = await shop.get('/nope');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'NOT_FOUND');
});

test('only the four shop routes are forwarded: upstream /chaos and /health are unreachable', async () => {
  const seen = [];
  const spy = express();
  spy.use((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.json({});
  });
  const upstream = await listen(spy);
  const gw = await listen(
    createApp({ client: createServiceClient({ resolvePort: () => upstream.address().port }) }),
  );
  // http.request, not fetch: fetch would collapse the dot segments before sending them.
  const status = (method, path) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: gw.address().port, method, path }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });

  for (const path of [
    '/browse/chaos',
    '/browse/health',
    '/cart/%2e%2e/chaos',
    '/cart/../chaos',
    '/admin/%2E%2E/health',
    '/browse/products/%2e%2e/chaos',
    '/browse/products/../chaos',
    '/cart',
    '/admin/other',
  ]) {
    for (const method of ['GET', 'POST']) assert.equal(await status(method, path), 404, `${method} ${path}`);
  }
  assert.equal(await status('POST', '/browse/products'), 404);
  assert.equal(await status('GET', '/cart/add'), 404);
  assert.deepEqual(seen, []);

  assert.equal(await status('GET', '/browse/products?x=/../chaos'), 200);
  assert.deepEqual(seen, ['GET /products']);
});

test('manifest: three soft dependencies and the exact redundancy group', () => {
  const m = loadManifest();
  assert.equal(m.name, 'gateway');
  assert.equal(m.port, 4000);
  assert.deepEqual(
    m.dependsOn.map((d) => [d.service, d.type]).sort(),
    [['admin', 'soft'], ['browse', 'soft'], ['cart', 'soft']],
  );
  assert.deepEqual(m.groups, [{ requireAtLeastOne: ['admin', 'browse', 'cart'] }]);
});

test('/health is never faulted by an active chaos fault', async () => {
  const shop = await start();
  const set = await shop.post('/chaos', { type: 'fault', intensity: 1, ttlSec: 5 });
  assert.equal(set.status, 200);
  assert.equal((await shop.get('/admin/stats')).status, 500);
  assert.equal((await shop.get('/health')).status, 200);
  assert.equal((await shop.post('/chaos', {})).status, 200); // clear
});
