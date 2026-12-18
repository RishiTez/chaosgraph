// Narrow forwarder behind the storefront UI (/shop): browser -> BR server -> shop gateway.
// It is NOT a proxy. Each route below is a fixed method + fixed upstream path; nothing from the
// client's URL, query or headers is sent upstream, and a POST body is rebuilt from validated fields.
// /health and /chaos are therefore unreachable through it.
//
// The gateway's status and JSON body pass through unchanged. When there is no usable answer the
// forwarder says so itself, with codes the gateway never uses:
//   502 GATEWAY_UNREACHABLE   refused or reset
//   504 GATEWAY_TIMEOUT       no complete answer within timeoutMs
//   502 GATEWAY_BAD_RESPONSE  answered, but not with JSON
import { Router } from 'express';

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4000';
// Above the longest serviceClient timeout (CALLEE_TIMEOUT_MS), so a gateway that is alive answers first.
export const DEFAULT_TIMEOUT_MS = 3000;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_QTY = 99;

const isId = (v) => typeof v === 'string' && ID.test(v);
const isQty = (v) => Number.isInteger(v) && v > 0 && v <= MAX_QTY;

const ROUTES = [
  { method: 'get', path: '/browse/products' },
  { method: 'get', path: '/admin/stats' },
  { method: 'post', path: '/cart/add', fields: { cartId: isId, productId: isId, qty: isQty } },
  { method: 'post', path: '/cart/checkout', fields: { cartId: isId } },
];

const sendError = (res, status, code, message) => res.status(status).json({ error: { code, message } });

// Exactly the listed fields, each valid; anything else returns null.
function pickBody(body, fields) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const names = Object.keys(fields);
  if (Object.keys(body).length !== names.length) return null;
  if (!names.every((n) => Object.hasOwn(body, n) && fields[n](body[n]))) return null;
  return Object.fromEntries(names.map((n) => [n, body[n]]));
}

/**
 * @param {{ gatewayUrl?: string, timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 */
export function shopForwarder({
  gatewayUrl = DEFAULT_GATEWAY_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  const router = Router();

  async function forward(res, method, path, body) {
    let status;
    let text;
    try {
      const upstream = await fetchImpl(`${gatewayUrl}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = upstream.status;
      text = await upstream.text(); // still under the signal: a stalled body is a timeout
    } catch (err) {
      if (err?.name === 'TimeoutError') {
        return sendError(res, 504, 'GATEWAY_TIMEOUT', `gateway did not answer within ${timeoutMs} ms`);
      }
      const reason = err?.cause?.code ?? err?.message ?? 'network error';
      return sendError(res, 502, 'GATEWAY_UNREACHABLE', `cannot reach the gateway: ${reason}`);
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return sendError(res, 502, 'GATEWAY_BAD_RESPONSE', `gateway answered ${status} without JSON`);
    }
    return res.status(status).json(payload);
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  for (const { method, path, fields } of ROUTES) {
    router[method](path, (req, res, next) => {
      let body;
      if (fields) {
        // Requiring JSON also forces a CORS preflight, so another site cannot post here blindly.
        if (!req.is('application/json')) {
          return sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'body must be application/json');
        }
        body = pickBody(req.body, fields);
        if (body === null) {
          return sendError(res, 400, 'INVALID_BODY', `body must be exactly {${Object.keys(fields).join(', ')}} with valid values`);
        }
      }
      return forward(res, method.toUpperCase(), path, body).catch(next);
    });
  }

  router.use((req, res) => sendError(res, 404, 'NOT_FOUND', `not a shop route: ${req.method} ${req.path}`));
  return router;
}
