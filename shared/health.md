---
title: health
parent: Shared modules
nav_order: 3
---

# health.js

Source: [`shared/health.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/health.js)

Every health number in the shop comes from a sliding-window recorder defined here. The recorder has no Express dependency, no I/O and no clock reads of its own (`now()` is injected). `mountHealth` wires a recorder and `GET /health` onto an Express app.

## Exports

### `WINDOW_MS`

`10_000`. The window length. It is not a classification threshold, so it is not in [thresholds.js](thresholds.md).

### `INJECTED_LOSS`

A symbol that the [packetLoss fault](chaosMiddleware.md) sets to `true` on a response it deliberately loses, so the timing middleware can tell an injected loss from an ordinary client disconnect.

### `createRecorder({ now, windowMs = WINDOW_MS })`

Creates an independent recorder. A service uses one for inbound requests; [serviceClient](serviceClient.md) uses one per dependency.

- `now`: required function returning a finite number of milliseconds that never goes backwards.
- Throws `TypeError` if `now` is not a function or `windowMs` is not a positive finite number.

Returned methods:

| Method | Behaviour |
|---|---|
| `record(ok, ms)` | Stores one outcome. Throws `TypeError` unless `ok` is a boolean and `ms` a finite number of 0 or more. |
| `stats()` | Returns `{count, errorRate, p95Ms}` over the window. An empty window gives all zeros. |
| `size()` | Entries held in memory, including expired ones not yet compacted. Does not prune. |

`record` and `stats` throw `TypeError` if `now()` returns a non-finite value and `RangeError` if it goes backwards. A bad clock would otherwise silently stop entries from expiring.

Internals:

- Entries stay in time order, so pruning only advances a head index. The array is compacted once the expired prefix is at least half of it, which keeps memory bounded even if `stats()` is never called.
- An entry exactly `windowMs` old is kept; older ones are dropped.
- p95 is the nearest-rank percentile, so it is always a latency that actually occurred.

### `computeState({ errorRate, p95Ms, deps, softDeps })`

Returns `'HEALTHY'`, `'DEGRADED'` or `'DOWN'`:

1. DOWN if `errorRate >= 0.5`.
2. DEGRADED if `errorRate >= 0.05`, or `p95Ms >= 500`, or any name in `softDeps` has `deps[name].errorRate >= 0.5`.
3. HEALTHY otherwise.

Only soft dependencies are inspected: a hard dependency's failure already shows in the service's own error rate. A soft failure does not, because the service falls back and answers 200.

Throws `TypeError` for non-finite `errorRate` or `p95Ms`, a `deps` that is not a plain object, or a `softDeps` that is not a `Set`.

The rule is written again in the BR tool's `classifyHealth` ([source](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/classifyHealth.js)), which adds "unreachable is DOWN". Both import the same thresholds.

### `softDependencies(manifest)`

Returns a `Set` of the dependency names declared `soft`. Throws `TypeError` if the manifest is not an object, `name` is not a non-empty string, `dependsOn` is not an array, an entry lacks a `service` string, or a `type` is not `hard` or `soft`.

### `mountHealth(app, { manifest, dependencyStats, inbound, now })`

| Option | Meaning |
|---|---|
| `manifest` | The service manifest. Validated at mount time. |
| `dependencyStats` | Function returning `{name: {ok, errorRate, ...}}`. |
| `inbound` | Optional recorder to use instead of a new one. |
| `now` | Clock, default `performance.now()` (monotonic). |

Returns `{ inbound }`. Throws `TypeError` for an app without `use` and `get`, a bad manifest, or bad option types.

Side effects on the app:

1. A timing middleware that records each request once, when the response emits `finish`, or on `close` for a response marked `INJECTED_LOSS` (always a failure). Success means status below 500; a 4xx is a client error, not a service fault. Paths `/health` and `/chaos` are never recorded, so polling does not change the metrics.
2. `GET /health`, answering 200 with:

```json
{
  "service": "browse",
  "state": "DEGRADED",
  "errorRate": 0,
  "p95Ms": 12.4,
  "deps": { "recommender": { "ok": false, "errorRate": 1 } }
}
```

`count` and `p95Ms` of dependencies are not included in `deps`.

The status is 200 whatever the state; read the `state` field. Mount this before the chaos middleware.

### Behaviour to be aware of

A request lost by the packet loss fault (hung or reset) counts as one error when its connection closes, with the time until the close as its latency. Any other request whose connection closes before a response is sent, such as one the caller abandons, is not counted by the callee; the caller records it as a failure.

## Tests

[`shared/test/injectedLoss.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/injectedLoss.test.js) covers the counting of lost requests on both the reset and hang branches, and that an ordinary disconnect is not recorded.

[`shared/test/health.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/health.test.js) covers the recorder: error rate, p95 (including unsorted input and a single entry), the window boundary, independent recorders, argument validation, a non-finite or backwards clock, and bounded memory over 30,000 records.

[`shared/test/mountHealth.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/mountHealth.test.js) runs a stub Express app on an ephemeral port and covers DOWN at 50% errors, soft versus hard dependency failure, undeclared dependencies, `/health` and `/chaos` not being recorded, 4xx counting as success, the response shape, a slow route giving DEGRADED, an injected recorder, `computeState` boundaries and bad input, `softDependencies`, and mount-time validation.
