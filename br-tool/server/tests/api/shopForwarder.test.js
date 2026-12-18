import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import { DEFAULT_TIMEOUT_MS } from '../../src/shop/forwarder.js';
import { CALLEE_TIMEOUT_MS } from '@chaosgraph/shared/serviceClient.js';
import { CLIENT_TIMEOUT_MS } from '../../../shop/src/api.js';

const config = loadConfig({ NODE_ENV: 'test', PORT: '0' });
let gateway;
let url;
let seen = [];
let reply; // (req, res) => void, set per test

before(async () => {
  gateway = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: raw, headers: req.headers });
      reply(req, res);
    });
  });
  await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${gateway.address().port}`;
});

after(() => {
  gateway.closeAllConnections();
  gateway.close();
});

const appFor = (shop = {}) => createApp(config, { shop: { gatewayUrl: url, ...shop } });
const answer = (status, body) => (_req, res) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

test('forwards the four allowlisted routes and passes status and body through', async () => {
  const app = appFor();
  const cases = [
    ['get', '/browse/products'],
    ['get', '/admin/stats'],
    ['post', '/cart/add', { cartId: 'c1', productId: 'p1', qty: 2 }],
    ['post', '/cart/checkout', { cartId: 'c1' }],
  ];
  for (const [method, path, body] of cases) {
    seen = [];
    reply = answer(200, { path });
    const res = await request(app)[method](`/shop-api${path}`).send(body);
    assert.equal(res.status, 200, path);
    assert.deepEqual(res.body, { path });
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(seen[0].method, method.toUpperCase());
    assert.equal(seen[0].url, path);
    if (body) assert.deepEqual(JSON.parse(seen[0].body), body);
  }
});

test('gateway error statuses pass through', async () => {
  for (const status of [400, 500, 502, 503]) {
    reply = answer(status, { error: { code: 'X', message: 'from gateway' } });
    const res = await request(appFor()).get('/shop-api/browse/products');
    assert.equal(res.status, status);
    assert.equal(res.body.error.message, 'from gateway');
  }
});

test('query strings and client headers are not forwarded', async () => {
  seen = [];
  reply = answer(200, {});
  await request(appFor()).get('/shop-api/admin/stats?x=/chaos').set('Authorization', 'secret');
  assert.equal(seen[0].url, '/admin/stats');
  assert.equal(seen[0].headers.authorization, undefined);
});

test('nothing outside the allowlist reaches the gateway, /chaos included', async () => {
  seen = [];
  reply = answer(200, {});
  const app = appFor();
  const attempts = [
    ['post', '/shop-api/chaos'],
    ['get', '/shop-api/health'],
    ['post', '/shop-api/browse/products'],
    ['get', '/shop-api/cart/add'],
    ['delete', '/shop-api/cart/checkout'],
    ['post', '/shop-api/cart/%2e%2e/chaos'],
    ['post', '/shop-api/cart/..%2fchaos'],
    ['get', '/shop-api/browse/products/extra'],
  ];
  for (const [method, path] of attempts) {
    const res = await request(app)[method](path).send({ type: 'kill' });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  }
  assert.equal(seen.length, 0);
});

test('invalid bodies are rejected before the gateway is called', async () => {
  seen = [];
  const app = appFor();
  const bad = [
    {},
    [],
    { cartId: 'c1', productId: 'p1' },
    { cartId: '../x', productId: 'p1', qty: 1 },
    { cartId: 'c1', productId: 'p1', qty: 0 },
    { cartId: 'c1', productId: 'p1', qty: 1.5 },
    { cartId: 'c1', productId: 'p1', qty: 100 },
    { cartId: 'c1', productId: 'p1', qty: '1' },
    { cartId: 'c'.repeat(65), productId: 'p1', qty: 1 },
    { cartId: 'c1', productId: 'p1', qty: 1, extra: true },
  ];
  for (const body of bad) {
    const res = await request(app).post('/shop-api/cart/add').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error.code, 'INVALID_BODY');
  }
  const form = await request(app).post('/shop-api/cart/checkout').type('form').send('cartId=c1');
  assert.equal(form.status, 415);
  const broken = await request(app).post('/shop-api/cart/add').type('json').send('{bad');
  assert.equal(broken.status, 400);
  assert.equal(seen.length, 0);
});

test('a hanging gateway is a 504 GATEWAY_TIMEOUT, also when only the body stalls', async () => {
  for (const hang of [() => {}, (_req, res) => { res.writeHead(200); res.write('{'); }]) {
    reply = hang;
    const res = await request(appFor({ timeoutMs: 100 })).get('/shop-api/browse/products');
    assert.equal(res.status, 504);
    assert.equal(res.body.error.code, 'GATEWAY_TIMEOUT');
  }
  gateway.closeAllConnections();
});

test('a reset or refused connection is a 502 GATEWAY_UNREACHABLE', async () => {
  reply = (req) => req.socket.destroy();
  const reset = await request(appFor()).get('/shop-api/admin/stats');
  assert.equal(reset.status, 502);
  assert.equal(reset.body.error.code, 'GATEWAY_UNREACHABLE');

  const refused = await request(appFor({ gatewayUrl: 'http://127.0.0.1:1' })).get('/shop-api/admin/stats');
  assert.equal(refused.status, 502);
  assert.equal(refused.body.error.code, 'GATEWAY_UNREACHABLE');
});

test('a non-JSON answer is a 502 GATEWAY_BAD_RESPONSE', async () => {
  reply = answer(200, '<html>');
  const res = await request(appFor()).get('/shop-api/admin/stats');
  assert.equal(res.status, 502);
  assert.equal(res.body.error.code, 'GATEWAY_BAD_RESPONSE');
});

test('serves the storefront and the shared thresholds', async () => {
  const app = appFor();
  const page = await request(app).get('/shop/');
  assert.equal(page.status, 200);
  assert.match(page.text, /src="\/shop\/src\/main\.js"/);
  for (const f of ['src/main.js', 'src/api.js', 'src/viewState.js', 'src/components.js', 'styles.css']) {
    assert.equal((await request(app).get(`/shop/${f}`)).status, 200, f);
  }
  const thresholds = await request(app).get('/shop/thresholds.js');
  assert.equal(thresholds.status, 200);
  assert.match(thresholds.text, /export const DEGRADED_P95_MS/);
});

test('timeouts nest: forwarder above every service hop, browser and load generator above that', () => {
  const longestHop = Math.max(...Object.values(CALLEE_TIMEOUT_MS));
  assert.ok(DEFAULT_TIMEOUT_MS > longestHop);
  assert.ok(CLIENT_TIMEOUT_MS > DEFAULT_TIMEOUT_MS);
});
