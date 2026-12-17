import { evaluationOrder } from './evaluationOrder.js';

const HEALTHY = 'HEALTHY';
const DEGRADED = 'DEGRADED';
const DOWN = 'DOWN';
const UNDEFINED = 'undefined';
const SEVERITY = { [HEALTHY]: 0, [DEGRADED]: 1, [DOWN]: 2 };

function fail(message) {
  throw new Error(`predictStates: ${message}`);
}

/**
 * Predict every service's state under AGENTS.md 4.1.
 * In: graph {nodes, edges: [{from, to, type}], groups}; ownStates {service: HEALTHY|DEGRADED|DOWN}
 * (faults already turned into states; services absent from the map are HEALTHY).
 * Out: {service: {state, reason}}. Services on or downstream of a cycle get state "undefined".
 * Pure: reads no thresholds or faults. Invalid input throws.
 */
export function predictStates(graph, ownStates = {}) {
  const known = new Set(graph.nodes);
  for (const [service, state] of Object.entries(ownStates)) {
    if (!known.has(service)) fail(`own state given for unknown service "${service}"`);
    if (!(state in SEVERITY)) fail(`invalid own state "${state}" for "${service}"`);
  }

  const { order, stuck } = evaluationOrder(graph);
  const result = {};
  for (const service of stuck) {
    result[service] = { state: UNDEFINED, reason: 'on or downstream of a dependency cycle' };
  }

  for (const service of order) {
    const own = ownStates[service] ?? HEALTHY;
    const deps = graph.edges.filter((e) => e.from === service);

    let derived = HEALTHY;
    let reason = 'no dependency problems';
    const raise = (state, why) => {
      if (SEVERITY[state] > SEVERITY[derived]) {
        derived = state;
        reason = why;
      }
    };

    for (const { to, type } of deps) {
      const depState = result[to].state;
      if (type === 'hard' && depState === DOWN) raise(DOWN, `hard dependency ${to} is DOWN`);
      else if (type === 'hard' && depState === DEGRADED) raise(DEGRADED, `hard dependency ${to} is DEGRADED`);
      else if (type === 'soft' && depState === DOWN) raise(DEGRADED, `soft dependency ${to} is DOWN`);
      // A DEGRADED soft dependency does not propagate.
    }
    for (const group of graph.groups?.[service] ?? []) {
      if (group.every((m) => result[m].state === DOWN)) {
        raise(DOWN, `every member of group [${group.join(', ')}] is DOWN`);
      }
    }

    if (SEVERITY[own] >= SEVERITY[derived] && own !== HEALTHY) {
      result[service] = { state: own, reason: `own fault-induced state is ${own}` };
    } else {
      result[service] = { state: derived, reason };
    }
  }
  return result;
}
