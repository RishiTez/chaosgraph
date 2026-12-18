import path from 'node:path';
import { Router } from 'express';
import { scanServices } from '../analyzer/scanServices.js';
import { buildGraph } from '../core/buildGraph.js';
import { findCycles } from '../core/findCycles.js';
import { computeDrift } from '../core/computeDrift.js';
import { inferEdgeType } from '../core/inferEdgeType.js';
import { killObservations } from '../core/killObservations.js';
import mongoose from 'mongoose';
import { GraphSnapshot, Experiment, Sample } from '../models/index.js';
import { FAULT_TYPES } from '../models/experiment.js';
import { startExperiment, ExperimentBlockedError } from '../runner/experimentRunner.js';
import { loadTargets } from '../runner/healthPoller.js';
import { DURATION_LIMITS_SEC, DURATION_KEYS } from '../config/durationLimits.js';
import { HttpError } from '../middleware/httpError.js';

// Default persistence: the GraphSnapshot model. Injectable so the route can be tested without Mongo.
const mongoStore = {
  save: async (doc) => (await GraphSnapshot.create(doc)).toObject(),
  latest: async () => GraphSnapshot.findOne().sort({ createdAt: -1, _id: -1 }).lean(),
};

// Observed edges (AGENTS.md 4.5, 4.6) from the stored samples of every completed kill experiment.
async function observedEdges(experiments, edges) {
  const kills = (await experiments.list()).filter((x) => x.faultType === 'kill' && x.status === 'completed');
  const runs = await Promise.all(
    kills.map(async (x) => ({ target: x.target, samples: await experiments.samples(x._id) })),
  );
  return inferEdgeType(killObservations(edges, runs))
    .filter((e) => e.type !== 'unknown')
    .map((e) => ({ ...e, source: 'observed' }));
}

// Edge type used for a code edge that has no manifest entry. Code carries no hard/soft intent;
// assuming hard is the conservative choice (it can only raise a cycle to "error", never hide one).
const UNDECLARED_TYPE = 'hard';

const toResponse = ({ edges, cycles, drift, createdAt }) => ({ edges, cycles, drift, createdAt });
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

/**
 * Analyzer routes. Handlers stay thin: scanning, graph building, cycles and drift are delegated.
 * In: {servicesPath, store?, experiments?}. store is {save(doc) -> doc, latest() -> doc | null};
 * experiments is {list(), samples(id)}, the past runs observed edges are inferred from.
 * Observed edges feed drift and the snapshot only, never cycle detection.
 * POST /analyze (no body) -> 201 snapshot {edges, cycles, drift, createdAt}
 * GET  /graph             -> 200 latest snapshot, or 404 if none exists yet.
 */
export function analyzerRouter({ servicesPath, store = mongoStore, experiments = mongoExperimentStore }) {
  if (typeof servicesPath !== 'string' || servicesPath === '') {
    throw new Error('analyzerRouter: servicesPath must be a non-empty string');
  }
  const servicesDir = path.resolve(servicesPath);
  const router = Router();

  router.post(
    '/analyze',
    wrap(async (req, res) => {
      if (req.body !== undefined && Object.keys(req.body).length > 0) {
        throw new HttpError(400, 'POST /analyze takes no request body');
      }
      const { codeEdges, manifestEdges } = scanServices(servicesDir);

      const manifestType = new Map(manifestEdges.map((e) => [`${e.from}->${e.to}`, e.type]));
      const codeTyped = codeEdges.map((e) => ({
        ...e,
        type: manifestType.get(`${e.from}->${e.to}`) ?? UNDECLARED_TYPE,
      }));

      // Union of both sources, one dependency per pair; buildGraph validates and sorts it.
      const merged = new Map();
      for (const e of [...manifestEdges, ...codeTyped]) merged.set(`${e.from}->${e.to}`, e);
      const names = new Set();
      for (const e of merged.values()) {
        names.add(e.from);
        names.add(e.to);
      }
      const graph = buildGraph(
        [...names].map((name) => ({
          name,
          dependsOn: [...merged.values()]
            .filter((e) => e.from === name)
            .map((e) => ({ service: e.to, type: e.type })),
        })),
      );

      const observed = await observedEdges(experiments, graph.edges);

      const saved = await store.save({
        edges: [...manifestEdges, ...codeTyped, ...observed].map(({ from, to, type, source }) => ({ from, to, type, source })),
        cycles: findCycles(graph),
        drift: computeDrift(codeEdges, manifestEdges, observed),
        createdAt: new Date(),
      });
      res.status(201).json(toResponse(saved));
    }),
  );

  router.get(
    '/graph',
    wrap(async (_req, res) => {
      const latest = await store.latest();
      if (!latest) throw new HttpError(404, 'No graph snapshot yet; run POST /analyze first');
      res.json(toResponse(latest));
    }),
  );

  return router;
}

// Default experiment persistence. Extends the runner's store ({create, update, insertSamples})
// with the reads the API needs. Injectable so the routes can be tested without Mongo.
const mongoExperimentStore = {
  create: async (doc) => (await Experiment.create(doc)).toObject(),
  update: async (id, patch) => {
    await Experiment.updateOne({ _id: id }, { $set: patch });
  },
  insertSamples: async (docs) => {
    await Sample.insertMany(docs);
  },
  list: async () => Experiment.find().sort({ startedAt: -1, _id: -1 }).lean(),
  get: async (id) => (mongoose.isValidObjectId(id) ? Experiment.findById(id).lean() : null),
  samples: async (id) => Sample.find({ experimentId: id }).sort({ t: 1 }).lean(),
};

const ZERO_TO_ONE_FAULTS = new Set(['fault-injection', 'packet-loss']);

