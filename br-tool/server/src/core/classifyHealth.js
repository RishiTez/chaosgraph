import {
  DOWN_ERROR_RATE,
  DEGRADED_ERROR_RATE,
  DEGRADED_P95_MS,
  SOFT_DEP_DOWN_ERROR_RATE,
} from '@chaosgraph/shared/thresholds.js';

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function fail(message) {
  throw new TypeError(`classifyHealth: ${message}`);
}

/**
 * The one observation rule of AGENTS.md 4.3.
 * In: sample {reachable, errorRate, p95Ms, deps: {name: {errorRate}}}; softDeps: array or Set of
 * the sample service's soft dependency names (only these count; a hard dependency's failure already
 * shows in the service's own errorRate).
 * Out: 'HEALTHY' | 'DEGRADED' | 'DOWN'. Pure; thresholds come from shared/thresholds.js.
 * An unreachable sample is DOWN whatever its other fields hold. Malformed input throws.
 */
export function classifyHealth(sample, softDeps = []) {
  if (typeof sample !== 'object' || sample === null) fail('sample must be an object');
  if (typeof sample.reachable !== 'boolean') fail('sample.reachable must be a boolean');
  if (!(Array.isArray(softDeps) || softDeps instanceof Set)) fail('softDeps must be an array or Set');

  if (!sample.reachable) return 'DOWN';

  if (!isFiniteNumber(sample.errorRate)) fail('sample.errorRate must be a finite number');
  if (!isFiniteNumber(sample.p95Ms)) fail('sample.p95Ms must be a finite number');
  const deps = sample.deps ?? {};
  if (typeof deps !== 'object' || deps === null || Array.isArray(deps)) fail('sample.deps must be an object');

  if (sample.errorRate >= DOWN_ERROR_RATE) return 'DOWN';
  if (sample.errorRate >= DEGRADED_ERROR_RATE || sample.p95Ms >= DEGRADED_P95_MS) return 'DEGRADED';
  for (const name of softDeps) {
    const dep = deps[name];
    if (dep && dep.errorRate >= SOFT_DEP_DOWN_ERROR_RATE) return 'DEGRADED';
  }
  return 'HEALTHY';
}
