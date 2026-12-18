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

`POST /analyze` currently passes an empty `observed` list, so the application never reports `type-mismatch`.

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

Hard wins because one run where the caller went down proves it can fail on this edge. Redundancy groups cannot be learned this way. No application code calls this function; there is no discovery run.

## Tests

- [`computeDrift.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/computeDrift.test.js): one of each kind, identical inputs, empty or untyped observed edges, malformed input.
- [`inferEdgeType.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/inferEdgeType.test.js): hard, soft, unknown, conflicting observations in either order, immutability, invalid input.
