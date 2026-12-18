import { DEGRADED_ERROR_RATE } from '@chaosgraph/shared/thresholds.js';

const SEVERITY = { HEALTHY: 0, DEGRADED: 1, DOWN: 2 };

function fail(message) {
  throw new TypeError(`killObservations: ${message}`);
}

// Worst state per service in one phase.
function worstStates(samples, phase) {
  const out = new Map();
  for (const s of samples) {
    if (s.phase !== phase) continue;
    if (!Object.hasOwn(SEVERITY, s.state)) fail(`unknown state "${s.state}"`);
    if (!out.has(s.service) || SEVERITY[s.state] > SEVERITY[out.get(s.service)]) out.set(s.service, s.state);
  }
  return out;
}

/**
 * Turn completed kill runs into the observations inferEdgeType takes (AGENTS.md 4.6).
 * In: edges [{from, to}] (from depends on to); runs [{target, samples: [{phase, service, state}]}],
 * one per completed kill experiment.
 * Out: [{from, to, calleeKilled: true, callerState}], for direct callers of each killed target only.
 * callerState is the caller's worst state during HOLD. A caller yields nothing when the run holds no
 * evidence about the edge: the target was never DOWN in HOLD, the caller has no HOLD sample or was not
 * HEALTHY throughout BASELINE, its own requests failed (errorRate at or above the DEGRADED
 * threshold) without taking it DOWN (a partly used hard dependency, not a fallback), or it went DOWN while another of its dependencies was DOWN too (the
 * failure cannot be attributed to the killed one). Pure; invalid input throws.
 */
export function killObservations(edges, runs) {
  if (!Array.isArray(edges)) fail('edges must be an array');
  if (!Array.isArray(runs)) fail('runs must be an array');
  const dependencies = new Map();
  for (const e of edges) {
    if (!dependencies.has(e.from)) dependencies.set(e.from, new Set());
    dependencies.get(e.from).add(e.to);
  }

  const out = [];
  for (const { target, samples } of runs) {
    if (typeof target !== 'string' || !Array.isArray(samples)) fail('each run needs a target and samples');
    const baseline = worstStates(samples, 'BASELINE');
    const hold = worstStates(samples, 'HOLD');
    if (hold.get(target) !== 'DOWN') continue;
    for (const [from, deps] of dependencies) {
      if (!deps.has(target) || baseline.get(from) !== 'HEALTHY' || !hold.has(from)) continue;
      const callerState = hold.get(from);
      if (callerState === 'DOWN' && [...deps].some((d) => d !== target && hold.get(d) === 'DOWN')) continue;
      const failing = samples.some(
        (s) => s.phase === 'HOLD' && s.service === from && s.errorRate >= DEGRADED_ERROR_RATE,
      );
      if (callerState !== 'DOWN' && failing) continue;
      out.push({ from, to: target, calleeKilled: true, callerState });
    }
  }
  return out;
}
