// Sliding-window recorder (AGENTS.md 3.1). Every health number comes out of one of these.
// No Express, no I/O, no clock reads: the caller injects now().
// mountHealth (below) wires a recorder and the deep GET /health onto an Express-style app.

import {
  DOWN_ERROR_RATE,
  DEGRADED_ERROR_RATE,
  DEGRADED_P95_MS,
  SOFT_DEP_DOWN_ERROR_RATE,
} from './thresholds.js';

// Window length in milliseconds. Not a classification threshold, so it is not in thresholds.js.
export const WINDOW_MS = 10_000;

const P95 = 0.95;

// Set to true on a response by a fault that deliberately loses the request (packet loss), so the
// timing middleware can tell an injected loss from an ordinary client disconnect.
export const INJECTED_LOSS = Symbol('chaosgraph.injectedLoss');

/**
 * Create an independent recorder (one for inbound requests, one per dependency).
 * now() must return a finite number of milliseconds and must never go backwards;
 * anything else throws (TypeError for a bad value, RangeError for a backwards step).
 * @param {{ now: () => number, windowMs?: number }} options
 * @returns {{
 *   record: (ok: boolean, ms: number) => void,
 *   stats: () => { count: number, errorRate: number, p95Ms: number },
 *   size: () => number,
 * }}
 */
export function createRecorder({ now, windowMs = WINDOW_MS } = {}) {
  if (typeof now !== 'function') {
    throw new TypeError('createRecorder requires now: () => number');
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new TypeError('windowMs must be a positive finite number');
  }

  // Entries are in time order because readNow() rejects a backwards clock, so entries before
  // `head` are exactly the expired ones and pruning only has to advance `head`.
  let entries = [];
  let head = 0;
  let lastNow = -Infinity;

  function readNow() {
    const t = now();
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new TypeError(`now() must return a finite number, got ${String(t)}`);
    }
    if (t < lastNow) {
      throw new RangeError(`now() went backwards: ${t} after ${lastNow}`);
    }
    lastNow = t;
    return t;
  }

  // Drop entries strictly older than the window (an entry exactly windowMs old is kept).
  function prune(t) {
    const cutoff = t - windowMs;
    while (head < entries.length && entries[head].t < cutoff) head++;
    // Compact once the dead prefix is at least half the array, so memory stays within a
    // small multiple of the live window without copying the array on every call.
    if (head > 0 && head >= entries.length / 2) {
      entries = entries.slice(head);
      head = 0;
    }
  }

  function record(ok, ms) {
    if (typeof ok !== 'boolean') {
      throw new TypeError('record: ok must be a boolean');
    }
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      throw new TypeError('record: ms must be a finite number >= 0');
    }
    const t = readNow();
    prune(t);
    entries.push({ t, ok, ms });
  }

  function stats() {
    prune(readNow());

    const count = entries.length - head;
    if (count === 0) return { count: 0, errorRate: 0, p95Ms: 0 };

    let failures = 0;
    const latencies = [];
    for (let i = head; i < entries.length; i++) {
      if (!entries[i].ok) failures++;
      latencies.push(entries[i].ms);
    }

    // Nearest-rank percentile: always returns a latency that actually occurred.
    latencies.sort((a, b) => a - b);
    const p95Ms = latencies[Math.ceil(P95 * count) - 1];

    return { count, errorRate: failures / count, p95Ms };
  }

  // Entries currently held in memory (live plus not-yet-compacted expired), without pruning.
  function size() {
    return entries.length;
  }

  return { record, stats, size };
}

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * The state rule of AGENTS.md 4.3, identical to core classifyHealth. Only soft dependencies
 * count; a hard dependency's failure already shows up in this service's own errorRate.
 * @param {{ errorRate: number, p95Ms: number, deps: Record<string, { errorRate: number }>, softDeps: Set<string> }} input
 * @returns {'HEALTHY' | 'DEGRADED' | 'DOWN'}
 */
export function computeState({ errorRate, p95Ms, deps, softDeps } = {}) {
  if (!isFiniteNumber(errorRate)) throw new TypeError('computeState: errorRate must be a finite number');
  if (!isFiniteNumber(p95Ms)) throw new TypeError('computeState: p95Ms must be a finite number');
  if (typeof deps !== 'object' || deps === null || Array.isArray(deps)) {
    throw new TypeError('computeState: deps must be an object');
  }
  if (!(softDeps instanceof Set)) throw new TypeError('computeState: softDeps must be a Set');

  if (errorRate >= DOWN_ERROR_RATE) return 'DOWN';
  if (errorRate >= DEGRADED_ERROR_RATE || p95Ms >= DEGRADED_P95_MS) return 'DEGRADED';
  for (const name of softDeps) {
    const dep = deps[name];
    if (dep && dep.errorRate >= SOFT_DEP_DOWN_ERROR_RATE) return 'DEGRADED';
  }
  return 'HEALTHY';
}

