// Allowed per-run phase durations in whole seconds (AGENTS.md 3.2). INJECT is a single call, not timed.
// The maximums keep a run's sample count and the live view's polling payload bounded, and cap how long
// a fault can outlive a BR tool that died mid-run (fault TTL = hold + margin).
export const DURATION_LIMITS_SEC = Object.freeze({
  baselineSec: Object.freeze({ min: 5, max: 300 }),
  holdSec: Object.freeze({ min: 5, max: 600 }),
  recoveryMaxSec: Object.freeze({ min: 5, max: 600 }),
});

// API / persisted field -> key of config.phaseDurationsMs.
export const DURATION_KEYS = Object.freeze({
  baselineSec: 'baseline',
  holdSec: 'hold',
  recoveryMaxSec: 'recoveryMax',
});
