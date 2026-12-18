---
title: thresholds
parent: Shared modules
nav_order: 4
---

# thresholds.js

Source: [`shared/thresholds.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/thresholds.js)

One file for the classification thresholds, so the state a service reports and the state the BR tool computes cannot drift apart through separate copies of the numbers. It contains constants only. Rates are fractions from 0 to 1; latency is in milliseconds. All comparisons are "at or above".

| Export | Value | Effect |
|---|---|---|
| `DOWN_ERROR_RATE` | 0.5 | Own error rate at or above this: DOWN. |
| `DEGRADED_ERROR_RATE` | 0.05 | Own error rate at or above this: DEGRADED. |
| `DEGRADED_P95_MS` | 500 | Own p95 latency at or above this: DEGRADED. |
| `SOFT_DEP_DOWN_ERROR_RATE` | 0.5 | A soft dependency's error rate at or above this: the caller is DEGRADED. |

No environment variables, functions or side effects.

## Consumers

- [health.js](health.md) (`computeState`).
- [serviceClient.js](serviceClient.md) uses `DOWN_ERROR_RATE` for the `ok` flag of each dependency.
- The BR tool's core `classifyHealth` ([source](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/classifyHealth.js)).

## Tests

[`shared/test/thresholds.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/thresholds.test.js) pins all four values and asserts that the module exports exactly these four numbers.
