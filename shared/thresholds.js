// Single source of truth for health thresholds (AGENTS.md 4.3).
// Rates are 0..1 fractions; latency is in milliseconds.
// Constants only: classification logic lives in shared/health.js and the core's classifyHealth.

// errorRate at or above this -> DOWN
export const DOWN_ERROR_RATE = 0.5;

// errorRate at or above this -> DEGRADED
export const DEGRADED_ERROR_RATE = 0.05;

// p95Ms at or above this -> DEGRADED
export const DEGRADED_P95_MS = 500;

// a soft dependency whose errorRate is at or above this makes its caller DEGRADED
export const SOFT_DEP_DOWN_ERROR_RATE = 0.5;
