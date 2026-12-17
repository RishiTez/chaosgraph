import path from 'node:path';
import { Router } from 'express';
import { scanServices } from '../analyzer/scanServices.js';
import { buildGraph } from '../core/buildGraph.js';
import { findCycles } from '../core/findCycles.js';
import { computeDrift } from '../core/computeDrift.js';
import { GraphSnapshot } from '../models/index.js';
import { HttpError } from '../middleware/httpError.js';

// Default persistence: the GraphSnapshot model. Injectable so the route can be tested without Mongo.
const mongoStore = {
  save: async (doc) => (await GraphSnapshot.create(doc)).toObject(),
  latest: async () => GraphSnapshot.findOne().sort({ createdAt: -1, _id: -1 }).lean(),
};

// Edge type used for a code edge that has no manifest entry. Code carries no hard/soft intent;
// assuming hard is the conservative choice (it can only raise a cycle to "error", never hide one).
const UNDECLARED_TYPE = 'hard';

const toResponse = ({ edges, cycles, drift, createdAt }) => ({ edges, cycles, drift, createdAt });
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

/**
 * Analyzer routes. Handlers stay thin: scanning, graph building, cycles and drift are delegated.
 * In: {servicesPath, store?}. store is {save(doc) -> doc, latest() -> doc | null}.
 * POST /analyze (no body) -> 201 snapshot {edges, cycles, drift, createdAt}
 * GET  /graph             -> 200 latest snapshot, or 404 if none exists yet.
 */
export function analyzerRouter({ servicesPath, store = mongoStore }) {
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

      const saved = await store.save({
        edges: [...manifestEdges, ...codeTyped].map(({ from, to, type, source }) => ({ from, to, type, source })),
        cycles: findCycles(graph),
        drift: computeDrift(codeEdges, manifestEdges, []),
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
