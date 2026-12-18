// serviceClient (AGENTS.md 3.1, 10): the ONLY way one shop service calls another.
// Call sites pass a string literal as the service name; the analyzer reads those literals as code edges.
// Every call, success or failure, is recorded into that dependency's sliding-window recorder,
// and dependencyStats() exposes the result as the `deps` map of /health.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRecorder } from './health.js';
import { DOWN_ERROR_RATE } from './thresholds.js';

// Fixed by AGENTS.md 3.1; deliberately not overridable per call.
export const CALL_TIMEOUT_MS = 1000;

// A caller must outwait everything its callee may wait on, or a hung dependency further down
// surfaces as this hop's timeout instead of the callee's fallback or error. So the timeout depends
// on the CALLEE; unlisted services (db, the leaf) get CALL_TIMEOUT_MS. When a manifest gains a
// dependency, check these still nest:
//   cache > db;  recommender > cache;  payment, admin > db
//   browse > db + max(recommender, cache)   (db first, then the two soft calls in parallel)
//   cart   > payment + db                   (checkout pays, then empties the cart)
// The /shop forwarder (3 s) must stay above the largest.
export const CALLEE_TIMEOUT_MS = Object.freeze({
  cache: 1200,
  recommender: 1400,
  payment: 1400,
  admin: 1400,
  browse: 2800,
  cart: 2800,
});

const HOST = '127.0.0.1'; // IPv4 literal: 'localhost' can resolve to ::1 and blur ECONNREFUSED.
const SERVICE_NAME = /^[a-z][a-z0-9-]*$/; // also keeps a name from escaping the services directory

const KINDS = ['timeout', 'connection-refused', 'http', 'network', 'invalid-json', 'unknown-service'];

export class ServiceCallError extends Error {
  /**
   * @param {{ kind: string, service: string, path?: string, message?: string,
   *           status?: number, durationMs?: number, cause?: unknown }} details
   */
  constructor({ kind, service, path: callPath, message, status, durationMs, cause }) {
    if (!KINDS.includes(kind)) {
      throw new TypeError(`ServiceCallError: unknown kind ${String(kind)}`);
    }
    super(message ?? `${service}${callPath ?? ''}: ${kind}`, cause === undefined ? undefined : { cause });
    this.name = 'ServiceCallError';
    this.kind = kind;
    this.service = service;
    this.path = callPath;
    if (status !== undefined) this.status = status;
    if (durationMs !== undefined) this.durationMs = durationMs;
  }
}

/**
 * Resolve a service's port from services/<name>/manifest.json, lazily, caching successes.
 * Anything missing, malformed or without a valid integer port is an 'unknown-service' error.
 * @param {{ servicesDir: string }} options
 * @returns {(name: string) => number}
 */
export function createManifestPortResolver({ servicesDir } = {}) {
  if (typeof servicesDir !== 'string' || servicesDir === '') {
    throw new TypeError('createManifestPortResolver requires servicesDir');
  }
  const cache = new Map();

  return function resolvePort(name) {
    if (cache.has(name)) return cache.get(name);
    if (typeof name !== 'string' || !SERVICE_NAME.test(name)) {
      throw new ServiceCallError({
        kind: 'unknown-service',
        service: String(name),
        message: `invalid service name: ${String(name)}`,
      });
    }
    let port;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(servicesDir, name, 'manifest.json'), 'utf8'));
      port = manifest?.port;
    } catch (cause) {
      throw new ServiceCallError({
        kind: 'unknown-service',
        service: name,
        message: `no readable manifest for service '${name}'`,
        cause,
      });
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ServiceCallError({
        kind: 'unknown-service',
        service: name,
        message: `manifest for '${name}' has no valid port`,
      });
    }
    cache.set(name, port);
    return port;
  };
}

function defaultServicesDir() {
  return fileURLToPath(new URL('../services/', import.meta.url));
}

function validateCall(name, callPath, opts) {
  if (typeof name !== 'string' || name === '') {
    throw new TypeError('callService: name must be a non-empty string');
  }
  if (typeof callPath !== 'string' || !callPath.startsWith('/')) {
    throw new TypeError("callService: path must be a string starting with '/'");
  }
  if (opts !== undefined && (typeof opts !== 'object' || opts === null || Array.isArray(opts))) {
    throw new TypeError('callService: opts must be an object');
  }
}

