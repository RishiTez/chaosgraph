// cache service (AGENTS.md 3.1): get and set of product view counts. Hard dependency on db: every
// route first checks the product against db, so if db fails the request fails with a 5xx
// (502, or 504 on a timeout), which raises this service's errorRate.
//
// KNOWN LIMIT: db has no key-value route, so the view counts themselves live in this process's
// memory and are lost on restart. db is only used to confirm the product exists.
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
const PRODUCT_ID = /^[A-Za-z0-9_-]+$/; // also keeps an id from altering the db path

// Map a failed db call to a response. db 4xx passes through; timeout is 504; every other db
// failure is 502. Anything that is not a ServiceCallError is a bug here and is rethrown.
// (Duplicated in admin and payment: shared/ is outside this step's file list.)
function sendDbError(res, err) {
  if (!(err instanceof ServiceCallError)) throw err;
  if (err.kind === 'http' && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json(errorBody('DB_REJECTED', err.message));
  }
  if (err.kind === 'timeout') return res.status(504).json(errorBody('DB_TIMEOUT', err.message));
  return res.status(502).json(errorBody('DB_UNAVAILABLE', err.message));
}

/**
 * @param {{
 *   manifest?: object,
 *   client?: { callService: typeof defaultCallService, dependencyStats: typeof defaultDependencyStats },
 *   now?: () => number,
 *   random?: () => number,
 * }} [options] `client` is injectable so tests can point calls at an ephemeral db.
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
  const views = new Map(); // productId -> view count; per createApp(), so a restart loses it
  const app = express();

  mountHealth(app, { manifest, dependencyStats: client.dependencyStats });
  mountChaos(app, {
    ...(now ? { now } : {}),
    ...(random ? { random } : {}),
  });
  app.use(express.json());

  // Resolves true when the product exists in db; otherwise sends the response and resolves false.
  async function productExists(req, res) {
    const { productId } = req.params;
    if (!PRODUCT_ID.test(productId)) {
      res.status(400).json(errorBody('INVALID_PRODUCT_ID', 'productId may contain only letters, digits, - and _'));
      return false;
    }
    try {
      await callService('db', `/products/${encodeURIComponent(productId)}`);
      return true;
    } catch (err) {
      sendDbError(res, err);
      return false;
    }
  }

  app.get('/views/:productId', async (req, res) => {
    if (!(await productExists(req, res))) return undefined;
    const { productId } = req.params;
    return res.json({ productId, views: views.get(productId) ?? 0 });
  });

  app.put('/views/:productId', async (req, res) => {
    const count = req.body?.views;
    if (!Number.isInteger(count) || count < 0) {
      return res.status(400).json(errorBody('INVALID_BODY', 'body must be {views: non-negative integer}'));
    }
    if (!(await productExists(req, res))) return undefined;
    const { productId } = req.params;
    views.set(productId, count);
    return res.json({ productId, views: count });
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
    console.log(`cache listening on ${manifest.port}`);
  });
}
