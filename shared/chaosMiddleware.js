// Chaos middleware (AGENTS.md 3.1, 3.2). Holds ONE active fault {type, intensity, expiresAt}.
//   POST /chaos {type, intensity?, ttlSec?}  sets it; an empty body clears it.
//   Every other inbound request is passed to the active fault's handler until it expires.
// Expiry is checked on each request against the injected now(), so there is no timer to leak
// and a fault can never outlive its TTL. /health and /chaos are never faulted.
//
// Mount order: mountHealth(app, ...) first, then mountChaos(app, ...), then the shop routes.
// Adding a fault type (kill, packet loss, overload) means adding ONE entry to faultHandlers;
// nothing else in this file changes.

import express from 'express';
import { INJECTED_LOSS } from './health.js';

export const DEFAULT_TTL_SEC = 60;

// Overload (AGENTS.md 3.2) tuning. Each request burns intensity * OVERLOAD_MS_PER_INTENSITY of CPU.
// Requests in flight above OVERLOAD_MAX_IN_FLIGHT are answered 503 without burning CPU.
// The cap is 8: with the busy loop serialising work on the one event loop, the 8th queued request
// waits for 7 others, which is enough to push p95 well past the 500 ms threshold without
// letting an unbounded queue build up. Intensity above 10 (3 s per request) is rejected.
export const OVERLOAD_MS_PER_INTENSITY = 300;
export const OVERLOAD_MAX_IN_FLIGHT = 8;
export const OVERLOAD_MAX_INTENSITY = 10;

// In-flight counters, one per app so two services in one process never share a cap.
const inFlightByApp = new WeakMap();

// Synchronous CPU burn for `ms` milliseconds on the monotonic clock (not the injected now(),
// which tests freeze).
function burnCpu(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) { /* busy */ }
}

// Paths the gate never faults, so the runner can always revert and poll (AGENTS.md 3.1).
// Exception: a handler with faultsHealth: true (kill) also takes /health down; /chaos stays exempt always.
const EXEMPT_PATHS = new Set(['/health', '/chaos']);

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function errorBody(code, message) {
  return { error: { code, message } };
}

/**
 * Registry of fault types. Each entry:
 *   defaultIntensity       used when the POST omits intensity
 *   faultsHealth?          true when this fault also takes /health down (kill only); such a gate
 *                          runs ahead of every other route so it also pre-empts a /health route
 *                          mounted earlier
 *   validateIntensity(v)   true when v is acceptable for this type
 *   apply({ req, res, next, fault, random })
 *                          must either end the response or call next(); never both
 * @type {Record<string, {
 *   defaultIntensity: number,
 *   faultsHealth?: boolean,
 *   validateIntensity: (v: unknown) => boolean,
 *   apply: (ctx: { req: object, res: object, next: Function, fault: { type: string, intensity: number, expiresAt: number }, random: () => number }) => void,
 * }>}
 */
export const faultHandlers = {
  // Kill (AGENTS.md 3.2): the service looks dead. The socket is destroyed so callers see a reset,
  // and /health fails the same way so the poller reads "unreachable". Intensity is ignored.
  kill: {
    defaultIntensity: 1,
    faultsHealth: true,
    validateIntensity: () => true,
    apply({ req }) {
      req.socket.destroy();
    },
  },
  // HTTP 500 with probability `intensity` (AGENTS.md 3.2). random() is in [0, 1), so
  // intensity 0 never fails and intensity 1 always fails.
  fault: {
    defaultIntensity: 0.5,
    validateIntensity: (v) => isFiniteNumber(v) && v >= 0 && v <= 1,
    apply({ res, next, fault, random }) {
      if (random() < fault.intensity) {
        res.status(500).json(errorBody('CHAOS_FAULT', 'injected fault'));
        return;
      }
      next();
    },
  },
  // Packet loss (AGENTS.md 3.2): with probability `intensity` the request is lost, so the caller
  // never gets an answer and hits its own timeout (serviceClient records that as an error).
  // A lost request is either hung (no response is ever written) or reset (socket destroyed),
  // chosen by a second random() draw. Draws: one for loss, one only when the request is lost.
  // README note: this is simulated at the HTTP layer inside the process. No OS-level packet
  // tooling (tc, netem, iptables) is used, and real packet loss would also affect /health.
  // A hung request holds no timer; it ends when the caller aborts and closes the socket.
  packetLoss: {
    defaultIntensity: 0.5,
    validateIntensity: (v) => isFiniteNumber(v) && v >= 0 && v <= 1,
    apply({ req, res, next, fault, random }) {
      if (random() >= fault.intensity) {
        next();
        return;
      }
      res[INJECTED_LOSS] = true; // mountHealth counts it as an error when the connection closes
      if (random() < 0.5) req.socket.destroy();
      // else: hang. Neither respond nor call next().
    },
  },
  // Overload (AGENTS.md 3.2): each request burns CPU for intensity * 300 ms; requests in flight
  // above OVERLOAD_MAX_IN_FLIGHT get 503. The burn is deferred with setImmediate so concurrent
  // requests are all counted in flight while they queue behind the busy event loop. The counter
  // decrements exactly once per request, on whichever of "finish" or "close" comes first.
  overload: {
    defaultIntensity: 1,
    validateIntensity: (v) => isFiniteNumber(v) && v >= 0 && v <= OVERLOAD_MAX_INTENSITY,
    apply({ req, res, next, fault }) {
      const key = req.app ?? req.socket.server ?? inFlightByApp;
      const count = inFlightByApp.get(key) ?? 0;
      if (count >= OVERLOAD_MAX_IN_FLIGHT) {
        res.status(503).json(errorBody('CHAOS_OVERLOAD', 'service overloaded'));
        return;
      }
      inFlightByApp.set(key, count + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        inFlightByApp.set(key, Math.max(0, (inFlightByApp.get(key) ?? 1) - 1));
      };
      res.once('finish', release);
      res.once('close', release);
      setImmediate(() => {
        if (res.destroyed || res.writableEnded) return; // caller already gone: skip the burn
        burnCpu(fault.intensity * OVERLOAD_MS_PER_INTENSITY);
        next();
      });
    },
  },
};

