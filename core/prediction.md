---
title: State prediction
parent: Analysis core
nav_order: 4
---

# State prediction

Source: [`predictStates.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/core/predictStates.js)

## predictStates(graph, ownStates = {})

- **Input:** the graph, and `{service: 'HEALTHY'|'DEGRADED'|'DOWN'}` for faulted services (absent means HEALTHY). The second argument is states, not faults; use [`faultToState`](health.md) first.
- **Output:** `{service: {state, reason}}` for every node.
- **Errors:** throws for an own state on an unknown service or with an invalid value.

Services are evaluated dependencies first ([`evaluationOrder`](graph.md)):

```mermaid
flowchart TD
  s[service] --> d{hard dependency DOWN, or a whole group DOWN?}
  d -->|yes| down[DOWN]
  d -->|no| g{hard dependency DEGRADED, or soft dependency DOWN?}
  g -->|yes| deg[DEGRADED]
  g -->|no| ok[HEALTHY]
```

A DEGRADED soft dependency does not propagate. The final state is the worse of this derived state and the service's own state; on a tie the reason names the own fault.

Services on or downstream of a cycle get the state `"undefined"`, because no valid evaluation order exists. This applies to soft-only cycles too, and to a faulted service on such a cycle. The runner keeps only DEGRADED and DOWN in its `predicted` list, so these services are silently left out of it.

## Tests

[`predictStates.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/predictStates.test.js): a `db` outage taking down all 8 (gateway through its group), hard and soft propagation, the worse-of rule, the cyclic fixture, invalid input.
