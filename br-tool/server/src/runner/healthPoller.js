import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { classifyHealth } from '../core/classifyHealth.js';
import { PHASES } from '../models/experiment.js';
import { Sample } from '../models/sample.js';

const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_TIMEOUT_MS = 800; // must stay below the interval so one tick never overlaps the next

function fail(message) {
  throw new TypeError(`healthPoller: ${message}`);
}

/**
 * Read services/<name>/manifest.json for every service.
 * Out: [{name, port, softDeps: [name]}] sorted by name. Throws on a malformed manifest.
 */
export function loadTargets(servicesDir) {
  if (typeof servicesDir !== 'string' || servicesDir === '') fail('servicesDir must be a non-empty string');
  return readdirSync(servicesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const m = JSON.parse(readFileSync(path.join(servicesDir, d.name, 'manifest.json'), 'utf8'));
      if (m.name !== d.name) fail(`manifest name "${m.name}" does not match folder "${d.name}"`);
      if (!Number.isInteger(m.port)) fail(`manifest for "${d.name}" has no integer port`);
      const softDeps = (m.dependsOn ?? []).filter((e) => e.type === 'soft').map((e) => e.service);
      return { name: d.name, port: m.port, softDeps };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** GET /health on one target. Any failure (refused, timeout, non-2xx, bad JSON) is "unreachable". */
async function probe(target, { fetchFn, timeoutMs }) {
  try {
    const res = await fetchFn(`http://127.0.0.1:${target.port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { reachable: false };
    const body = await res.json();
    return {
      reachable: true,
      errorRate: body.errorRate,
      p95Ms: body.p95Ms,
      deps: body.deps ?? {},
    };
  } catch {
    return { reachable: false };
  }
}

/**
 * Health poller (AGENTS.md 3.2): every intervalMs, GET /health on all targets at once
 * (Promise.allSettled), classify each answer with classifyHealth and store one Sample per service.
 * One tick = one insertMany batch. A tick never waits for the previous one.
 *
 * In:  experimentId, getPhase() -> phase name (read once per tick), targets [{name, port, softDeps}].
 *      Optional: intervalMs, timeoutMs, fetchFn, now, insertMany (defaults: 1000, 800, fetch, Date.now,
 *      Sample.insertMany).
 * Out: {start(), stop()}; Sample documents in Mongo. stop() resolves after in-flight ticks and inserts finish.
 * An unreachable service is stored as DOWN with errorRate 1 and p95Ms 0.
 */
export function createHealthPoller({
  experimentId,
  getPhase,
  targets,
  intervalMs = DEFAULT_INTERVAL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchFn = fetch,
  now = Date.now,
  insertMany = (docs) => Sample.insertMany(docs),
}) {
  if (experimentId === undefined || experimentId === null) fail('experimentId is required');
  if (typeof getPhase !== 'function') fail('getPhase must be a function');
  if (!Array.isArray(targets) || targets.length === 0) fail('targets must be a non-empty array');
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) fail('intervalMs must be a positive integer');
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs >= intervalMs) {
    fail('timeoutMs must be a positive integer below intervalMs');
  }

  let timer = null;
  const inFlight = new Set();
  const errors = [];

  async function tick() {
    const phase = getPhase();
    if (!PHASES.includes(phase)) throw new TypeError(`healthPoller: getPhase returned unknown phase "${phase}"`);
    const t = new Date(now());
    const results = await Promise.allSettled(targets.map((target) => probe(target, { fetchFn, timeoutMs })));
    const docs = results.map((r, i) => {
      const target = targets[i];
      const obs = r.status === 'fulfilled' ? r.value : { reachable: false };
      const state = classifyHealth(obs, target.softDeps ?? []);
      return {
        experimentId,
        phase,
        service: target.name,
        t,
        state,
        errorRate: obs.reachable ? obs.errorRate : 1,
        p95Ms: obs.reachable ? obs.p95Ms : 0,
      };
    });
    await insertMany(docs);
  }

  function launchTick() {
    const p = tick()
      .catch((err) => errors.push(err))
      .finally(() => inFlight.delete(p));
    inFlight.add(p);
  }

  return {
    start() {
      if (timer) fail('already started');
      launchTick();
      timer = setInterval(launchTick, intervalMs);
    },
    /** Stops ticking, waits for in-flight ticks, then throws the first error any tick hit. */
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      await Promise.all([...inFlight]);
      if (errors.length > 0) throw errors.splice(0)[0];
    },
  };
}