/**
 * Names of the dependencies a manifest declares as soft (AGENTS.md 4.4).
 * Throws TypeError on a malformed manifest or an edge type other than 'hard' | 'soft'.
 * @param {{ name: string, dependsOn: Array<{ service: string, type: 'hard' | 'soft' }> }} manifest
 * @returns {Set<string>}
 */
export function softDependencies(manifest) {
  if (typeof manifest !== 'object' || manifest === null) {
    throw new TypeError('manifest must be an object');
  }
  if (typeof manifest.name !== 'string' || manifest.name === '') {
    throw new TypeError('manifest.name must be a non-empty string');
  }
  if (!Array.isArray(manifest.dependsOn)) {
    throw new TypeError('manifest.dependsOn must be an array');
  }
  const soft = new Set();
  for (const edge of manifest.dependsOn) {
    if (typeof edge !== 'object' || edge === null || typeof edge.service !== 'string' || edge.service === '') {
      throw new TypeError('manifest.dependsOn entries need a non-empty string service');
    }
    if (edge.type !== 'hard' && edge.type !== 'soft') {
      throw new TypeError(`manifest dependency '${edge.service}' has type ${String(edge.type)}; expected 'hard' or 'soft'`);
    }
    if (edge.type === 'soft') soft.add(edge.service);
  }
  return soft;
}

// Paths the timing middleware never records: polling /health must not change errorRate,
// and /chaos is control traffic, not shop traffic (AGENTS.md 3.1).
const UNTIMED_PATHS = new Set(['/health', '/chaos']);

/**
 * Add inbound request timing and the deep GET /health to an Express-style app.
 * Mount this BEFORE the chaos middleware so /health is never faulted.
 * A request is a failure when it finishes with status >= 500; 4xx is a client error, not a service fault.
 * A request marked INJECTED_LOSS never finishes; it is recorded as one failure when its connection
 * closes. Other requests that close without finishing are not recorded.
 * @param {{ use: Function, get: Function }} app
 * @param {{
 *   manifest: object,
 *   dependencyStats: () => Record<string, { ok: boolean, errorRate: number }>,
 *   inbound?: ReturnType<typeof createRecorder>,
 *   now?: () => number,
 * }} options
 * @returns {{ inbound: ReturnType<typeof createRecorder> }}
 */
export function mountHealth(app, { manifest, dependencyStats, inbound, now = () => performance.now() } = {}) {
  if (!app || typeof app.use !== 'function' || typeof app.get !== 'function') {
    throw new TypeError('mountHealth: app must provide use() and get()');
  }
  const softDeps = softDependencies(manifest); // validates the manifest at mount time
  if (typeof dependencyStats !== 'function') {
    throw new TypeError('mountHealth: dependencyStats must be a function');
  }
  if (typeof now !== 'function') throw new TypeError('mountHealth: now must be a function');
  const recorder = inbound ?? createRecorder({ now });
  if (typeof recorder.record !== 'function' || typeof recorder.stats !== 'function') {
    throw new TypeError('mountHealth: inbound must be a recorder from createRecorder');
  }

  app.use((req, res, next) => {
    if (UNTIMED_PATHS.has(req.path)) return next();
    const startedAt = now();
    let recorded = false;
    const recordOnce = (ok) => {
      if (recorded) return;
      recorded = true;
      recorder.record(ok, Math.max(0, now() - startedAt));
    };
    res.once('finish', () => recordOnce(res.statusCode < 500));
    res.once('close', () => {
      if (res[INJECTED_LOSS]) recordOnce(false);
    });
    return next();
  });

  app.get('/health', (req, res) => {
    const { errorRate, p95Ms } = recorder.stats();
    const deps = {};
    for (const [name, stat] of Object.entries(dependencyStats())) {
      deps[name] = { ok: stat.ok, errorRate: stat.errorRate };
    }
    res.json({
      service: manifest.name,
      state: computeState({ errorRate, p95Ms, deps, softDeps }),
      errorRate,
      p95Ms,
      deps,
    });
  });

  return { inbound: recorder };
}
