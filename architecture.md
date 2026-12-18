---
title: Architecture
nav_order: 3
---

# Architecture
{: .no_toc }

1. TOC
{:toc}

## System

```mermaid
flowchart TB
  user["Browser"]
  agent["AI agent"]
  mcp["MCP server (stdio, read-only)"]
  subgraph br["BR server (port 4100)"]
    ui["Static UI and /shop"]
    api["/api routes"]
    fwd["/shop-api forwarder"]
    an["Analyzer"]
    run["Experiment runner"]
    poll["Health poller"]
    load["Load generator"]
    core["Pure core functions"]
  end
  mongo[("MongoDB")]
  shop["Shop: 8 Express processes, ports 4000-4007"]
  src["services/*/index.js and manifest.json"]

  user --> ui
  user --> api
  user --> fwd
  api --> an
  api --> run
  an --> src
  an --> core
  run --> core
  run --> poll
  run --> load
  run -- "POST /chaos" --> shop
  poll -- "GET /health" --> shop
  load -- "flows via gateway" --> shop
  fwd -- "4 fixed routes" --> shop
  api --> mongo
  run --> mongo
  poll --> mongo
  agent <-- "stdio" --> mcp
  mcp --> src
  mcp --> core
  mcp -- "GET experiments" --> api
```

The BR server is one Express process, so the UI and API share an origin. The [MCP server](mcp.md) is a separate process that the agent's client starts; it is not served over HTTP. The `core/` functions do no I/O and read no clock, which lets them be tested against fixtures.

## The shop

```mermaid
flowchart LR
  gateway -.-> admin
  gateway -.-> browse
  gateway -.-> cart
  admin --> db
  browse --> db
  browse -.-> recommender
  browse -.-> cache
  cart --> payment
  cart --> db
  payment --> db
  recommender --> cache
  cache --> db
```

Solid edges are hard dependencies, dashed edges are soft. The gateway's three dependencies also form a redundancy group: at least one must be up. The graph has no cycles; cycle detection is tested with fixtures.

| Service | Port | Depends on |
|---|---|---|
| gateway | 4000 | admin, browse, cart (soft; group) |
| admin | 4001 | db (hard) |
| browse | 4002 | db (hard); recommender, cache (soft) |
| cart | 4003 | payment, db (hard) |
| payment | 4004 | db (hard) |
| recommender | 4005 | cache (hard) |
| cache | 4006 | db (hard) |
| db | 4007 | none (in-memory store) |

### Shared contract

- Every service mounts, in this order: health, chaos, routes. Injected failures, including requests lost by packet loss, are therefore counted in the health window.
- `GET /health` returns `service`, `state`, `errorRate`, `p95Ms` and `deps`, computed from a 10 s sliding window of real requests. A response with status 500 or above counts as a failure. `/health` and `/chaos` are never counted.
- `POST /chaos` sets one fault with `type`, `intensity` and `ttlSec` (default 60); an empty body clears it.
- Services listen on `127.0.0.1` unless `SHOP_HOST` says otherwise, because `/chaos` has no authentication.
- Services call each other only through `callService(name, path, opts)` from `shared/serviceClient.js`, with a literal name so the analyzer can see the edge.

### Timeouts

The timeout depends on the service being called, so that a caller outwaits whatever its callee may be waiting on.

| Callee | Timeout |
|---|---|
| db and any unlisted service | 1000 ms |
| cache | 1200 ms |
| recommender, payment, admin | 1400 ms |
| browse, cart | 2800 ms |

The storefront forwarder waits 3000 ms, above all of these.

## Request flow

Loading the product list shows hard and soft dependencies together.

```mermaid
sequenceDiagram
  participant C as Client
  participant G as gateway
  participant B as browse
  participant D as db
  participant R as recommender
  participant K as cache
  C->>G: GET /browse/products
  G->>B: GET /products
  B->>D: GET /products (hard)
  D-->>B: product list
  par soft calls
    B->>R: GET /recommend
    R->>K: GET /views/id (per candidate)
  and
    B->>K: GET /views/id (per product)
  end
  Note over K,D: cache checks each product in db
  B-->>G: products, plus recommendations and views when available
  G-->>C: response
```

