// gateway service (AGENTS.md 3.1): forwards the four shop routes to the matching front service
// through callService. All three dependencies are soft and form a redundancy group (at least one
// must be up), declared in manifest.json.
//
// Each route's call is wrapped on its own: a failing target gives a 502 for that route only and the
// gateway stays up. A 5xx is recorded by the health timing middleware, so when all three targets
// fail every route is 502, the inbound errorRate reaches 100% and /health reports DOWN
// (AGENTS.md 4.3 rule 1). One failing target leaves the rate low, so the gateway is not DOWN.
//
// It is not a proxy: each route is a fixed method and a fixed upstream path, and nothing from the
// client's path or query is sent upstream, so an upstream's /chaos and /health are unreachable here.
//
// Upstream 4xx passes through with its status (UPSTREAM_REJECTED); anything else is 502
// (UPSTREAM_UNAVAILABLE), timeouts included. KNOWN LIMIT: serviceClient returns only a parsed
// body for 2xx responses, so a 4xx upstream body is replaced by the error message.
//
// Mount order matters: health first (never faulted), then chaos, then the routes.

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

// Map a failed upstream call to a response. Anything that is not a ServiceCallError is a bug here
// and is rethrown (Express turns it into a 500).
function sendUpstreamError(res, err) {
  if (!(err instanceof ServiceCallError)) throw err;
  if (err.kind === 'http' && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json(errorBody('UPSTREAM_REJECTED', err.message));
  }
  return res.status(502).json(errorBody('UPSTREAM_UNAVAILABLE', err.message));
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

  // One entry per shop route. Each `call` has a literal service name.
  const routes = [
    { method: 'get', path: '/browse/products', call: (opts) => callService('browse', '/products', opts) },
    { method: 'get', path: '/admin/stats', call: (opts) => callService('admin', '/admin/stats', opts) },
    { method: 'post', path: '/cart/add', call: (opts) => callService('cart', '/cart/add', opts) },
    { method: 'post', path: '/cart/checkout', call: (opts) => callService('cart', '/cart/checkout', opts) },
  ];

  for (const { method, path, call } of routes) {
    app[method](path, async (req, res) => {
      const opts = { method: method.toUpperCase() };
      if (method === 'post' && req.body !== undefined && Object.keys(req.body).length > 0) {
        opts.body = req.body;
      }
      try {
        return res.json(await call(opts));
      } catch (err) {
        return sendUpstreamError(res, err);
      }
    });
  }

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
    console.log(`gateway listening on ${manifest.port}`);
  });
}