function buildRequest(opts = {}) {
  const { method = 'GET', headers = {}, body } = opts;
  if (typeof method !== 'string') throw new TypeError('callService: opts.method must be a string');
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (typeof body === 'string') {
      init.body = body;
    } else {
      init.body = JSON.stringify(body);
      const hasContentType = Object.keys(init.headers).some((h) => h.toLowerCase() === 'content-type');
      if (!hasContentType) init.headers['content-type'] = 'application/json';
    }
  }
  return init;
}

/**
 * @param {{
 *   resolvePort?: (name: string) => number,
 *   now?: () => number,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export function createServiceClient({
  resolvePort,
  // Monotonic by default: the recorder throws if its clock goes backwards, which Date.now can do.
  now = () => performance.now(),
  timeoutMs: fixedTimeoutMs,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof now !== 'function') throw new TypeError('createServiceClient: now must be a function');
  if (fixedTimeoutMs !== undefined && (!Number.isFinite(fixedTimeoutMs) || fixedTimeoutMs <= 0)) {
    throw new TypeError('createServiceClient: timeoutMs must be a positive finite number');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('createServiceClient: fetchImpl must be a function');

  let resolver = resolvePort;
  const recorders = new Map();

  function resolve(name, callPath) {
    resolver ??= createManifestPortResolver({ servicesDir: defaultServicesDir() });
    try {
      return resolver(name);
    } catch (cause) {
      if (cause instanceof ServiceCallError && cause.kind === 'unknown-service') throw cause;
      throw new ServiceCallError({
        kind: 'unknown-service',
        service: name,
        path: callPath,
        message: `cannot resolve service '${name}'`,
        cause,
      });
    }
  }

  function recorderFor(name) {
    let recorder = recorders.get(name);
    if (!recorder) {
      recorder = createRecorder({ now });
      recorders.set(name, recorder);
    }
    return recorder;
  }

  /**
   * Call another shop service and return its parsed JSON body.
   * Throws ServiceCallError with kind timeout | connection-refused | http | network |
   * invalid-json | unknown-service. Every attempted call (all kinds except unknown-service)
   * is recorded exactly once.
   * @param {string} name literal service name at every call site
   * @param {string} callPath
   * @param {{ method?: string, headers?: Record<string, string>, body?: unknown }} [opts]
   */
  async function callService(name, callPath, opts) {
    validateCall(name, callPath, opts);
    const init = buildRequest(opts);
    const port = resolve(name, callPath);
    const timeoutMs = fixedTimeoutMs ?? CALLEE_TIMEOUT_MS[name] ?? CALL_TIMEOUT_MS;
    const recorder = recorderFor(name);

    const startedAt = now();
    const elapsed = () => Math.max(0, now() - startedAt);
    const fail = (kind, extra) =>
      new ServiceCallError({ kind, service: name, path: callPath, durationMs: elapsed(), ...extra });

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    let ok = false;
    try {
      let response;
      let text;
      try {
        response = await fetchImpl(`http://${HOST}:${port}${callPath}`, { ...init, signal: controller.signal });
        if (response.ok) {
          text = await response.text(); // still under the timer: a slow body is a timeout
        } else {
          await response.body?.cancel().catch(() => {});
        }
      } catch (cause) {
        if (timedOut) {
          throw fail('timeout', { message: `${name}${callPath}: no response within ${timeoutMs} ms`, cause });
        }
        if (cause?.cause?.code === 'ECONNREFUSED') {
          throw fail('connection-refused', { message: `${name}${callPath}: connection refused on port ${port}`, cause });
        }
        throw fail('network', { message: `${name}${callPath}: ${cause?.cause?.code ?? cause?.message ?? 'network error'}`, cause });
      }

      if (!response.ok) {
        throw fail('http', { status: response.status, message: `${name}${callPath}: HTTP ${response.status}` });
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (cause) {
        throw fail('invalid-json', { message: `${name}${callPath}: response body is not JSON`, cause });
      }
      ok = true;
      return parsed;
    } finally {
      clearTimeout(timer);
      recorder.record(ok, elapsed());
    }
  }

  /**
   * Per-dependency stats for the `deps` map of /health: only dependencies called at least once.
   * @returns {Record<string, { ok: boolean, errorRate: number, count: number, p95Ms: number }>}
   */
  function dependencyStats() {
    const out = {};
    for (const [name, recorder] of recorders) {
      const { count, errorRate, p95Ms } = recorder.stats();
      out[name] = { ok: errorRate < DOWN_ERROR_RATE, errorRate, count, p95Ms };
    }
    return out;
  }

  return { callService, dependencyStats };
}

// Default instance for the services: resolves ports from services/<name>/manifest.json.
export const { callService, dependencyStats } = createServiceClient();