// Validates the optional per-run durations. Returns only the given ones, in ms, keyed for the runner.
function parseDurations(fields) {
  const out = {};
  for (const [field, key] of Object.entries(DURATION_KEYS)) {
    const value = fields[field];
    if (value === undefined) continue;
    const { min, max } = DURATION_LIMITS_SEC[field];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new HttpError(400, `${field} must be a whole number of seconds between ${min} and ${max}`);
    }
    out[key] = value * 1000;
  }
  return out;
}

// Validates the POST /experiments body. Returns {target, faultType, intensity?, durations} or throws 400.
function parseStartBody(body, knownTargets) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  const { target, faultType, intensity, baselineSec, holdSec, recoveryMaxSec, ...extra } = body;
  const unknownKeys = Object.keys(extra);
  if (unknownKeys.length > 0) throw new HttpError(400, `Unknown field(s): ${unknownKeys.join(', ')}`);
  if (typeof target !== 'string' || !knownTargets.includes(target)) {
    throw new HttpError(400, `target must be one of: ${knownTargets.join(', ')}`);
  }
  if (!FAULT_TYPES.includes(faultType)) {
    throw new HttpError(400, `faultType must be one of: ${FAULT_TYPES.join(', ')}`);
  }
  if (intensity !== undefined) {
    if (typeof intensity !== 'number' || !Number.isFinite(intensity) || intensity < 0) {
      throw new HttpError(400, 'intensity must be a non-negative number');
    }
    if (ZERO_TO_ONE_FAULTS.has(faultType) && intensity > 1) {
      throw new HttpError(400, `intensity for ${faultType} must be between 0 and 1`);
    }
  }
  return { target, faultType, intensity, durations: parseDurations({ baselineSec, holdSec, recoveryMaxSec }) };
}

/**
 * Experiment routes. Handlers stay thin: the runner owns the run.
 * In: {servicesPath, durations, store?, runOptions?}. runOptions are extra startExperiment
 * dependencies (targets, analyze, gatewayUrl, fetchFn, ...), for tests. store is
 * {create, update, insertSamples, list, get(id), samples(id)}.
 * GET  /experiment-defaults    -> 200 {defaults: {baselineSec, holdSec, recoveryMaxSec}, limits}
 * POST /experiments            {target, faultType, intensity?, baselineSec?, holdSec?,
 *                               recoveryMaxSec?} -> 202 {id}
 *                              400 bad input; 409 hard cycle or a run already active.
 * GET  /experiments            -> 200 [experiment]
 * GET  /experiments/:id        -> 200 experiment + samples; 404 unknown id.
 * POST /experiments/:id/abort  -> 200 experiment once REVERT has finished; 404 unknown;
 *                              409 if that run is not active.
 * One run at a time per process: the active handle is held in memory.
 */
export function experimentRouter({ servicesPath, durations, pollIntervalMs, store = mongoExperimentStore, runOptions = {} }) {
  if (typeof servicesPath !== 'string' || servicesPath === '') {
    throw new Error('experimentRouter: servicesPath must be a non-empty string');
  }
  if (!durations) throw new Error('experimentRouter: durations is required');
  const servicesDir = path.resolve(servicesPath);
  const router = Router();
  let active = null; // {id, abort, done}; set synchronously so two requests cannot both start

  router.post(
    '/experiments',
    wrap(async (req, res) => {
      const targets = runOptions.targets ?? loadTargets(servicesDir);
      const { durations: overrides, ...input } = parseStartBody(req.body, targets.map((t) => t.name));
      if (active) throw new HttpError(409, `Experiment ${active.id} is already running`);
      active = { id: null }; // reserve the slot while the pre-check runs
      let run;
      try {
        run = await startExperiment({
          ...input,
          servicesDir,
          durations: { ...durations, ...overrides },
          pollIntervalMs,
          store,
          ...runOptions,
        });
      } catch (err) {
        active = null;
        if (err instanceof ExperimentBlockedError) throw new HttpError(409, err.message);
        if (err instanceof TypeError) throw new HttpError(400, err.message);
        throw err;
      }
      const handle = { id: String(run.experimentId), abort: run.abort, done: run.done };
      active = handle;
      run.done
        .catch((err) => console.error(`experiment ${handle.id} failed:`, err))
        .finally(() => {
          if (active === handle) active = null;
        });
      res.status(202).json({ id: handle.id });
    }),
  );

  router.get('/experiment-defaults', (_req, res) => {
    const defaults = Object.fromEntries(
      Object.entries(DURATION_KEYS).map(([field, key]) => [field, durations[key] / 1000]),
    );
    res.json({ defaults, limits: DURATION_LIMITS_SEC });
  });

  router.get(
    '/experiments',
    wrap(async (_req, res) => {
      res.json(await store.list());
    }),
  );

  router.get(
    '/experiments/:id',
    wrap(async (req, res) => {
      const experiment = await store.get(req.params.id);
      if (!experiment) throw new HttpError(404, `Experiment not found: ${req.params.id}`);
      res.json({ ...experiment, samples: await store.samples(experiment._id) });
    }),
  );

  router.post(
    '/experiments/:id/abort',
    wrap(async (req, res) => {
      const experiment = await store.get(req.params.id);
      if (!experiment) throw new HttpError(404, `Experiment not found: ${req.params.id}`);
      const handle = active;
      if (!handle || handle.id !== String(experiment._id)) {
        throw new HttpError(409, `Experiment ${req.params.id} is not running`);
      }
      handle.abort();
      await handle.done.catch(() => {}); // REVERT has finished once done settles
      res.json(await store.get(req.params.id));
    }),
  );

  return router;
}
