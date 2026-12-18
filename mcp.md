---
title: MCP server
nav_order: 10
---

# MCP server
{: .no_toc }

1. TOC
{:toc}

The MCP server lets an AI agent analyze the system over the [Model Context Protocol](https://modelcontextprotocol.io). It is **read-only**: it cannot inject faults, start or abort experiments, or write to MongoDB.

It speaks MCP over **stdio**. The client starts it as a child process and exchanges messages on stdin and stdout. It is not an HTTP endpoint, listens on no port, and is not part of the [HTTP API](api.md).

Source: [mcp/index.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/mcp/index.js), [mcp/server.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/mcp/server.js), [mcp/tools.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/mcp/tools.js).

```mermaid
flowchart LR
  agent[AI agent] <-- "stdio" --> mcp[MCP server]
  mcp --> snap[buildSnapshot]
  snap --> src["services/*/index.js and manifest.json"]
  mcp --> core[Pure core functions]
  mcp -- "GET /api/experiments" --> br[BR tool]
  br --> mongo[(MongoDB)]
```

## Connect

Run `npm install` at the repository root. Claude Code reads [`.mcp.json`](https://github.com/RishiTez/chaosgraph/blob/main/.mcp.json) when started from there and asks you to approve the `chaosgraph` server:

```json
{
  "mcpServers": {
    "chaosgraph": { "command": "node", "args": ["br-tool/server/src/mcp/index.js"] }
  }
}
```

Other clients run `node br-tool/server/src/mcp/index.js`, with an absolute path if they do not start in the repository root. `npm run mcp --workspace @chaosgraph/br-server` also works in a terminal, but npm prints a banner on stdout, so use the `node` form in client configs.

| Variable | Default | Purpose |
|---|---|---|
| `SERVICES_PATH` | the repository's `services/` | Folder the graph tools analyze |
| `BR_URL` | `http://127.0.0.1:4100` | BR tool origin, without `/api`, used by the experiment tools |

A `BR_URL` that is not an `http` or `https` URL stops startup with a message on stderr.

## Requirements per tool

| Tool | Needs |
|---|---|
| `get_dependency_graph`, `check_graph`, `inspect_service`, `predict_failure`, `rank_critical_services` | Only the source on disk. No MongoDB, shop or BR tool |
| `list_experiments`, `get_experiment` | The BR tool running, with its MongoDB (`npm start` starts both). Reading past runs does not need the shop |

Runs are created in the UI or with [`POST /api/experiments`](api.md), which needs the shop.

## Graph tools

Each call re-reads the source and manifests from disk. Edge direction: `from -> to` means **from depends on to**.

### get_dependency_graph

No arguments. Returns:

| Field | Meaning |
|---|---|
| `edgeConvention` | The edge direction, as a sentence |
| `services` | Service names |
| `edges` | `{from, to, type, inCode, inManifest}`, one per dependency pair |
| `redundancyGroups` | Any-of groups per service |
| `evaluationOrder` | Services, dependencies first |
| `unordered` | Services on or downstream of a cycle, which have no order |
| `warnings` | Scanner warnings, such as a non-literal service name |

### check_graph

No arguments. Returns `blocksExperiments` (true if any cycle is an `error`), `cycles` (`{path, severity}`), `drift`, `driftScope` and `warnings`.

Drift here compares **code and manifests only**, which `driftScope` states. Drift against observed behavior comes from [`POST /api/analyze`](api.md).

### inspect_service

| Argument | Rule |
|---|---|
| `service` | Required. A service name |

Returns `service`, `dependsOn` and `dependents` (`{service, type, inCode, inManifest}`), `ownRedundancyGroups`, `memberOfGroups` (`{owner, members}`) and `blastRadius`: every service that can reach this one, directly or transitively. It ignores edge types and groups, so it is an upper bound.

### predict_failure

| Argument | Rule |
|---|---|
| `faults` | Required. One or more `{service, type, intensity?}` applied together, at most one per service |
| `type` | `kill`, `overload`, `fault-injection` or `packet-loss` |
| `intensity` | 0 or more. A probability from 0 to 1 for `fault-injection` and `packet-loss` (default 0.5). A multiplier for `overload`, where it is required (about 1.7 or more degrades). Ignored for `kill` |

Returns `targets` (`{service, type, intensity?, ownState}`), `affected` (service names predicted not `HEALTHY`) and `predicted` (`{service, state, reason}`). Nothing is injected; the rules are those of [State prediction](core/prediction.md).

```json
{ "faults": [{ "service": "payment", "type": "kill" }] }
```

On the shop as shipped, this predicts `cart` DOWN, `gateway` DEGRADED and `payment` DOWN.

### rank_critical_services

No arguments. Predicts the effect of killing each service alone and returns `basis` and `ranking`, sorted by most services DOWN, then most DEGRADED. Each item is `{service, killedState, downCount, degradedCount, down, degraded}`; the counts exclude the killed service.

For `predict_failure` and `rank_critical_services`, services on or downstream of a cycle are listed in `undefined`, with a `note`.

## Experiment tools

Both send a `GET` to the BR tool's API, with a 5 s timeout.

### list_experiments

| Argument | Rule |
|---|---|
| `limit` | Optional integer from 1 to 100, default 10 |

Returns `total` and `experiments`, newest first: `{id, target, faultType, intensity, status, phase, startedAt, endedAt, predicted, observed}`.

### get_experiment

| Argument | Rule |
|---|---|
| `id` | Required. 24 hex characters, from `list_experiments` |

Returns `id`, `target`, `faultType`, `intensity`, `status`, `phase`, `startedAt`, `endedAt`, and:

| Field | Meaning |
|---|---|
| `sampleCount` | Number of recorded samples; the samples themselves are never returned |
| `predicted`, `observed` | Service lists |
| `comparison` | `{matched, unexpected, missed}`: in both, only observed, only predicted |
| `timeToImpactSec`, `timeToRecoverSec` | Seconds, using the same definitions as the UI; `null` if it never happened |
| `affected` | `{service, worstState, timeToImpactSec, timeToRecoverSec}` per service that left `HEALTHY` after injection |

While a run is in progress, `observed` and `comparison` are `null` and a `note` says so.

## Errors

Invalid or unknown arguments, an unknown service, an unreachable BR tool and a non-2xx answer come back as tool results with `isError`, carrying a message.

## Tests

[`tests/api/mcp.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/mcp.test.js); see [Testing](testing.md).
