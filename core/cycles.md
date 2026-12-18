---
title: Cycle detection
parent: Analysis core
nav_order: 2
---

# Cycle detection

Source: [`findCycles.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/findCycles.js)

## findCycles(graph)

- **Output:** `[{path, severity}]`. `path` is closed (`[a, b, a]`; a self-loop is `[a, a]`) and excludes nodes that only lead into the cycle. `severity` is `"error"` if any edge on the reported path is hard, else `"warning"`.
- Throws if an edge references an unknown node. Does not mutate the input.

It runs a three-colour depth-first search over nodes and neighbours in sorted order. Reaching an in-progress node is a back edge, and the stack from that node gives the exact path.

A severity of `error` blocks experiments (see [Experiment runner](../runner/index.md)).

## Limitation: not every cycle is reported

One cycle is reported per back edge. A cycle that passes through an already finished node is not listed. This can hide a hard cycle behind a soft one. For these edges:

```mermaid
flowchart LR
  a -.soft.-> b
  b -.soft.-> a
  a -->|hard| c
  c -->|hard| b
```

the function returns only `[a, b, a]` with severity `warning`. The cycle `a -> c -> b -> a`, which has hard edges, is missed, so an experiment would not be blocked.

## Tests

[`findCycles.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/findCycles.test.js) covers the acyclic shop, the cyclic fixture, soft-only and mixed cycles, a self-loop, two disjoint cycles, path trimming, unknown nodes and input immutability. It does not cover overlapping cycles.
