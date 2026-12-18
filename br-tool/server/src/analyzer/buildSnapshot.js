import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { scanServices } from './scanServices.js';
import { buildGraph } from '../core/buildGraph.js';
import { findCycles } from '../core/findCycles.js';
import { computeDrift } from '../core/computeDrift.js';

// Edge type used for a code edge that has no manifest entry. Code carries no hard/soft intent;
// assuming hard is the conservative choice (it can only raise a cycle to "error", never hide one).
const UNDECLARED_TYPE = 'hard';

function readGroups(servicesDir) {
  const groupsOf = new Map();
  for (const d of readdirSync(servicesDir, { withFileTypes: true })) {
    const file = path.join(servicesDir, d.name, 'manifest.json');
    if (d.isDirectory() && d.name !== 'node_modules' && existsSync(file)) {
      groupsOf.set(d.name, JSON.parse(readFileSync(file, 'utf8')).groups);
    }
  }
  return groupsOf;
}

/**
 * Scan the services on disk and assemble everything a graph snapshot is made of.
 * In: services directory; {withGroups} also reads the manifests' redundancy groups (needed for
 * prediction) and makes every service with a manifest a node, even one with no edges.
 * Out: {edges: [{from, to, type, source}], graph, cycles, drift, warnings, codeEdges, manifestEdges}.
 * drift compares code and manifests only; see withObserved. Reads the disk on every call.
 */
export function buildSnapshot(servicesDir, { withGroups = false } = {}) {
  const { codeEdges, manifestEdges, warnings } = scanServices(servicesDir);

  const manifestType = new Map(manifestEdges.map((e) => [`${e.from}->${e.to}`, e.type]));
  const codeTyped = codeEdges.map((e) => ({
    ...e,
    type: manifestType.get(`${e.from}->${e.to}`) ?? UNDECLARED_TYPE,
  }));

  // Union of both sources, one dependency per pair; buildGraph validates and sorts it.
  const merged = new Map();
  for (const e of [...manifestEdges, ...codeTyped]) merged.set(`${e.from}->${e.to}`, e);
  const groupsOf = withGroups ? readGroups(servicesDir) : new Map();
  const names = new Set(groupsOf.keys());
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
      groups: groupsOf.get(name),
    })),
  );

  return {
    edges: [...manifestEdges, ...codeTyped].map(({ from, to, type, source }) => ({ from, to, type, source })),
    graph,
    cycles: findCycles(graph),
    drift: computeDrift(codeEdges, manifestEdges, []),
    warnings,
    codeEdges,
    manifestEdges,
  };
}

const toStored = ({ from, to, type, source }) => ({ from, to, type, source });

/**
 * Add observed behavior to a snapshot (AGENTS.md 4.5): the observed edges are listed after the
 * code and manifest ones and drift is recomputed against them. Cycles are left as they are, so
 * observed edges never block an experiment. In: a buildSnapshot result and
 * [{from, to, type, source: 'observed'}]. Out: a new snapshot; the input is not modified. Pure.
 */
export function withObserved(snapshot, observed) {
  return {
    ...snapshot,
    edges: [...snapshot.edges, ...observed].map(toStored),
    drift: computeDrift(snapshot.codeEdges, snapshot.manifestEdges, observed),
  };
}
