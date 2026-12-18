---
title: Graph construction and traversal
parent: Analysis core
nav_order: 1
---

# Graph construction and traversal

## buildGraph(manifests)

Source: [`buildGraph.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/buildGraph.js)

- **Input:** an array of already-parsed manifest objects `{name, dependsOn?, groups?}`. Missing `dependsOn` or `groups` count as empty.
- **Output:** `{nodes, edges, groups}`. Nodes are sorted, edges are sorted by `from` then `to`, group members are sorted. Services without groups have no key in `groups`. The result does not depend on manifest order, and the input is not mutated.

It throws an `Error` (message prefixed `buildGraph:`) rather than dropping anything:

- `manifests` is not an array, or an entry is not an object
- a name is empty or duplicated
- `dependsOn` or `groups` is not an array
- a dependency is not an object, names an unknown service, has a type other than `hard` or `soft`, or is declared twice
- a group has no non-empty `requireAtLeastOne` list, or a member is not one of the service's dependencies

## evaluationOrder(graph)

Source: [`evaluationOrder.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/evaluationOrder.js)

Orders nodes so that every dependency comes before its dependents (Kahn's algorithm on out-degree).

- **Output:** `{order, stuck}`. `stuck` holds nodes on a cycle or depending, directly or transitively, on one.
- Ties are broken alphabetically. Cycles do not throw; an edge to an unknown node does.

## blastRadius(graph, target)

Source: [`blastRadius.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/blastRadius.js)

Returns every service that can reach `target`, found by breadth-first search along edges backwards. The result is sorted and never contains the target. A visited set makes it terminate on cycles. It throws if the target or an edge endpoint is unknown. It ignores edge types and groups, so it is an upper bound on what could be affected. The [MCP server](../mcp.md) returns it from `inspect_service`; nothing else in the application calls it.

## Tests

- [`buildGraph.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/buildGraph.test.js): the 8 real manifests produce `shopGraph`; order independence; no input mutation; the main rejection cases.
- [`evaluationOrder.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/evaluationOrder.test.js): dependency-first order, stuck nodes on the cyclic fixture, self-loop, empty graph, unknown node, determinism.
- [`blastRadius.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/blastRadius.test.js): results for `db`, `cache` and `gateway`; termination on cycles; unknown target.
