---
title: Cycle detection
parent: Analysis core
nav_order: 2
---

# Cycle detection

Source: [`findCycles.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/findCycles.js)

## findCycles(graph)

- **Output:** `[{path, severity}]`. `path` is closed (`[a, b, a]`; a self-loop is `[a, a]`) and excludes nodes that only lead into the cycle. `severity` is `"error"` if any hop on the reported path is a hard edge, else `"warning"`.
- Throws if an edge references an unknown node. Does not mutate the input.

It runs a three-colour depth-first search over nodes and neighbours in sorted order. Reaching an in-progress node is a back edge, and the stack from that node gives the exact path.

A severity of `error` blocks experiments (see [Experiment runner](../runner/index.md)).

## Hard edges overlapping soft cycles

The search reports one cycle per back edge, which can skip a cycle that passes through an already finished node. In this graph the search alone finds only `[a, b, a]`, a warning:

```mermaid
flowchart LR
  a -.soft.-> b
  b -.soft.-> a
  a -->|hard| c
  c -.soft.-> b
```

So a second pass takes every hard edge that lies on a cycle but on no reported error cycle, and reports that edge plus a shortest path back to its caller. Here it adds `[a, c, b, a]` with severity `error`, and the experiment is blocked.

Not every cycle of a graph is listed. What holds is that every hard edge on a cycle appears in at least one `error` cycle.

## Tests

[`findCycles.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/findCycles.test.js) covers the acyclic shop, the cyclic fixture, soft-only and mixed cycles, a self-loop, two disjoint cycles, path trimming, unknown nodes, input immutability, and hard edges overlapping soft cycles, including an exhaustive check of all 3-node graphs.
