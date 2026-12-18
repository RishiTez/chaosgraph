// Read-only MCP tool handlers and result shapers. No protocol code here: handlers take validated
// arguments and return plain JSON objects, or throw an Error whose message tells the agent what to do.
// Nothing here injects faults, starts or aborts experiments, or writes to Mongo.
import { buildSnapshot } from '../analyzer/buildSnapshot.js';
import { blastRadius } from '../core/blastRadius.js';
import { evaluationOrder } from '../core/evaluationOrder.js';
import { faultToState } from '../core/faultToState.js';
import { predictStates } from '../core/predictStates.js';
import { FAULT_NAMES, defaultIntensity } from '../core/faultNames.js';
// The UI's resilience definitions, imported so both report the same numbers. Panels.js is pure ESM.
import { resilienceMetrics, compareBlastRadius } from '../../../client/src/components/Panels.js';

const EDGE_CONVENTION = 'from -> to means "from depends on to"';
const UNDEFINED_NOTE =
  'Services on or downstream of a dependency cycle have no valid evaluation order; their predicted state is "undefined".';
const SEVERITY = { HEALTHY: 0, DEGRADED: 1, DOWN: 2 };
const AFTER_INJECT = new Set(['INJECT', 'HOLD', 'REVERT', 'RECOVERY']);
const FETCH_TIMEOUT_MS = 5000;

function analyze(servicesDir) {
  let snapshot;
  try {
    snapshot = buildSnapshot(servicesDir, { withGroups: true });
  } catch (err) {
    throw new Error(`Cannot analyze the services in ${servicesDir}: ${err.message}`);
  }
  if (snapshot.graph.nodes.length === 0) {
    throw new Error(`No services found in ${servicesDir}; set SERVICES_PATH to the services/ directory`);
  }
  return snapshot;
}

function requireService(graph, name) {
  if (!graph.nodes.includes(name)) {
    throw new Error(`Unknown service "${name}". Valid services: ${graph.nodes.join(', ')}`);
  }
}

// One entry per dependency pair, noting which of the two sources declare it.
function annotatedEdges({ graph, edges }) {
  const has = (source, e) => edges.some((s) => s.source === source && s.from === e.from && s.to === e.to);
  return graph.edges.map((e) => ({ ...e, inCode: has('code', e), inManifest: has('manifest', e) }));
}

function dependencyGraph(snapshot) {
  const { order, stuck } = evaluationOrder(snapshot.graph);
  return {
    edgeConvention: EDGE_CONVENTION,
    services: snapshot.graph.nodes,
    edges: annotatedEdges(snapshot),
    redundancyGroups: snapshot.graph.groups,
    evaluationOrder: order,
    unordered: stuck,
    warnings: snapshot.warnings,
  };
}

function graphCheck({ cycles, drift, warnings }) {
  return {
    blocksExperiments: cycles.some((c) => c.severity === 'error'),
    cycles,
    drift,
    driftScope: 'code vs manifest only; observed behavior is not compared here',
    warnings,
  };
}

function serviceReport(snapshot, service) {
  const { graph } = snapshot;
  requireService(graph, service);
  const edges = annotatedEdges(snapshot);
  const side = (match, other) =>
    edges.filter((e) => e[match] === service).map(({ [other]: name, type, inCode, inManifest }) => ({ service: name, type, inCode, inManifest }));
  return {
    service,
    dependsOn: side('from', 'to'),
    dependents: side('to', 'from'),
    ownRedundancyGroups: graph.groups[service] ?? [],
    memberOfGroups: Object.entries(graph.groups).flatMap(([owner, groups]) =>
      groups.filter((g) => g.includes(service)).map((members) => ({ owner, members })),
    ),
    blastRadius: blastRadius(graph, service),
  };
}

function prediction(snapshot, faults) {
  const { graph } = snapshot;
  const ownStates = {};
  const targets = faults.map(({ service, type, intensity }) => {
    requireService(graph, service);
    if (Object.hasOwn(ownStates, service)) throw new Error(`Service "${service}" appears in more than one fault`);
    if (type === 'overload' && intensity === undefined) {
      throw new Error(`Invalid fault on "${service}": overload needs an explicit intensity (about 1.7 or more degrades)`);
    }
    const effective = intensity ?? defaultIntensity(type);
    try {
      ownStates[service] = faultToState({ type: FAULT_NAMES[type], intensity: effective });
    } catch (err) {
      throw new Error(`Invalid fault on "${service}": ${err.message}`);
    }
    return { service, type, ...(type === 'kill' ? {} : { intensity: effective }), ownState: ownStates[service] };
  });

  const states = predictStates(graph, ownStates);
  const predicted = graph.nodes
    .filter((s) => states[s].state in SEVERITY && states[s].state !== 'HEALTHY')
    .map((s) => ({ service: s, ...states[s] }));
  const unknown = graph.nodes.filter((s) => states[s].state === 'undefined');
  return {
    targets,
    affected: predicted.map((p) => p.service),
    predicted,
    ...(unknown.length > 0 ? { undefined: unknown, note: UNDEFINED_NOTE } : {}),
  };
}

