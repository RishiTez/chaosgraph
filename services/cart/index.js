// cart service (AGENTS.md 3.1): POST /cart/add and POST /cart/checkout. Hard dependencies on db
// and payment, with no fallbacks: if either fails, the request fails with a 5xx (502, or 504 on a
// timeout), which raises this service's errorRate. Checkout reaches db through two paths
// (cart -> payment -> db and cart -> db), which is what makes a db failure fan out.
//
// KNOWN LIMITS:
// - /cart/add is a read-modify-write on db with no locking, so two concurrent adds to the same
//   cart can lose an update.
// - Checkout is not atomic. Payment records the order before cart clears the cart. If the clear
//   fails, the caller gets a 5xx although the order exists and the cart still holds its items.
//
// Mount order matters: health first (so /health is never faulted and never counted in the
// error rate), then chaos, then the routes.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { mountHealth } from '@chaosgraph/shared/health.js';
import { mountChaos } from '@chaosgraph/shared/chaosMiddleware.js';
import {
  callService as defaultCallService,
  dependencyStats as defaultDependencyStats,
  ServiceCallError,
} from '@chaosgraph/shared/serviceClient.js';

/** @returns {object} the parsed manifest.json that sits next to this file */
export function loadManifest() {
  return JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
}

const errorBody = (code, message) => ({ error: { code, message } });
const ID = /^[A-Za-z0-9_-]+$/; // also keeps an id from altering the upstream path

// Map a failed db or payment call to a response. Upstream 4xx passes through; timeout is 504;
// every other failure is 502. The error code names the upstream service. Anything that is not a
// ServiceCallError is a bug here and is rethrown.
function sendUpstreamError(res, err) {
  if (!(err instanceof ServiceCallError)) throw err;
  const upstream = err.service.toUpperCase();
  if (err.kind === 'http' && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json(errorBody(`${upstream}_REJECTED`, err.message));
  }
  if (err.kind === 'timeout') return res.status(504).json(errorBody(`${upstream}_TIMEOUT`, err.message));
  return res.status(502).json(errorBody(`${upstream}_UNAVAILABLE`, err.message));
}

/**
 * @param {{
 *   manifest?: object,
 *   client?: { callService: typeof defaultCallService, dependencyStats: typeof defaultDependencyStats },
 *   now?: () => number,
 *   random?: () => number,
 * }} [options] `client` is injectable so tests can point calls at ephemeral db and payment.
 * @returns {import('express').Express}
 */
export function createApp({
  manifest = loadManifest(),
  client = { callService: defaultCallService, dependencyStats: defaultDependencyStats },
  now,
  random,
} = {}) {
  // Named callService so each call site passes a literal service name first: the analyzer's contract.
  const { callService } = client;
  const app = express();

  mountHealth(app, { manifest, dependencyStats: client.dependencyStats });
  mountChaos(app, {
    ...(now ? { now } : {}),
    ...(random ? { random } : {}),
  });
  app.use(express.json());

  app.post('/cart/add', async (req, res) => {
    const { cartId, productId, qty } = req.body ?? {};
    if (typeof cartId !== 'string' || !ID.test(cartId) || typeof productId !== 'string' || !ID.test(productId) || !Number.isInteger(qty) || qty <= 0) {
      return res
        .status(400)
        .json(errorBody('INVALID_BODY', 'body must be {cartId, productId: letters, digits, - or _, qty: positive integer}'));
    }
    try {
      let items = [];
      try {
        items = (await callService('db', `/carts/${encodeURIComponent(cartId)}`)).items;
      } catch (err) {
        // A cart db has never seen is a new, empty cart; every other failure is a real failure.
        if (!(err instanceof ServiceCallError && err.kind === 'http' && err.status === 404)) throw err;
      }
      const line = items.find((i) => i.productId === productId);
      const merged = line
        ? items.map((i) => (i === line ? { productId, qty: i.qty + qty } : i))
        : [...items, { productId, qty }];
      const cart = await callService('db', `/carts/${encodeURIComponent(cartId)}`, {
        method: 'PUT',
        body: { items: merged },
      });
      return res.json(cart);
    } catch (err) {
      return sendUpstreamError(res, err);
    }
  });

  app.post('/cart/checkout', async (req, res) => {
    const cartId = req.body?.cartId;
    if (typeof cartId !== 'string' || !ID.test(cartId)) {
      return res.status(400).json(errorBody('INVALID_BODY', 'body must be {cartId: string of letters, digits, - or _}'));
    }
    try {
      // Payment prices the cart itself and records the order in db.
      const order = await callService('payment', '/pay', { method: 'POST', body: { cartId } });
      await callService('db', `/carts/${encodeURIComponent(cartId)}`, { method: 'PUT', body: { items: [] } });
      return res.json({ orderId: order.orderId, cartId: order.cartId, total: order.total, createdAt: order.createdAt });
    } catch (err) {
      return sendUpstreamError(res, err);
    }
  });

  app.use((req, res) => res.status(404).json(errorBody('NOT_FOUND', `no route ${req.method} ${req.path}`)));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type && String(err.type).startsWith('entity.')) {
      return res.status(400).json(errorBody('INVALID_BODY', 'body must be valid JSON'));
    }
    return res.status(500).json(errorBody('INTERNAL', 'internal error'));
  });

  return app;
}

// Listen only when run directly (npm start), so tests can use createApp() on an ephemeral port.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = loadManifest();
  // Loopback by default: single-host project and /chaos is unauthenticated.
  const host = process.env.SHOP_HOST || '127.0.0.1';
  createApp({ manifest }).listen(manifest.port, host, () => {
    console.log(`cart listening on ${manifest.port}`);
  });
}
