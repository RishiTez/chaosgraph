---
title: Drift and edge-type inference
parent: Analysis core
nav_order: 5
---

# Drift and edge-type inference

## computeDrift(code, manifest, observed = [])

Source: [`computeDrift.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/computeDrift.js)

- **Input:** three arrays of `{from, to, type?}`. With duplicate pairs in one array, the last wins.
- **Output:** items sorted by edge and then kind.
- **Errors:** `TypeError` if an argument is not an array or an edge lacks string `from` and `to`.

| kind | Meaning | Extra fields |
|---|---|---|
| `undeclared` | in code, not in the manifest | |
| `stale` | in the manifest, not in code | |
| `type-mismatch` | manifest and observed types differ | `declared`, `observed` |

Observed edges that have no type or are not in the manifest produce nothing.

`POST /analyze` passes the observed edges built by the two functions below, leaving out those of type `unknown`.

## killObservations(edges, runs)

Source: [`killObservations.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/killObservations.js)

Turns completed kill experiments into the observations `inferEdgeType` takes.

- **Input:** `edges` `[{from, to}]`; `runs` `[{target, samples: [{phase, service, state, errorRate}]}]`, one per run.
- **Output:** `[{from, to, calleeKilled: true, callerState}]` for direct callers of each killed target. `callerState` is the caller's worst state during `HOLD`.
- **Errors:** `TypeError` for non-array arguments, a run without a target and samples, or an unknown state.

A caller yields nothing when the run holds no evidence about the edge:

- the target was never DOWN in `HOLD`;
- the caller has no `HOLD` sample, or was not HEALTHY throughout `BASELINE`;
- the caller is failing but not DOWN (its `errorRate` reached `DEGRADED_ERROR_RATE`, 0.05, in `HOLD`): this is inconclusive, since it looks like a partly used hard dependency rather than a working fallback;
- the caller went DOWN while another of its dependencies was also DOWN, so the failure cannot be attributed to the killed one.

## inferEdgeType(observations)

Source: [`inferEdgeType.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/inferEdgeType.js)

- **Input:** `[{from, to, calleeKilled, callerState}]`, where `from` depends on `to`.
- **Output:** one `{from, to, type}` per distinct edge, in first-seen order.
- **Errors:** `TypeError` for malformed observations.

| Observations for the edge | type |
|---|---|
| callee killed and caller DOWN at least once | `hard` |
| callee killed, caller only DEGRADED or HEALTHY | `soft` |
| no observation with the callee killed | `unknown` |

Hard wins because one run where the caller went down proves it can fail on this edge. Redundancy groups cannot be learned this way. `POST /analyze` calls it on every completed kill run; there is no discovery run that performs the kills for you.

## Tests

- [`killObservations.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/killObservations.test.js): direct callers, missing evidence, unattributable failures and failing callers that stay up.
- [`computeDrift.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/computeDrift.test.js): one of each kind, identical inputs, empty or untyped observed edges, malformed input.
- [`inferEdgeType.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/inferEdgeType.test.js): hard, soft, unknown, conflicting observations in either order, immutability, invalid input.
