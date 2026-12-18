// Chaos experiment runner.
//   createExperimentRunner: the phase machine. No I/O: every side effect is injected.
//   startExperiment / runExperiment: wire the machine to the real pieces (analyzer pre-check,
//   prediction, health poller, load generator, POST /chaos, persistence).
// IDLE > BASELINE > INJECT > HOLD > REVERT > RECOVERY > DONE, or ABORTED from any phase.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { scanServices } from '../analyzer/scanServices.js';
import { buildGraph } from '../core/buildGraph.js';
import { findCycles } from '../core/findCycles.js';
import { predictStates } from '../core/predictStates.js';
import { faultToState } from '../core/faultToState.js';
import { Experiment, Sample } from '../models/index.js';
import { createHealthPoller, loadTargets } from './healthPoller.js';
import { createLoadGenerator } from './loadGenerator.js';

export const PHASES = Object.freeze({
  IDLE: 'IDLE',
  BASELINE: 'BASELINE',
  INJECT: 'INJECT',
  HOLD: 'HOLD',
  REVERT: 'REVERT',
  RECOVERY: 'RECOVERY',
  DONE: 'DONE',
  ABORTED: 'ABORTED',
});

const REQUIRED_FUNCTIONS = ['inject', 'revert', 'startRecording', 'stopRecording', 'allHealthy'];
const REQUIRED_DURATIONS = ['baseline', 'hold', 'recoveryMax'];

class AbortedError extends Error {
  constructor() {
    super('experiment aborted');
    this.name = 'AbortedError';
  }
}

