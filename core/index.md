---
title: Analysis core
nav_order: 6
has_children: true
---

# Analysis core

The files in [`br-tool/server/src/core/`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core) are pure functions: no HTTP, no database, no clock reads. They take plain data and return plain data. The only outside import is the threshold constants in [`shared/thresholds.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/thresholds.js).

## Graph shape

```js
{
  nodes: ['admin', 'db'],                                  // service names
  edges: [{ from: 'admin', to: 'db', type: 'hard' }],      // type: 'hard' | 'soft'
  groups: { gateway: [['admin', 'browse', 'cart']] },      // any-of groups per service
}
```

An edge `from -> to` means **from depends on to**.

## Files

| File | Export | Page |
|---|---|---|
| `faultNames.js` | `FAULT_NAMES`, `defaultIntensity(faultType)`: constants shared by the runner and the MCP server | [MCP server](../mcp.md) |
| `buildGraph.js` | `buildGraph(manifests)` | [Graph construction and traversal](graph.md) |
| `evaluationOrder.js` | `evaluationOrder(graph)` | [Graph construction and traversal](graph.md) |
| `blastRadius.js` | `blastRadius(graph, target)` | [Graph construction and traversal](graph.md) |
| `findCycles.js` | `findCycles(graph)` | [Cycle detection](cycles.md) |
| `classifyHealth.js` | `classifyHealth(sample, softDeps)` | [Health classification and faults](health.md) |
| `faultToState.js` | `faultToState(fault)`, `FAULT_TYPES` | [Health classification and faults](health.md) |
| `predictStates.js` | `predictStates(graph, ownStates)` | [State prediction](prediction.md) |
| `computeDrift.js` | `computeDrift(code, manifest, observed)` | [Drift and edge-type inference](drift.md) |
| `killObservations.js` | `killObservations(edges, runs)` | [Drift and edge-type inference](drift.md) |
| `inferEdgeType.js` | `inferEdgeType(observations)` | [Drift and edge-type inference](drift.md) |

## Who calls what

```mermaid
flowchart LR
  analyze[POST /analyze] --> buildGraph
  analyze --> findCycles
  analyze --> computeDrift
  analyze --> killObservations
  analyze --> inferEdgeType
  runner[experiment runner] --> buildGraph
  runner --> findCycles
  runner --> faultToState
  runner --> predictStates
  poller[health poller] --> classifyHealth
  faultToState --> classifyHealth
  predictStates --> evaluationOrder
```

`blastRadius` is called only by the [MCP server](../mcp.md). That server also calls `evaluationOrder`, `faultToState`, `predictStates`, and `findCycles`, `buildGraph` and `computeDrift` through `analyzer/buildSnapshot.js`.

## Test fixtures

[`tests/fixtures/graphs.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/fixtures/graphs.js) exports two hand-written graphs, deliberately not produced by `buildGraph` so tests can compare against them:

- `shopGraph`: the 8 services, 12 edges and the gateway redundancy group.
- `cyclicGraph`: `shopGraph` plus one hard edge `cache -> recommender`, which closes a cycle.
