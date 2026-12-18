// recommender service (AGENTS.md 3.1): GET /recommend returns product ids ranked by view count.
// Hard dependency on cache: the view counts are the whole answer, so there is deliberately no
// fallback. If cache fails (or cache's own hard dependency, db, fails), the request fails with a
// 5xx (502, or 504 on a timeout), which raises this service's errorRate.
//
// The candidate ids are a static list because recommender's manifest declares only cache; asking
// db for the product list would be an undeclared edge. The ids match db's seed products.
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

const CANDIDATES = ['p1', 'p2', 'p3'];

const errorBody = (code, message) => ({ error: { code, message } });

// Map a failed cache call to a response. cache 4xx passes through; timeout is 504; every other
// cache failure is 502. Anything that is not a ServiceCallError is a bug here and is rethrown.
function sendCacheError(res, err) {
  if (!(err instanceof ServiceCallError)) throw err;
  if (err.kind === 'http' && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json(errorBody('CACHE_REJECTED', err.message));
  }
  if (err.kind === 'timeout') return res.status(504).json(errorBody('CACHE_TIMEOUT', err.message));
  return res.status(502).json(errorBody('CACHE_UNAVAILABLE', err.message));
}

/**
 * @param {{
 *   manifest?: object,
 *   client?: { callService: typeof defaultCallService, dependencyStats: typeof defaultDependencyStats },
 *   now?: () => number,
 *   random?: () => number,
 * }} [options] `client` is injectable so tests can point calls at an ephemeral cache.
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

  app.get('/recommend', async (req, res) => {
    try {
      const counted = [];
      for (const productId of CANDIDATES) {
        const { views } = await callService('cache', `/views/${encodeURIComponent(productId)}`);
        counted.push({ productId, views });
      }
      counted.sort((a, b) => b.views - a.views || a.productId.localeCompare(b.productId));
      return res.json({ productIds: counted.map((c) => c.productId) });
    } catch (err) {
      return sendCacheError(res, err);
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
    console.log(`recommender listening on ${manifest.port}`);
  });
}
