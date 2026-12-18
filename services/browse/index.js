// browse service (AGENTS.md 3.1): GET /products. Hard dependency on db: the product list is the
// page, so if db fails the request fails with a 5xx (502, or 504 on a timeout). Soft dependencies
// on recommender (ranked ids -> `recommendations`) and cache (view counts -> `views`): each call is
// wrapped so a failure is caught and the page is returned without that key, with status 200.
// A soft failure is therefore never counted as a browse error (errorRate stays 0); it shows up in
// /health `deps`, which is what makes the state DEGRADED (AGENTS.md 4.3 rule 2).
//
// Order: db first. Only when db answered are recommender and cache called, in parallel, so a db
// outage does not also fill the soft dependencies' stats with failures that db itself caused.
//
// KNOWN LIMIT: views cost one cache call per product, and are all-or-nothing: if any call fails,
// `views` is omitted.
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

// Map a failed db call to a response. db 4xx passes through; timeout is 504; every other db
// failure is 502. Anything that is not a ServiceCallError is a bug here and is rethrown.
// (Duplicated in cache, admin and payment: shared/ is outside this step's file list.)
export function sendDbError(res, err) {
  if (!(err instanceof ServiceCallError)) throw err;
  if (err.kind === 'http' && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json(errorBody('DB_REJECTED', err.message));
  }
  if (err.kind === 'timeout') return res.status(504).json(errorBody('DB_TIMEOUT', err.message));
  return res.status(502).json(errorBody('DB_UNAVAILABLE', err.message));
}

// The soft wrapper: a failed call to a soft dependency becomes `undefined` (the part is left out).
// Only ServiceCallError is swallowed; any other error is a bug here and must surface as a 5xx.
async function soft(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof ServiceCallError) return undefined;
    throw err;
  }
}

/**
 * @param {{
 *   manifest?: object,
 *   client?: { callService: typeof defaultCallService, dependencyStats: typeof defaultDependencyStats },
 *   now?: () => number,
 *   random?: () => number,
 * }} [options] `client` is injectable so tests can point calls at ephemeral services.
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

  // Ranked ids from recommender, limited to products db knows. A malformed body is a failure.
  async function fetchRecommendations(known) {
    const body = await callService('recommender', '/recommend');
    if (!Array.isArray(body?.productIds)) throw new ServiceCallError({ kind: 'invalid-json', service: 'recommender', path: '/recommend', message: 'recommender: unexpected body' });
    return body.productIds.filter((id) => known.has(id));
  }

  // View counts from cache, one call per product; any failure rejects the whole thing.
  async function fetchViews(products) {
    const counts = await Promise.all(
      products.map((p) => callService('cache', `/views/${encodeURIComponent(p.id)}`)),
    );
    return Object.fromEntries(products.map((p, i) => [p.id, counts[i].views]));
  }

  app.get('/products', async (req, res) => {
    let products;
    try {
      products = await callService('db', '/products');
      if (!Array.isArray(products)) {
        throw new ServiceCallError({ kind: 'invalid-json', service: 'db', path: '/products', message: 'db: /products did not return a list' });
      }
    } catch (err) {
      return sendDbError(res, err);
    }

    const known = new Set(products.map((p) => p.id));
    const [recommendations, views] = await Promise.all([
      soft(fetchRecommendations(known)),
      soft(fetchViews(products)),
    ]);

    return res.json({
      products,
      ...(recommendations !== undefined ? { recommendations } : {}),
      ...(views !== undefined ? { views } : {}),
    });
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
    console.log(`browse listening on ${manifest.port}`);
  });
}
