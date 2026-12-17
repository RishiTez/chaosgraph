import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { createServiceClient } from '@chaosgraph/shared/serviceClient.js';
import { createApp as createDbApp } from '../../db/index.js';
import { createApp as createCacheApp } from '../../cache/index.js';
import { createApp as createRecommenderApp } from '../../recommender/index.js';
import { createApp, loadManifest } from '../index.js';

// Real db, cache, recommender and the service under test, each on an ephemeral port.
// The real shop is never started.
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

// recommenderApp: optional replacement for the real recommender (a stub).
async function start({ recommenderApp } = {}) {
  const db = await listen(createDbApp());
  const dbPort = db.address().port; // captured now: address() is null once the server is closed
  const cache = await listen(createCacheApp({ client: createServiceClient({ resolvePort: () => dbPort }) }));
  const cachePort = cache.address().port;
  const recommender = await listen(
    recommenderApp ?? createRecommenderApp({ client: createServiceClient({ resolvePort: () => cachePort }) }),
  );
  const ports = { db: dbPort, cache: cachePort, recommender: recommender.address().port };
  const svc = await listen(createApp({ client: createServiceClient({ resolvePort: (name) => ports[name] }) }));
  const base = `http://127.0.0.1:${svc.address().port}`;
  const cacheBase = `http://127.0.0.1:${cachePort}`;
  const call = async (b, method, path, body) => {
    const init = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const r = await fetch(b + path, init);
    return { status: r.status, body: await r.json() };
  };
  return {
    get: (p) => call(base, 'GET', p),
    setViews: (id, views) => call(cacheBase, 'PUT', `/views/${id}`, { views }),
    stopDb: () => stop(db),
    stopCache: () => stop(cache),
    stopRecommender: () => stop(recommender),
  };
}

const IDS = ['p1', 'p2', 'p3'];
const productIds = (body) => body.products.map((p) => p.id).sort();

test('all up: 200 with products, ranked recommendations and views', async () => {
  const shop = await start();
  await shop.setViews('p1', 1);
  await shop.setViews('p2', 9);
  await shop.setViews('p3', 5);
  const r = await shop.get('/products');
  assert.equal(r.status, 200);
  assert.deepEqual(productIds(r.body), IDS);
  assert.deepEqual(r.body.products[0], { id: 'p1', name: 'Keyboard', priceCents: 4999 });
  assert.deepEqual(r.body.recommendations, ['p2', 'p3', 'p1']);
  assert.deepEqual(r.body.views, { p1: 1, p2: 9, p3: 5 });
});

test('recommender stopped: 200 without recommendations, errorRate 0, /health DEGRADED', async () => {
  const shop = await start();
  await shop.stopRecommender();
  for (let i = 0; i < 6; i++) {
    const r = await shop.get('/products');
    assert.equal(r.status, 200);
    assert.deepEqual(productIds(r.body), IDS);
    assert.equal('recommendations' in r.body, false);
    assert.deepEqual(Object.keys(r.body.views).sort(), IDS);
  }
  const { status, body } = await shop.get('/health');
  assert.equal(status, 200);
  assert.equal(body.service, 'browse');
  assert.equal(body.errorRate, 0);
  assert.equal(body.state, 'DEGRADED');
  assert.ok(body.deps.recommender.errorRate >= 0.5, `recommender errorRate ${body.deps.recommender.errorRate}`);
});

test('cache stopped: 200 with products only (recommender fails through cache), errorRate 0, DEGRADED', async () => {
  const shop = await start();
  await shop.stopCache();
  for (let i = 0; i < 6; i++) {
    const r = await shop.get('/products');
    assert.equal(r.status, 200);
    assert.deepEqual(productIds(r.body), IDS);
    assert.equal('recommendations' in r.body, false);
    assert.equal('views' in r.body, false);
  }
  const { body } = await shop.get('/health');
  assert.equal(body.errorRate, 0);
  assert.equal(body.state, 'DEGRADED');
  assert.ok(body.deps.cache.errorRate >= 0.5);
});

test('db stopped: 502 or 504 within 1.5 s, and recommender and cache are never called', async () => {
  const shop = await start();
  await shop.stopDb();
  const t0 = performance.now();
  const r = await shop.get('/products');
  assert.ok(performance.now() - t0 < 1500, 'responded within about 1 s');
  assert.ok([502, 504].includes(r.status), `status ${r.status}`);
  assert.equal(typeof r.body.error.code, 'string');
  const { body } = await shop.get('/health');
  assert.deepEqual(Object.keys(body.deps), ['db']);
});

test('recommender hangs: 200 without recommendations within 1.5 s', async () => {
  const hanging = express();
  hanging.use(() => {}); // never answers
  const shop = await start({ recommenderApp: hanging });
  const t0 = performance.now();
  const r = await shop.get('/products');
  assert.ok(performance.now() - t0 < 1500, 'soft call bounded by the 1 s timeout');
  assert.equal(r.status, 200);
  assert.equal('recommendations' in r.body, false);
  assert.deepEqual(productIds(r.body), IDS);
});

test('recommender returns an id db does not know: it is filtered out', async () => {
  const stub = express();
  stub.get('/recommend', (req, res) => res.json({ productIds: ['zzz', 'p2', 'p1'] }));
  const shop = await start({ recommenderApp: stub });
  const r = await shop.get('/products');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.recommendations, ['p2', 'p1']);
});

test('recommender returns a malformed body: treated as a soft failure', async () => {
  const stub = express();
  stub.get('/recommend', (req, res) => res.json({ nope: true }));
  const shop = await start({ recommenderApp: stub });
  const r = await shop.get('/products');
  assert.equal(r.status, 200);
  assert.equal('recommendations' in r.body, false);
});

test('manifest matches code: callService literals equal dependsOn, types, port', () => {
  const manifest = loadManifest();
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const called = [...new Set([...source.matchAll(/callService\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))].sort();
  assert.deepEqual(called, manifest.dependsOn.map((d) => d.service).sort());
  assert.deepEqual(manifest.dependsOn, [
    { service: 'db', type: 'hard' },
    { service: 'recommender', type: 'soft' },
    { service: 'cache', type: 'soft' },
  ]);
  assert.equal(manifest.name, 'browse');
  assert.equal(manifest.port, 4002);
  assert.deepEqual(manifest.groups, []);
});

test('unknown route returns 404 JSON', async () => {
  const shop = await start();
  const r = await shop.get('/nothing');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'NOT_FOUND');
});