If `db` fails, `browse` answers 502 or 504 and the soft calls are not made. If `recommender` or `cache` fails, `browse` still answers 200 without that part, and the failure appears only in its `deps`.

## Experiment flow

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> BASELINE
  BASELINE --> INJECT
  INJECT --> HOLD
  HOLD --> REVERT
  REVERT --> RECOVERY
  RECOVERY --> DONE
  BASELINE --> ABORTED
  INJECT --> ABORTED
  HOLD --> ABORTED
  REVERT --> ABORTED
  RECOVERY --> ABORTED
```

```mermaid
sequenceDiagram
  participant U as UI
  participant A as API
  participant R as Runner
  participant S as Shop
  participant M as MongoDB
  U->>A: POST /api/experiments
  A->>R: startExperiment
  R->>R: analyze, check cycles, predict
  R->>M: create Experiment
  A-->>U: 202 with id
  R->>S: start load and 1 s health polling
  Note over R: BASELINE (default 10 s)
  R->>S: POST /chaos on target
  Note over R: HOLD (default 30 s)
  R->>S: POST /chaos with empty body
  Note over R: RECOVERY until all healthy (default max 30 s)
  R->>S: stop load and polling
  R->>M: status and observed services
```

- **Pre-check.** A cycle with a hard edge blocks the run (HTTP 409). Only one run can be active per server process (also 409).
- **Fault safety.** Once injection has been attempted, the fault is cleared whether the run succeeds, fails or is aborted. It also carries a TTL of the hold duration plus 10 s. On abort or failure the revert happens without a visible `REVERT` phase, and `RECOVERY` is skipped.
- **Load.** 5 flows per second through the gateway, cycling browse, add to cart, pay and admin. During an overload the rate is multiplied by the intensity (at least 1).
- **Observed.** A service is affected if its worst state during `HOLD` is worse than its worst state during `BASELINE`.
- **Status.** `running`, then `completed`, `aborted` or `failed`.

### API

All under `/api`.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | BR server liveness |
| POST | `/analyze` | No body. Stores and returns a graph snapshot (201) |
| GET | `/graph` | Latest snapshot, 404 before the first analyze |
| GET | `/experiment-defaults` | Default durations and limits |
| POST | `/experiments` | `target`, `faultType`, optional `intensity`, `baselineSec`, `holdSec`, `recoveryMaxSec` |
| GET | `/experiments` | Newest first |
| GET | `/experiments/:id` | Includes samples |
| POST | `/experiments/:id/abort` | Returns after the revert has finished |

Errors have the shape `error.message`. Outside `/api`, `/shop-api` forwards only `GET /browse/products`, `GET /admin/stats`, `POST /cart/add` and `POST /cart/checkout` to the gateway, so `/health` and `/chaos` are not reachable through it.

### Stored data

| Model | Holds |
|---|---|
| `Experiment` | target, fault, intensity, TTL, durations, phase, status, times, predicted and observed service lists |
| `Sample` | experiment id, phase, service, time, state, error rate, p95 |
| `GraphSnapshot` | edges with type and source, cycles, drift, creation time |

## Faults

| API name | `/chaos` type | Behavior | Intensity |
|---|---|---|---|
| `kill` | `kill` | Destroys incoming sockets, including `/health` | ignored |
| `overload` | `overload` | Burns CPU for intensity x 300 ms per request; above 8 in flight answers 503 | 0 to 10 |
| `fault-injection` | `fault` | HTTP 500 with that probability | 0 to 1 |
| `packet-loss` | `packetLoss` | With that probability hangs or resets the connection | 0 to 1 |

The API itself does not cap overload intensity at 10; a larger value is accepted and the run then fails at injection.

## State and propagation rules

States are `HEALTHY`, `DEGRADED` and `DOWN`. Thresholds live only in [`shared/thresholds.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/thresholds.js).

### Observed state