function requireNonNegativeInt(value, label) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer, got ${value}`);
  }
}

// durations: {baseline, hold, recoveryMax} in ms (shape of config.phaseDurationsMs).
// recoveryPollMs: how often RECOVERY re-checks allHealthy().
// onPhase(phase): optional observer called on every phase entry (e.g. to persist it).
export function createExperimentRunner({ durations, recoveryPollMs = 1000, onPhase, ...fns } = {}) {
  if (onPhase !== undefined && typeof onPhase !== 'function') {
    throw new TypeError('onPhase must be a function when given');
  }
  if (!durations) throw new TypeError('durations is required');
  for (const k of REQUIRED_DURATIONS) requireNonNegativeInt(durations[k], `durations.${k}`);
  requireNonNegativeInt(recoveryPollMs, 'recoveryPollMs');
  for (const k of REQUIRED_FUNCTIONS) {
    if (typeof fns[k] !== 'function') throw new TypeError(`${k} must be a function`);
  }

  let phase = PHASES.IDLE;
  let started = false;
  let aborted = false;
  let wake = null; // resolves the sleep currently in progress

  // Sleep that ends early on abort().
  function sleep(ms) {
    if (aborted) return Promise.reject(new AbortedError());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = null;
        reject(new AbortedError());
      };
    });
  }

  function setPhase(next) {
    phase = next;
    onPhase?.(next);
  }

  function checkAborted() {
    if (aborted) throw new AbortedError();
  }

  async function run() {
    if (started) throw new Error('run() may only be called once per runner');
    started = true;

    let injectAttempted = false;
    let recordingStarted = false;
    let failure = null;

    try {
      setPhase(PHASES.BASELINE);
      await fns.startRecording();
      recordingStarted = true;
      await sleep(durations.baseline);

      setPhase(PHASES.INJECT);
      checkAborted();
      injectAttempted = true;
      await fns.inject();

      setPhase(PHASES.HOLD);
      await sleep(durations.hold);
    } catch (err) {
      failure = err;
    }

    // REVERT always runs once a fault may be active, whatever happened above.
    let revertError = null;
    if (injectAttempted) {
      try {
        if (failure === null) setPhase(PHASES.REVERT);
        await fns.revert();
      } catch (err) {
        revertError = err;
      }
    }

    if (failure === null && revertError === null) {
      try {
        setPhase(PHASES.RECOVERY);
        const deadline = Date.now() + durations.recoveryMax;
        while (!(await fns.allHealthy())) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await sleep(Math.min(recoveryPollMs, remaining));
        }
      } catch (err) {
        failure = err;
      }
    }

    if (recordingStarted) {
      try {
        await fns.stopRecording();
      } catch (err) {
        failure ??= err;
      }
    }

    const error = failure ?? revertError;
    if (error === null) {
      setPhase(PHASES.DONE);
      return PHASES.DONE;
    }
    phase = PHASES.ABORTED;
    try {
      onPhase?.(PHASES.ABORTED);
    } catch {
      // observer failure must not mask the original outcome
    }
    if (error instanceof AbortedError) return PHASES.ABORTED;
    throw error;
  }

  function abort() {
    if (phase === PHASES.DONE || phase === PHASES.ABORTED) return;
    aborted = true;
    if (wake) wake();
  }

  return { run, abort, getPhase: () => phase };
}

// ---------------------------------------------------------------------------------------------
// Wiring to the real system (AGENTS.md 3.2, 4.1, 4.3a, 5, 7).
// ---------------------------------------------------------------------------------------------

const SEVERITY = { HEALTHY: 0, DEGRADED: 1, DOWN: 2 };
const DEFAULT_TTL_MARGIN_SEC = 10;
const DEFAULT_LOAD_RATE = 5;
const CHAOS_TIMEOUT_MS = 3000;

// API / model fault names -> the name core (faultToState) and the services' /chaos use.
const FAULT_NAMES = Object.freeze({
  kill: 'kill',
  overload: 'overload',
  'fault-injection': 'fault',
  'packet-loss': 'packetLoss',
});

/** Thrown by startExperiment when the analyzer pre-check finds a cycle with severity "error". */
export class ExperimentBlockedError extends Error {
  constructor(cycles) {
    super(`experiment blocked: hard dependency cycle ${cycles.map((c) => c.path.join(' -> ')).join('; ')}`);
    this.name = 'ExperimentBlockedError';
    this.code = 'HARD_CYCLE';
    this.cycles = cycles;
  }
}

/**
 * observed (AGENTS.md 3.2): services whose worst state during HOLD was worse than their worst
 * state during BASELINE. Pure. In: samples [{phase, service, state}]. Out: sorted [service].
 */
export function computeObserved(samples) {
  const worst = (phase) => {
    const out = new Map();
    for (const s of samples) {
      if (s.phase !== phase) continue;
      if (!(s.state in SEVERITY)) throw new TypeError(`computeObserved: unknown state "${s.state}"`);
      out.set(s.service, Math.max(out.get(s.service) ?? 0, SEVERITY[s.state]));
    }
    return out;
  };
  const baseline = worst(PHASES.BASELINE);
  const observed = [];
  for (const [service, level] of worst(PHASES.HOLD)) {
    if (level > (baseline.get(service) ?? 0)) observed.push(service);
  }
  return observed.sort();
}

// Default analysis: same merge as POST /analyze (manifest and code edges, undeclared code edges hard),
// plus the manifests' redundancy groups, which prediction needs (4.1) and /analyze does not use.
function analyzeFromDisk(servicesDir) {
  const dir = path.resolve(servicesDir);
  const { codeEdges, manifestEdges } = scanServices(dir);
  const manifestType = new Map(manifestEdges.map((e) => [`${e.from}->${e.to}`, e.type]));
  const merged = new Map();
  for (const e of manifestEdges) merged.set(`${e.from}->${e.to}`, e);
  for (const e of codeEdges) {
    merged.set(`${e.from}->${e.to}`, { ...e, type: manifestType.get(`${e.from}->${e.to}`) ?? 'hard' });
  }
  const groupsOf = new Map();
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, d.name, 'manifest.json');
    if (d.isDirectory() && existsSync(file)) groupsOf.set(d.name, JSON.parse(readFileSync(file, 'utf8')).groups);
  }
  const names = new Set(groupsOf.keys());
  for (const e of merged.values()) {
    names.add(e.from);
    names.add(e.to);
  }
  const graph = buildGraph(
    [...names].map((name) => ({
      name,
      dependsOn: [...merged.values()].filter((e) => e.from === name).map((e) => ({ service: e.to, type: e.type })),
      groups: groupsOf.get(name),
    })),
  );
  return { graph, cycles: findCycles(graph) };
}

const mongoStore = {
  create: async (doc) => (await Experiment.create(doc)).toObject(),
  update: async (id, patch) => {
    await Experiment.updateOne({ _id: id }, { $set: patch });
  },
  insertSamples: async (docs) => {
    await Sample.insertMany(docs);
  },
};

async function postChaos(fetchFn, port, body) {
  const res = await fetchFn(`http://127.0.0.1:${port}/chaos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CHAOS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`POST /chaos on port ${port} answered ${res.status}`);
  await res.arrayBuffer();
}