function criticality(snapshot) {
  const { graph } = snapshot;
  const unknown = evaluationOrder(graph).stuck;
  const ranking = graph.nodes.map((service) => {
    const states = predictStates(graph, { [service]: faultToState({ type: 'kill' }) });
    const others = (state) => graph.nodes.filter((s) => s !== service && states[s].state === state);
    const down = others('DOWN');
    const degraded = others('DEGRADED');
    return {
      service,
      killedState: states[service].state,
      downCount: down.length,
      degradedCount: degraded.length,
      down,
      degraded,
    };
  });
  ranking.sort(
    (a, b) => b.downCount - a.downCount || b.degradedCount - a.degradedCount || a.service.localeCompare(b.service),
  );
  return {
    basis: 'predicted effect of killing each service alone; counts exclude the killed service',
    ranking,
    ...(unknown.length > 0 ? { undefined: unknown, note: `${UNDEFINED_NOTE} They are not counted.` } : {}),
  };
}

const experimentHeader = (e) => ({
  id: String(e._id),
  target: e.target,
  faultType: e.faultType,
  intensity: e.intensity,
  status: e.status,
  phase: e.phase,
  startedAt: e.startedAt,
  endedAt: e.endedAt,
});

// Never includes raw samples. Per-service numbers apply the UI's definitions to that service's samples.
export function summarizeExperiment(experiment) {
  const samples = experiment.samples ?? [];
  const overall = resilienceMetrics(samples);
  const affected = overall.affected.map((service) => {
    const own = samples.filter((s) => s.service === service);
    const { timeToImpactSec, timeToRecoverSec } = resilienceMetrics(own);
    const worstState = own
      .filter((s) => AFTER_INJECT.has(s.phase))
      .reduce((worst, s) => (SEVERITY[s.state] > SEVERITY[worst] ? s.state : worst), 'HEALTHY');
    return { service, worstState, timeToImpactSec, timeToRecoverSec };
  });

  const running = experiment.status === 'running';
  const rows = compareBlastRadius(experiment.predicted, experiment.observed);
  const pick = (predicted, observed) =>
    rows.filter((r) => r.predicted === predicted && r.observed === observed).map((r) => r.service);
  return {
    ...experimentHeader(experiment),
    sampleCount: samples.length,
    predicted: experiment.predicted ?? [],
    observed: running ? null : (experiment.observed ?? []),
    comparison: running ? null : { matched: pick(true, true), unexpected: pick(false, true), missed: pick(true, false) },
    timeToImpactSec: overall.timeToImpactSec,
    timeToRecoverSec: overall.timeToRecoverSec,
    affected,
    ...(running ? { note: 'Run still in progress: observed is recorded when it ends; times are partial.' } : {}),
  };
}

function apiClient(apiBase, fetchImpl) {
  const base = `${apiBase.replace(/\/+$/, '')}/api`;
  return async (route) => {
    let res;
    let payload;
    try {
      res = await fetchImpl(`${base}${route}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      payload = await res.json().catch(() => null);
    } catch (err) {
      throw new Error(
        `BR tool is unreachable at ${apiBase} (${err.message}). Start MongoDB, then "npm run shop" and ` +
          '"MONGO_URI=mongodb://127.0.0.1:27017/chaosgraph npm start --workspace @chaosgraph/br-server", ' +
          'or set BR_URL. The graph analysis tools work without it.',
      );
    }
    if (!res.ok) {
      throw new Error(`BR tool answered ${res.status}: ${payload?.error?.message ?? 'no error message'}`);
    }
    if (payload === null) throw new Error(`${base}${route} did not return JSON; check that BR_URL points at the BR tool`);
    return payload;
  };
}

/** In: {servicesDir, apiBase, fetchImpl}. Out: {toolName: async (args) => result}. */
export function createToolHandlers({ servicesDir, apiBase, fetchImpl }) {
  const get = apiClient(apiBase, fetchImpl);
  return {
    get_dependency_graph: async () => dependencyGraph(analyze(servicesDir)),
    check_graph: async () => graphCheck(analyze(servicesDir)),
    inspect_service: async ({ service }) => serviceReport(analyze(servicesDir), service),
    predict_failure: async ({ faults }) => prediction(analyze(servicesDir), faults),
    rank_critical_services: async () => criticality(analyze(servicesDir)),
    list_experiments: async ({ limit }) => {
      const all = await get('/experiments'); // newest first
      return {
        total: all.length,
        experiments: all
          .slice(0, limit)
          .map((e) => ({ ...experimentHeader(e), predicted: e.predicted, observed: e.observed })),
      };
    },
    get_experiment: async ({ id }) => summarizeExperiment(await get(`/experiments/${id}`)),
  };
}
