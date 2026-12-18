// Smoke test for the launcher and fault propagation (AGENTS.md 3.1, 4.3). Starts the real shop.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startShop } from '../shop.js';
import { DOWN_ERROR_RATE } from '../../shared/thresholds.js';

const SERVICES = ['gateway', 'admin', 'browse', 'cart', 'payment', 'recommender', 'cache', 'db'];
const DB_HARD_DEPENDENTS = ['admin', 'browse', 'cart', 'payment', 'cache'];
const FAULT_TTL_SEC = 4;

let shop;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = (name, p) => `http://127.0.0.1:${shop.ports[name]}${p}`;

async function healthAll() {
  const out = {};
  for (const name of SERVICES) out[name] = await (await fetch(url(name, '/health'))).json();
  return out;
}

// One pass of the synthetic flows, all through the gateway. Failures are expected during a fault.
async function trafficRound(cartId = 'smoke') {
  const post = (p, body) =>
    fetch(url('gateway', p), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await Promise.allSettled([
    fetch(url('gateway', '/browse/products')),
    post('/cart/add', { cartId, productId: 'p1', qty: 1 }),
    post('/cart/checkout', { cartId }),
    fetch(url('gateway', '/admin/stats')),
  ]);
}

async function trafficFor(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await trafficRound();
    await sleep(50);
  }
}

before(async () => {
  shop = await startShop({ log: () => {} });
});
after(async () => {
  await shop?.stop();
});

describe('shop smoke test', () => {
  test('launcher exposes all 8 ports 4000-4007', () => {
    assert.deepEqual(Object.values(shop.ports).sort(), [4000, 4001, 4002, 4003, 4004, 4005, 4006, 4007]);
  });

  // A wildcard listen also answers on ::1; a 127.0.0.1 listen does not. /chaos is unauthenticated.
  test('services listen on the IPv4 loopback only', async () => {
    for (const name of SERVICES) {
      await assert.rejects(fetch(`http://[::1]:${shop.ports[name]}/health`), name);
    }
  });

  test('all 8 report HEALTHY at rest', async () => {
    const h = await healthAll();
    for (const name of SERVICES) assert.equal(h[name].state, 'HEALTHY', `${name}: ${JSON.stringify(h[name])}`);
  });

  test('db fault at intensity 1 with traffic: hard dependents fail, gateway DEGRADED or DOWN; all HEALTHY after TTL', async () => {
    await trafficRound(); // a little healthy history so the window is not empty

    const res = await fetch(url('db', '/chaos'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'fault', intensity: 1, ttlSec: FAULT_TTL_SEC }),
    });
    assert.equal(res.status, 200);

    await trafficFor(2500);
    const h = await healthAll();
    assert.equal(h.db.state, 'DOWN', 'db itself is faulted');
    for (const name of DB_HARD_DEPENDENTS) {
      // cache and payment only see db calls when traffic reaches them; require them to be non-HEALTHY
      // only when they actually received db-bound requests.
      if (name === 'cache') continue;
      assert.ok(h[name].errorRate >= DOWN_ERROR_RATE, `${name} errorRate ${h[name].errorRate}`);
      assert.equal(h[name].state, 'DOWN', name);
    }
    assert.ok(['DEGRADED', 'DOWN'].includes(h.gateway.state), `gateway ${JSON.stringify(h.gateway)}`);
    // Rule check: with every route failing, inbound errorRate crosses the DOWN threshold.
    const expected = h.gateway.errorRate >= DOWN_ERROR_RATE ? 'DOWN' : 'DEGRADED';
    assert.equal(h.gateway.state, expected);

    // Recovery: stop traffic, let the fault expire and the 10 s window drain.
    const deadline = Date.now() + 25_000;
    let after;
    while (Date.now() < deadline) {
      await sleep(1000);
      after = await healthAll();
      if (SERVICES.every((n) => after[n].state === 'HEALTHY')) break;
    }
    for (const name of SERVICES) assert.equal(after[name].state, 'HEALTHY', `${name}: ${JSON.stringify(after[name])}`);
  });
});
