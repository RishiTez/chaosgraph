---
title: Health classification and faults
parent: Analysis core
nav_order: 3
---

# Health classification and faults

## classifyHealth(sample, softDeps = [])

Source: [`classifyHealth.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/classifyHealth.js)

- **Input:** `sample` is `{reachable, errorRate, p95Ms, deps?: {name: {errorRate}}}`. `softDeps` is an array or `Set` of the service's soft dependency names.
- **Output:** `'HEALTHY'`, `'DEGRADED'` or `'DOWN'`.
- **Errors:** `TypeError` for a non-object sample, a non-boolean `reachable`, a bad `softDeps`, and (when reachable) non-finite `errorRate` or `p95Ms` or a non-object `deps`.

Rules, in order, using [`shared/thresholds.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/thresholds.js):

| Condition | Result |
|---|---|
| not reachable (other fields ignored) | DOWN |
| errorRate >= 0.5 | DOWN |
| errorRate >= 0.05 or p95Ms >= 500 | DEGRADED |
| a soft dependency has errorRate >= 0.5 | DEGRADED |
| otherwise | HEALTHY |

Only soft dependencies are checked because a hard dependency's failure already shows in the service's own error rate, while a soft one is absorbed by a fallback. A slow soft dependency does not count.

The same rule exists as `computeState` in [`shared/health.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/health.js), which fills the `state` field of `/health`. A parity test keeps the two in step.

## faultToState(fault) and FAULT_TYPES

Source: [`faultToState.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/faultToState.js)

Predicts the target's own state: the fault is turned into the metrics it should produce, and those go through `classifyHealth`, so prediction and observation share one rule.

`FAULT_TYPES` is the frozen list `['kill', 'fault', 'packetLoss', 'overload']`. These are the internal names; the runner maps the API names `fault-injection` and `packet-loss` onto them.

| Type | Expected metrics | Allowed intensity |
|---|---|---|
| kill | unreachable | ignored |
| fault | errorRate = intensity | 0 to 1 |
| packetLoss | errorRate = intensity | 0 to 1 |
| overload | p95Ms = intensity * 300 | 0 or more |

It throws `TypeError` for a non-object, an unknown type, or an intensity that is missing, non-finite, negative or out of range. Core puts no upper bound on overload intensity; the services' `/chaos` rejects values above 10.

## Tests

- [`classifyHealth.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/classifyHealth.test.js): threshold boundaries, unreachable, soft versus hard dependencies, malformed input, and parity with `computeState` over 280 samples.
- [`faultToState.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/faultToState.test.js): each fault type and invalid input.
