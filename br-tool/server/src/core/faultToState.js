import { classifyHealth } from './classifyHealth.js';

const OVERLOAD_MS_PER_INTENSITY = 300; // AGENTS.md 3.2 / 4.3a: overload burns intensity * 300 ms per request.

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function fail(message) {
  throw new TypeError(`faultToState: ${message}`);
}

// Fault type -> the metrics it is expected to produce (AGENTS.md 4.3a). Unknown types throw.
const expectedMetrics = {
  kill: () => ({ reachable: false }),
  fault: (i) => ({ reachable: true, errorRate: i, p95Ms: 0 }),
  packetLoss: (i) => ({ reachable: true, errorRate: i, p95Ms: 0 }),
  overload: (i) => ({ reachable: true, errorRate: 0, p95Ms: i * OVERLOAD_MS_PER_INTENSITY }),
};

export const FAULT_TYPES = Object.freeze(Object.keys(expectedMetrics));

/**
 * AGENTS.md 4.3a: the target's own predicted state under a fault.
 * In: {type: 'kill'|'fault'|'packetLoss'|'overload', intensity}. Intensity is ignored for kill.
 * Out: 'HEALTHY' | 'DEGRADED' | 'DOWN', decided by classifyHealth so prediction and observation
 * share one rule. Pure; invalid input throws.
 */
export function faultToState(fault) {
  if (typeof fault !== 'object' || fault === null) fail('fault must be an object');
  if (!Object.hasOwn(expectedMetrics, fault.type)) {
    fail(`unknown fault type ${JSON.stringify(fault.type)}; expected one of ${FAULT_TYPES.join(', ')}`);
  }
  if (fault.type === 'kill') return classifyHealth(expectedMetrics.kill());
  if (!isFiniteNumber(fault.intensity) || fault.intensity < 0) fail('intensity must be a finite number >= 0');
  if ((fault.type === 'fault' || fault.type === 'packetLoss') && fault.intensity > 1) {
    fail('intensity must be within 0..1 for fault and packetLoss');
  }
  return classifyHealth(expectedMetrics[fault.type](fault.intensity));
}
