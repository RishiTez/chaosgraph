// db service (AGENTS.md 3.1): the root dependency of most of the shop. Express on the port in
// manifest.json (4007), holding products, carts and orders in memory. It makes no outbound calls.
//
// KNOWN LIMIT: all state lives in process memory, so a restart loses carts and orders. Products
// are re-seeded on every boot.
//
// Mount order matters: health first (so /health is never faulted and never counted in the
// error rate), then chaos, then the routes.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { mountHealth } from '@chaosgraph/shared/health.js';
import { mountChaos } from '@chaosgraph/shared/chaosMiddleware.js';

const SEED_PRODUCTS = [
  { id: 'p1', name: 'Keyboard', priceCents: 4999 },
  { id: 'p2', name: 'Mouse', priceCents: 1999 },
  { id: 'p3', name: 'Monitor', priceCents: 15999 },
];

/** @returns {object} the parsed manifest.json that sits next to this file */
export function loadManifest() {
  return JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
}

/**
 * Fresh in-memory state, one Map per collection. Every call returns independent state, which is
 * what makes "restart loses data" true for a new createApp().
 */
export function createStore() {
  let orderSeq = 0;
  return {
    products: new Map(SEED_PRODUCTS.map((p) => [p.id, { ...p }])),
    carts: new Map(),
    orders: new Map(),
    nextOrderId: () => `o${++orderSeq}`,
  };
}

const errorBody = (code, message) => ({ error: { code, message } });
const isNonEmptyString = (v) => typeof v === 'string' && v !== '';

function validItems(items) {
  return (
    Array.isArray(items) &&
    items.every(
      (i) =>
        typeof i === 'object' && i !== null && isNonEmptyString(i.productId) && Number.isInteger(i.qty) && i.qty > 0,
    )
  );
}

/**
 * @param {{ manifest?: object, now?: () => number, random?: () => number }} [options]
 * @returns {import('express').Express}
 */
export function createApp({ manifest = loadManifest(), now, random } = {}) {
  const store = createStore();
  const app = express();

  mountHealth(app, { manifest, dependencyStats: () => ({}) });
  mountChaos(app, {
    ...(now ? { now } : {}),
    ...(random ? { random } : {}),
  });
  app.use(express.json());

  app.get('/products', (req, res) => res.json([...store.products.values()]));

  app.get('/products/:id', (req, res) => {
    const product = store.products.get(req.params.id);
    if (!product) return res.status(404).json(errorBody('NOT_FOUND', `product '${req.params.id}' not found`));
    return res.json(product);
  });

  app.get('/carts/:id', (req, res) => {
    const cart = store.carts.get(req.params.id);
    if (!cart) return res.status(404).json(errorBody('NOT_FOUND', `cart '${req.params.id}' not found`));
    return res.json(cart);
  });

  app.put('/carts/:id', (req, res) => {
    if (!validItems(req.body?.items)) {
      return res.status(400).json(errorBody('INVALID_BODY', 'body must be {items: [{productId, qty}]} with qty a positive integer'));
    }
    const cart = { id: req.params.id, items: req.body.items.map(({ productId, qty }) => ({ productId, qty })) };
    store.carts.set(cart.id, cart);
    return res.json(cart);
  });

  app.post('/orders', (req, res) => {
    const { cartId, items, total } = req.body ?? {};
    if (!isNonEmptyString(cartId) || !validItems(items) || typeof total !== 'number' || !Number.isFinite(total) || total < 0) {
      return res.status(400).json(errorBody('INVALID_BODY', 'body must be {cartId, items: [{productId, qty}], total >= 0}'));
    }
    const order = {
      id: store.nextOrderId(),
      cartId,
      items: items.map(({ productId, qty }) => ({ productId, qty })),
      total,
      createdAt: new Date(now ? now() : Date.now()).toISOString(),
    };
    store.orders.set(order.id, order);
    return res.status(201).json(order);
  });

  app.get('/stats', (req, res) =>
    res.json({ products: store.products.size, carts: store.carts.size, orders: store.orders.size }),
  );

  app.use((req, res) => res.status(404).json(errorBody('NOT_FOUND', `no route ${req.method} ${req.path}`)));

  // Malformed JSON and anything unexpected: same error shape, never an HTML page.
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
    console.log(`db listening on ${manifest.port}`);
  });
}