1. **DOWN** if unreachable or error rate is at least 50%.
2. Else **DEGRADED** if error rate is at least 5%, or p95 is at least 500 ms, or any **soft** dependency has an error rate of at least 50%.
3. Else **HEALTHY**.

The soft-dependency clause exists because a caller that falls back successfully has no errors of its own, yet is not fully working.

### Predicted state

The fault is turned into the metrics it should produce, and those go through the same classifier, so prediction and observation share one rule: kill means unreachable; fault injection and packet loss mean error rate = intensity; overload means p95 = intensity x 300 ms.

Then, dependencies first:

1. **DOWN** if any hard dependency is DOWN, or every member of a redundancy group is DOWN.
2. Else **DEGRADED** if any hard dependency is DEGRADED, or any soft dependency is DOWN.
3. A DEGRADED soft dependency does **not** propagate, so one slow cache does not turn the whole graph yellow.
4. Else **HEALTHY**.

The final state is the worse of the service's own fault state and the derived one. Services on or behind a cycle have no valid evaluation order and are marked `undefined`.

### Cycles and drift

A depth-first search reports each back edge as an exact closed path. A cycle containing any hard edge is an `error`; a soft-only cycle is a `warning`. Every hard edge that lies on a cycle appears in a reported error cycle, even when it overlaps a soft one.

Drift kinds are `undeclared` (in code, not in the manifest), `stale` (in the manifest, not in code) and `type-mismatch` (declared type differs from observed). An undeclared edge is assumed hard, which can only raise a cycle's severity.

Observed types come from completed `kill` experiments: a direct caller that went DOWN means `hard`, one that stayed up means `soft`. A caller whose own requests failed without it going DOWN is inconclusive. Observed edges feed drift and the snapshot, never cycle detection. See [Drift and edge-type inference](core/drift.md).

## Repository layout

```text
package.json          npm workspaces
scripts/              start.js (everything), shop.js (shop only), test/
shared/               serviceClient, chaosMiddleware, health, thresholds
services/<name>/      index.js, manifest.json, test/
.mcp.json             registers the MCP server
br-tool/server/src/   core/, analyzer/, runner/, api/, routes/, shop/, mcp/, models/, config/, middleware/
br-tool/server/tests/ unit/, integration/, api/, fixtures/
br-tool/server/test/  two further test files
br-tool/client/       React UI served as static ES modules
br-tool/shop/         storefront UI served at /shop
docs/screenshots/     images used by the README
.code0/tasks/         plan notes
```

## Design decisions

| Decision | Reason |
|---|---|
| Real processes, not a simulation | Behavior is measured, not assumed |
| Faults live in each service's own middleware | No network tooling needed; a fault expires by itself |
| One classifier for prediction and observation | The two can be compared directly |
| Health from a 10 s window of real outcomes | "Process is alive" says nothing about whether it works |
| One call path with literal service names | Static analysis stays simple and reliable |
| DFS for reporting cycles, Kahn for ordering | DFS gives the exact path; Kahn only gives the stuck set |
| Timeouts chosen by callee | A hung dependency deeper down does not surface as the wrong hop's timeout |
| UI without a bundler | Nothing to build; API and UI share one origin |
| MongoDB only in the BR tool | The shop's `db` is an in-memory service that can be faulted like any other |

## Known limits

- **Single host.** All processes run on one machine.
- **HTTP-level fault simulation**, including packet loss. No OS network tooling is used.
- **In-memory `db` service.** Carts, orders and view counts are lost on restart. Cart updates are not locked, and checkout is not atomic.
- **Traffic-dependent observation.** A dependency that no synthetic flow exercises in time can show as unaffected although the prediction says otherwise.
- **Observed edge types need completed kill runs.** An edge with no usable evidence gets no observed type, so it cannot show `type-mismatch` drift. Results appear at the next Analyze.
- `blastRadius` is used only by the [MCP server](mcp.md) and tests.
- **No discovery run or combined kill.** Redundancy groups cannot be learned from single kills.
- **Stopping the BR server mid-run** does not abort the experiment: the fault remains until its TTL ends and the record stays `running`.
- **Launchers killed with SIGKILL** leave child processes running.