/**
 * Add POST /chaos and the fault gate to an Express-style app.
 * @param {{ use: Function, post: Function }} app
 * @param {{
 *   now?: () => number,
 *   random?: () => number,
 *   handlers?: typeof faultHandlers,
 * }} [options] now() is epoch milliseconds (wall clock); random() returns a number in [0, 1).
 * @returns {{ getActive: () => ({ type: string, intensity: number, expiresAt: number } | null) }}
 */
export function mountChaos(app, { now = () => Date.now(), random = Math.random, handlers = faultHandlers } = {}) {
  if (!app || typeof app.use !== 'function' || typeof app.post !== 'function') {
    throw new TypeError('mountChaos: app must provide use() and post()');
  }
  if (typeof now !== 'function') throw new TypeError('mountChaos: now must be a function');
  if (typeof random !== 'function') throw new TypeError('mountChaos: random must be a function');
  if (typeof handlers !== 'object' || handlers === null || Array.isArray(handlers)) {
    throw new TypeError('mountChaos: handlers must be an object keyed by fault type');
  }

  let active = null;

  // Clear and report the active fault, honouring expiry. Called on every read of `active`.
  function current() {
    if (active !== null && active.expiresAt <= now()) active = null;
    return active;
  }

  function reject(res, code, message) {
    return res.status(400).json(errorBody(code, message));
  }

  app.post(
    '/chaos',
    express.json(),
    (req, res) => {
      const body = req.body;

      // Express 5 leaves req.body undefined when nothing was sent.
      if (body === undefined || (isPlainObject(body) && Object.keys(body).length === 0)) {
        active = null;
        return res.status(200).json({ active: null });
      }
      if (!isPlainObject(body)) return reject(res, 'INVALID_BODY', 'body must be a JSON object');

      const { type } = body;
      if (typeof type !== 'string' || !Object.hasOwn(handlers, type)) {
        return reject(
          res,
          'UNSUPPORTED_FAULT_TYPE',
          `type must be one of: ${Object.keys(handlers).join(', ')}`,
        );
      }
      const handler = handlers[type];

      const intensity = body.intensity === undefined ? handler.defaultIntensity : body.intensity;
      if (!handler.validateIntensity(intensity)) {
        return reject(res, 'INVALID_INTENSITY', `intensity ${JSON.stringify(body.intensity)} is not valid for type '${type}'`);
      }

      const ttlSec = body.ttlSec === undefined ? DEFAULT_TTL_SEC : body.ttlSec;
      if (!isFiniteNumber(ttlSec) || ttlSec <= 0) {
        return reject(res, 'INVALID_TTL', 'ttlSec must be a finite number greater than 0');
      }

      active = { type, intensity, expiresAt: now() + ttlSec * 1000 };
      return res.status(200).json({ active: { ...active } });
    },
    // Malformed JSON from express.json(): same error shape, active fault left untouched.
    (err, req, res, next) => {
      if (err && err.type && String(err.type).startsWith('entity.')) {
        return reject(res, 'INVALID_BODY', 'body must be valid JSON');
      }
      return next(err);
    },
  );

  // Gate for ordinary faults: runs after mountHealth's timing middleware so injected failures
  // are counted in the health window. Skips faults that take /health down (handled by the kill gate).
  app.use((req, res, next) => {
    if (EXEMPT_PATHS.has(req.path)) return next();
    const fault = current();
    if (fault === null || handlers[fault.type].faultsHealth) return next();
    return handlers[fault.type].apply({ req, res, next, fault: { ...fault }, random });
  });

  // Gate for faults that also fail /health. mountHealth registers GET /health before this runs,
  // so this layer is moved to the front of the router stack; otherwise /health would answer first.
  // A killed service records nothing, so skipping the timing middleware loses no information.
  if (Object.values(handlers).some((h) => h.faultsHealth)) {
    const stack = app.router?.stack;
    if (!Array.isArray(stack)) {
      throw new TypeError('mountChaos: handlers with faultsHealth need an Express 5 app (app.router.stack)');
    }
    app.use((req, res, next) => {
      if (req.path === '/chaos') return next();
      const fault = current();
      if (fault === null || !handlers[fault.type].faultsHealth) return next();
      return handlers[fault.type].apply({ req, res, next, fault: { ...fault }, random });
    });
    stack.unshift(stack.pop());
  }

  return {
    getActive() {
      const fault = current();
      return fault === null ? null : { ...fault };
    },
  };
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
