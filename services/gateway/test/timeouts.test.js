// Every caller must wait longer than the callee can legitimately take, or a hung dependency
// further down turns into a gateway 502 before the fallback or error below it arrives.
// Real services, real default timeouts, packet loss that hangs (never resets).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServiceClient } from '@chaosgraph/shared/serviceClient.js';
import { createApp as gateway } from '../index.js';
import { createApp as admin } from '../../admin/index.js';
import { createApp as browse } from '../../browse/index.js';
import { createApp as cart } from '../../cart/index.js';
import { createApp as payment } from '../../payment/index.js';
import { createApp as recommender } from '../../recommender/index.js';
import { createApp as cache } from '../../cache/index.js';
import { createApp as db } from '../../db/index.js';

const servers = [];
after(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

const FACTORIES = { db, cache, recommender, payment, cart, browse, admin, gateway };

async function startShop() {
  const ports = {};
  for (const [name, createApp] of Object.entries(FACTORIES)) {
    // random() = 0.9: with intensity 1 the request is lost, and 0.9 picks "hang" over "reset".
    const options = { random: () => 0.9 };
    if (name !== 'db') options.client = createServiceClient({ resolvePort: (n) => ports[n] });
    const server = await new Promise((resolve) => {
      const s = createApp(options).listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    ports[name] = server.address().port;
  }
  const send = async (name, path, body) => {
    const res = await fetch(`http://127.0.0.1:${ports[name]}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return { status: res.status, body: await res.json() };
  };
  const hang = (name) => send(name, '/chaos', { type: 'packetLoss', intensity: 1 });
  return { send, hang };
}

for (const { hung, recommendations, views } of [
  { hung: ['recommender'], recommendations: false, views: true },
  { hung: ['cache'], recommendations: false, views: false },
  { hung: ['recommender', 'cache'], recommendations: false, views: false },
]) {
  test(`browse falls back through the gateway with ${hung.join(' and ')} hanging`, async () => {
    const shop = await startShop();
    for (const name of hung) await shop.hang(name);
    const res = await shop.send('gateway', '/browse/products');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.products.length, 3);
    assert.equal(res.body.recommendations !== undefined, recommendations);
    assert.equal(res.body.views !== undefined, views);
  });
}

for (const hung of ['payment', 'db']) {
  test(`checkout reports cart's own failure, not a gateway timeout, with ${hung} hanging`, async () => {
    const shop = await startShop();
    assert.equal((await shop.send('gateway', '/cart/add', { cartId: 'c1', productId: 'p1', qty: 1 })).status, 200);
    await shop.hang(hung);
    const res = await shop.send('gateway', '/cart/checkout', { cartId: 'c1' });
    assert.equal(res.status, 502);
    // "HTTP 50x" means cart answered; "no response within" would mean the gateway gave up first.
    assert.match(res.body.error.message, /^cart\/cart\/checkout: HTTP 50[24]$/);
  });
}