/**
 * Start one experiment. Resolves once the pre-check passed and the Experiment exists; the run
 * continues in the background.
 *
 * In:  {target, faultType (kill|overload|fault-injection|packet-loss), intensity, ttlSec?} and
 *      deps (all optional, for tests): servicesDir, durations {baseline, hold, recoveryMax},
 *      recoveryPollMs, analyze() -> {graph, cycles}, targets [{name, port, softDeps}], gatewayUrl,
 *      loadRate, pollIntervalMs, pollTimeoutMs, fetchFn, store {create, update, insertSamples},
 *      onPhase(phase) observer.
 * Out: {experimentId, abort(), done: Promise<savedExperiment>}. Rejects before starting with
 *      ExperimentBlockedError on a hard cycle, TypeError on invalid input.
 * done rejects if the run threw (the fault is still reverted and the Experiment saved as "failed").
 * The fault carries a TTL as a second safety net beyond REVERT.
 */
export async function startExperiment({ target, faultType, intensity, ttlSec, ...deps }) {
  const {
    servicesDir,
    durations,
    recoveryPollMs,
    analyze = () => analyzeFromDisk(servicesDir),
    fetchFn = fetch,
    store = mongoStore,
    loadRate = DEFAULT_LOAD_RATE,
    pollIntervalMs,
    pollTimeoutMs,
    onPhase: observer,
  } = deps;
  if (!Object.hasOwn(FAULT_NAMES, faultType)) {
    throw new TypeError(`startExperiment: faultType must be one of ${Object.keys(FAULT_NAMES).join(', ')}`);
  }
  if (!durations) throw new TypeError('startExperiment: durations is required');
  if (servicesDir === undefined && deps.analyze === undefined) {
    throw new TypeError('startExperiment: servicesDir or analyze is required');
  }
  if (servicesDir === undefined && deps.targets === undefined) {
    throw new TypeError('startExperiment: servicesDir or targets is required');
  }
  const targets = deps.targets ?? loadTargets(path.resolve(servicesDir));
  const gatewayUrl =
    deps.gatewayUrl ??
    (() => {
      const gw = targets.find((t) => t.name === 'gateway');
      if (!gw) throw new TypeError('startExperiment: no gateway target and no gatewayUrl given');
      return `http://127.0.0.1:${gw.port}`;
    })();
  const portOf = new Map(targets.map((t) => [t.name, t.port]));
  if (!portOf.has(target)) throw new TypeError(`startExperiment: unknown target "${target}"`);
  const faultName = FAULT_NAMES[faultType];
  const effectiveIntensity = intensity ?? (faultType === 'kill' ? 1 : 0.5);

  // Pre-check: a hard cycle blocks the experiment (AGENTS.md 4.2).
  const { graph, cycles } = await analyze();
  const blocking = cycles.filter((c) => c.severity === 'error');
  if (blocking.length > 0) throw new ExperimentBlockedError(blocking);

  // Predicted: fault -> own state (4.3a) -> propagation (4.1). Throws on an invalid fault.
  const ownState = faultToState({ type: faultName, intensity: effectiveIntensity });
  const predictedStates = predictStates(graph, { [target]: ownState });
  const predicted = Object.keys(predictedStates)
    .filter((s) => predictedStates[s].state === 'DEGRADED' || predictedStates[s].state === 'DOWN')
    .sort();

  if (ttlSec !== undefined && ttlSec * 1000 <= durations.hold) {
    throw new TypeError('startExperiment: ttlSec must outlast the hold phase');
  }
  const faultTtlSec = ttlSec ?? Math.ceil(durations.hold / 1000) + DEFAULT_TTL_MARGIN_SEC;
  const created = await store.create({
    target,
    faultType,
    intensity: effectiveIntensity,
    ttlSec: faultTtlSec,
    durations: {
      baselineSec: durations.baseline / 1000,
      holdSec: durations.hold / 1000,
      recoveryMaxSec: durations.recoveryMax / 1000,
    },
    phase: PHASES.IDLE,
    status: 'running',
    startedAt: new Date(),
    predicted,
    observed: [],
  });
  const experimentId = created._id;

  // Writes to the store are chained so phase updates land in order. A failed write is remembered
  // and thrown at the end; it never stops later writes.
  let writes = Promise.resolve();
  const writeErrors = [];
  const persist = (fn) => {
    writes = writes.then(fn).catch((err) => {
      writeErrors.push(err);
    });
    return writes;
  };

  const allSamples = [];
  let latestTick = [];
  let machine;
  let poller;
  let load;
  // The record already says "running": if any part cannot be built, close it before rethrowing.
  try {
    poller = createHealthPoller({
      experimentId,
      getPhase: () => machine.getPhase(),
      targets,
      intervalMs: pollIntervalMs,
      timeoutMs: pollTimeoutMs,
      fetchFn,
      insertMany: async (docs) => {
        allSamples.push(...docs);
        latestTick = docs;
        await store.insertSamples(docs);
      },
    });
    load = createLoadGenerator({ baseUrl: gatewayUrl, rate: loadRate, fetchFn });

    machine = createExperimentRunner({
      durations,
      recoveryPollMs,
      onPhase: (phase) => {
        persist(() => store.update(experimentId, { phase }));
        observer?.(phase);
      },
      startRecording: () => {
        poller.start();
        load.start();
      },
      inject: async () => {
        await postChaos(fetchFn, portOf.get(target), {
          type: faultName,
          intensity: effectiveIntensity,
          ttlSec: faultTtlSec,
        });
        // The load generator ramps its rate during an overload (AGENTS.md 3.2).
        if (faultName === 'overload') load.setRate(loadRate * Math.max(1, effectiveIntensity));
      },
      revert: async () => {
        load.setRate(loadRate);
        await postChaos(fetchFn, portOf.get(target), {}); // an empty body clears the fault
      },
      stopRecording: async () => {
        await load.stop();
        await poller.stop();
      },
      // Only a tick tagged RECOVERY counts: a tick that began during REVERT but probed after the
      // fault cleared would otherwise end RECOVERY with no RECOVERY samples recorded.
      allHealthy: () =>
        latestTick.length > 0 &&
        latestTick.every((s) => s.phase === PHASES.RECOVERY && s.state === 'HEALTHY'),
    });
  } catch (err) {
    await store.update(experimentId, { phase: PHASES.ABORTED, status: 'failed', endedAt: new Date() });
    throw err;
  }

  const done = (async () => {
    let runError = null;
    let outcome = PHASES.ABORTED;
    try {
      outcome = await machine.run();
    } catch (err) {
      runError = err;
    }
    const status = runError ? 'failed' : outcome === PHASES.DONE ? 'completed' : 'aborted';
    await persist(() =>
      store.update(experimentId, {
        phase: machine.getPhase(),
        status,
        endedAt: new Date(),
        observed: computeObserved(allSamples),
      }),
    );
    if (runError) throw runError;
    if (writeErrors.length > 0) throw writeErrors[0];
    return { ...created, phase: machine.getPhase(), status, predicted, observed: computeObserved(allSamples) };
  })();
  // A caller that only awaits startExperiment must not trigger an unhandled rejection.
  done.catch(() => {});

  return { experimentId, abort: () => machine.abort(), done };
}

/** Start an experiment and wait for it to finish. Same input and errors as startExperiment. */
export async function runExperiment(options) {
  return (await startExperiment(options)).done;
}
