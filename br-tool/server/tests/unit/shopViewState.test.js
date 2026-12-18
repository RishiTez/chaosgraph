import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { viewState, outage, appendLog, formatPrice, LOG_LIMIT } from '../../../shop/src/viewState.js';
import { shopRequest } from '../../../shop/src/api.js';

const slowMs = 500;
const products = [{ id: 'p1', name: 'Keyboard', priceCents: 4999 }];
const full = { products, recommendations: ['p1'], views: { p1: 0 } };
const out = (status, body, extra = {}) => ({ status, body, ms: 20, ...extra });
const view = (section, outcome, pending) => viewState(section, outcome, { pending, slowMs });

test('no outcome yet is loading or idle', () => {
  assert.equal(view('browse', null, true).kind, 'loading');
  assert.equal(view('add', null, false).kind, 'idle');
});

test('a complete browse response is ok, or slow past the threshold', () => {
  assert.equal(view('browse', out(200, full)).kind, 'ok');
  assert.equal(view('browse', out(200, full, { ms: 500 })).kind, 'slow');
});

test('a missing recommendations or views key is degraded', () => {
  const noRecs = view('browse', out(200, { products, views: {} }));
  assert.equal(noRecs.kind, 'degraded');
  assert.equal(noRecs.notes.length, 1);
  assert.match(noRecs.notes[0], /Recommendations/);
  const neither = view('browse', out(200, { products }, { ms: 900 }));
  assert.equal(neither.notes.length, 2);
  assert.equal(neither.slow, true);
  assert.equal(view('browse', out(200, { products, recommendations: [], views: {} })).kind, 'ok');
});

test('failures, rejections and timeouts are told apart', () => {
  assert.equal(view('admin', out(502, null, { message: 'admin/admin/stats: HTTP 502' })).kind, 'failed');
  assert.equal(view('checkout', out(400, null)).kind, 'rejected');
  assert.equal(view('admin', out(0, null, { code: 'SERVER_UNREACHABLE' })).kind, 'failed');
  assert.equal(view('admin', out(504, null)).kind, 'timeout');
  assert.equal(view('admin', out(0, null, { code: 'CLIENT_TIMEOUT' })).kind, 'timeout');
  assert.equal(view('admin', out(502, null, { message: 'cart/x: no response within 1000 ms' })).kind, 'timeout');
});

test('a 2xx with the wrong shape is a failure, not a crash', () => {
  for (const [section, body] of [['browse', null], ['browse', { products: [{}] }], ['admin', {}], ['add', {}], ['checkout', []]]) {
    assert.equal(view(section, out(200, body)).kind, 'failed', section);
  }
});

test('invalid arguments throw', () => {
  assert.throws(() => viewState('nope', null, { slowMs }), TypeError);
  assert.throws(() => viewState('browse', null, {}), TypeError);
});

test('the page is down only for gateway or server level failures', () => {
  assert.equal(outage(null), null);
  assert.equal(outage(out(502, null, { code: 'GATEWAY_UNREACHABLE' })), 'gateway');
  assert.equal(outage(out(504, null, { code: 'GATEWAY_TIMEOUT' })), 'gateway');
  assert.equal(outage(out(0, null, { code: 'CLIENT_TIMEOUT' })), 'server');
  assert.equal(outage(out(502, null, { code: 'UPSTREAM_UNAVAILABLE' })), null);
  assert.equal(outage(out(200, full)), null);
});

test('request log is newest first and bounded; prices format from cents', () => {
  let log = [];
  for (let i = 0; i < LOG_LIMIT + 5; i++) log = appendLog(log, i);
  assert.equal(log.length, LOG_LIMIT);
  assert.equal(log[0], LOG_LIMIT + 4);
  assert.equal(formatPrice(1999), '$19.99');
});

test('shopRequest never throws', async () => {
  const json = async () => ({ status: 502, json: async () => ({ error: { code: 'C', message: 'm' } }) });
  const ok = await shopRequest('GET', '/x', undefined, { fetchImpl: json });
  assert.deepEqual([ok.status, ok.code, ok.message], [502, 'C', 'm']);
  const text = await shopRequest('GET', '/x', undefined, {
    fetchImpl: async () => ({ status: 200, json: async () => { throw new SyntaxError('bad'); } }),
  });
  assert.equal(text.code, 'BAD_RESPONSE');
  const gone = await shopRequest('GET', '/x', undefined, { fetchImpl: async () => { throw new TypeError('down'); } });
  assert.deepEqual([gone.status, gone.code], [0, 'SERVER_UNREACHABLE']);
  const slow = await shopRequest('GET', '/x', undefined, {
    fetchImpl: async () => { throw new DOMException('t', 'TimeoutError'); },
  });
  assert.equal(slow.code, 'CLIENT_TIMEOUT');
});

test('sections render their fallback states, and the boundary contains a crash', async () => {
  const require = createRequire(import.meta.url);
  globalThis.React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const c = await import('../../../shop/src/components.js');
  const h = globalThis.React.createElement;

  const degraded = renderToStaticMarkup(
    h(c.Catalogue, { view: view('browse', out(200, { products })), data: { products }, loadedAt: 0, onAdd() {} }),
  );
  assert.match(degraded, /No recommendations right now/);
  assert.match(degraded, /views unavailable/);

  const stale = renderToStaticMarkup(
    h(c.Catalogue, { view: view('browse', out(502, null)), data: full, loadedAt: 0, onAdd() {} }),
  );
  assert.match(stale, /Showing the copy loaded at/);

  const down = renderToStaticMarkup(h(c.StoreDown, { kind: 'gateway', latest: { message: 'x' } }));
  assert.match(down, /The store is down/);

  const Boundary = c.createBoundary();
  const boundary = new Boundary({ title: 'Products' });
  boundary.state = Boundary.getDerivedStateFromError(new Error('boom'));
  assert.match(renderToStaticMarkup(boundary.render()), /This section crashed: boom/);
});
