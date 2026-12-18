# AGENTS.md: ChaosGraph

Read this file before touching anything in this repository. It is the single source of context for coding agents. `docs/DESIGN.md` is the longer design note; where the two differ, this file wins.

## 1. Purpose

ChaosGraph is a Frigga Cloud internship take-home (MERN stack, plus a README section on how Code0 was used, 3 to 5 activities). Deadline: 2026-12-19 10:13 UTC; target submission-ready by 2026-12-19 08:00 UTC. Deliverable: a public GitHub repository with a README.

The product answers one question about a microservice system: **"If this service fails in this way, what else breaks, and was our prediction right?"** It does that by combining three views of the same dependency graph:

1. **Code**: edges found by static analysis (AST) of the services' source.
2. **Intent**: edges and their hard/soft type declared in each service's manifest.
3. **Behavior**: what actually happened when a fault was injected into a running system.

## 2. Expected end result

A reviewer clones the repo, runs one command to start 8 real Express services and the BR tool, opens the UI (plain React served by the BR server, no build step) and can:

- See the service graph (nodes colored by state, solid edges = hard, dashed = soft), with a cycle panel and a drift panel.
- Pick a target service, a fault type and an intensity, and launch an experiment.
- Watch the experiment move through its phases while the graph recolors from live health samples.
- Scrub a timeline over the recorded samples after the run.
- Read a resilience summary: affected services, time to impact, time to recover, predicted versus observed blast radius.
- Run the analyzer and see code edges, cycles (a hard cycle blocks experiments) and drift between code, manifest and observed behavior.

Plus: unit tests for every pure core function, an integration test for the runner, fault tests, and a README that states the known limits honestly (section 10) and includes a section on how Code0 was used.

## 3. The three sub-systems

```
BR tool (Express + MongoDB + plain React)
  analyzer (AST)                  -> code edges, cycles, drift
  experiment runner               -> contains the Chaos Monkey; owns record start/stop
  health poller + load generator  -> samples tagged {experimentId, phase}
  UI                              -> graph colored by state over time, timeline, reports
        | GET /health, POST /chaos            | reads services/*/ source
Dummy shop: 8 real Express processes
```

### 3.1 Dummy shop (real processes, not a simulation)

Edge convention everywhere: **A -> B means "A depends on B".**

| Service | Port | Depends on |
|---|---|---|
| gateway | 4000 | admin, browse, cart (soft each; redundancy group: at least one must be up) |
| admin | 4001 | db (hard) |
| browse | 4002 | db (hard); recommender, cache (soft) |
| cart | 4003 | payment (hard), db (hard) |
| payment | 4004 | db (hard) |
| recommender | 4005 | cache (hard) |
| cache | 4006 | db (hard) |
| db | 4007 | none. Thin Express service owning an in-memory store. |

The graph is a DAG. The cycle detector is demonstrated with a deliberately bad fixture (`cache -> recommender`), not by breaking the shop.

Every service exposes:

- `GET /health` -> `{service, state, errorRate, p95Ms, deps: {name: {ok, errorRate}}}`, computed from a 10 s sliding window of real request outcomes (deep health, not "process alive").
- `POST /chaos` -> set or clear a fault `{type, intensity, ttlSec}`.
- `/health` and `/chaos` are never faulted.

Shared modules (`shared/`):

- `serviceClient`: the **only** way a service calls another. `callService('payment', path, opts)` takes a **literal** service name (this is what the analyzer looks for), applies a timeout chosen by callee so that a caller always outwaits what its callee waits on (`db` 1 s, `cache` 1.2 s, `recommender`/`payment`/`admin` 1.4 s, `browse`/`cart` 2.8 s), records the outcome per dependency, and returns or throws.
- `chaosMiddleware`: applies the active fault to inbound requests.
- `health`: sliding-window metrics and the `/health` payload.

Soft dependencies must have a real fallback in code (for example browse returns products without recommendations if recommender fails). Hard dependencies fail the request.

### 3.2 Chaos Monkey (lives inside the BR tool's runner)

Faults are applied by the target service's chaos middleware and auto-expire. A run sets the TTL to its HOLD duration plus 10 s; `/chaos` called without `ttlSec` uses 60 s.

| Fault | Behavior | Intensity |
|---|---|---|
| kill | Destroy incoming sockets and fail `/health` (service looks dead). | ignored |
| overload | Each request burns CPU for `intensity * 300 ms`; in-flight requests above a cap get 503. The load generator ramps request rate during the fault. | multiplier |
| fault injection | Return HTTP 500 with probability `intensity` (default 0.5). | 0..1 |
| packet loss | With probability `intensity`, hang or reset the connection so callers hit their timeout. Simulated at the HTTP layer, not the network layer (README says so). | 0..1 |

Experiment state machine:

```
IDLE > BASELINE (10 s) > INJECT > HOLD (30 s) > REVERT > RECOVERY (until all HEALTHY or 30 s) > DONE
any phase can go to ABORTED
```

The durations shown are the recommended defaults (overridable with `BASELINE_MS`, `HOLD_MS`, `RECOVERY_MAX_MS`). Each run may override them in whole seconds: baseline 5 to 300, hold 5 to 600, maximum recovery 5 to 600 (`config/durationLimits.js`). INJECT is a single call and has no duration.

- REVERT runs in a `finally` path, so a crash or abort never leaves a fault active.
- Recording starts at BASELINE and stops at the end of RECOVERY.
- The poller samples every service's `/health` every 1 s.
- The load generator plays synthetic flows (browse, add to cart, pay, admin) for the whole run so every edge carries traffic.
- The analyzer runs before any experiment; a hard-cycle error blocks the experiment.

### 3.3 BR (blast radius) analysis tool

- **Analyzer**: AST scan of `services/*/` for `callService('<literal>', ...)` calls -> code edges. Combined with manifests and observed data to find cycles and drift.
- **Runner**: the state machine above, the Chaos Monkey, the poller and the load generator.
- **API + MongoDB**: stores experiments, samples and graph snapshots.
- **UI (React)**: graph, timeline, experiment form, cycle and drift panels, resilience summary.

## 4. Settled design decisions

### 4.1 States and propagation (predicted state)

States: `HEALTHY`, `DEGRADED`, `DOWN`. For each service, in order:

1. **DOWN** if any hard dependency is DOWN, or if every member of a redundancy group is DOWN.
2. Else **DEGRADED** if any hard dependency is DEGRADED, or any soft dependency is DOWN.
3. A DEGRADED soft dependency does **not** propagate (one slow cache must not yellow the whole graph).
4. Else **HEALTHY**.

A service's final predicted state is the worse of its own fault-induced state and the state derived from its dependencies. Evaluate dependencies before dependents (reverse topological order). One pass is correct only on a DAG; services on or downstream of a cycle get no valid order and are reported as undefined.

### 4.2 Cycles

DFS with an in-progress (grey) state; a back edge to a grey node yields the exact cycle path. (Kahn's algorithm only gives the set of nodes stuck on or behind a cycle, so it is used for ordering, not reporting.) A cycle containing any hard edge = **error** (blocks experiments); a soft-only cycle = **warning**.

### 4.3 Observed state (from the poller)

Thresholds live in one file, `shared/thresholds.js`, imported by both `shared/health.js` (the `state` field of `/health`) and the core's `classifyHealth`. No other file may hard-code them.

`classifyHealth(sample)`, where the sample includes the `deps` map from `/health`:

1. **DOWN** if unreachable or errorRate >= 50%.
2. Else **DEGRADED** if errorRate >= 5%, or p95 >= 500 ms, or any **soft** dependency in `deps` has errorRate >= 50%. (A soft dependency that is DOWN makes the caller fall back, so its own errorRate stays 0; this rule makes the observed state match the predicted DEGRADED. A merely slow soft dependency still does not count, matching rule 3 of 4.1.)
3. Else **HEALTHY**.

### 4.3a Fault -> predicted own state

The target's own predicted state comes from turning the fault into the metrics it is expected to produce and passing them through the same `classifyHealth`, so prediction and observation share one rule:

| Fault | Expected metrics |
|---|---|
| kill | unreachable |
| fault injection | errorRate = intensity |
| packet loss | errorRate = intensity (timeouts count as errors) |
| overload | p95Ms = intensity * 300 |

Examples: fault injection or packet loss at 0.3 -> DEGRADED, at 0.6 -> DOWN; overload at intensity >= ~1.7 -> DEGRADED. `predictStates(graph, faults)` receives these own states and then applies 4.1.

### 4.4 Manifest

Holds intent only: per-edge `type` (`hard` | `soft`) and service-level `groups`. Example (`services/gateway/manifest.json`):

```json
{
  "name": "gateway",
  "port": 4000,
  "dependsOn": [{"service":"admin","type":"soft"},{"service":"browse","type":"soft"},{"service":"cart","type":"soft"}],
  "groups": [{"requireAtLeastOne":["admin","browse","cart"]}]
}
```

### 4.5 Drift

Drift is any disagreement between the three sources: an edge in code but not in the manifest (undeclared dependency), an edge in the manifest but not in code (stale declaration), or a declared type that disagrees with observed behavior (declared soft, but the caller went DOWN when the callee was killed). `computeDrift(code, manifest, observed)` returns these as a list.

### 4.6 Edge-type inference (observed)

Kill X and watch each caller: caller goes DOWN -> hard edge; caller goes DEGRADED or stays HEALTHY with fallback -> soft edge. `inferEdgeType(observations)` implements this. A redundancy group (gateway's any-of) cannot be learned from single kills; it needs a combined kill (stretch).

## 5. Data model (MongoDB, BR tool only)

- `Experiment {_id, target, faultType, intensity, ttlSec, durations: {baselineSec, holdSec, recoveryMaxSec}, phase, status, startedAt, endedAt, predicted: [service], observed: [service]}`
- `Sample {experimentId, phase, service, t, state, errorRate, p95Ms}`
- `GraphSnapshot {edges: [{from, to, type, source: code|manifest|observed}], cycles, drift, createdAt}`

There is no separate `EdgeObservation` model: observed edges (including discovery-run results) are stored inside a GraphSnapshot with `source: observed`.

The shop services do not use MongoDB; `db` is an in-memory Express service.

## 6. Pure core (`br-tool/server/src/core/`)

No I/O, no Mongo, no HTTP, no clock reads. Each is one file, unit-tested.

| Function | Returns |
|---|---|
| `findCycles(graph)` | list of `{path, severity}` |
| `evaluationOrder(graph)` | dependencies-first order, plus nodes stuck on cycles |
| `predictStates(graph, faults)` | predicted state (and reason) per service |
| `blastRadius(graph, target)` | services that can reach target (reverse reachability) |
| `classifyHealth(sample)` | HEALTHY / DEGRADED / DOWN |
| `inferEdgeType(observations)` | hard / soft per edge |
| `computeDrift(code, manifest, observed)` | drift list |
| `killObservations(edges, runs)` | the observations `inferEdgeType` takes, from completed kill runs |
| `faultToState(fault)` | the target's own predicted state under a fault (4.3a), via `classifyHealth` |

Graph shape passed to core: `{nodes: [name], edges: [{from, to, type}], groups: {service: [[member, ...]]}}`.

## 7. API (BR tool)

| Method | Path | Purpose |
|---|---|---|
| GET | `/graph` | latest GraphSnapshot with cycles and drift |
| POST | `/analyze` | run the analyzer, store a new GraphSnapshot |
| GET | `/experiment-defaults` | default phase durations and their limits |
| POST | `/experiments` | `{target, faultType, intensity, baselineSec?, holdSec?, recoveryMaxSec?}` -> start a run (409 if a hard cycle exists or a run is active) |
| GET | `/experiments` | list |
| GET | `/experiments/:id` | experiment with samples, predicted and observed |
| POST | `/experiments/:id/abort` | abort; REVERT still runs |
| POST | `/discovery-run` | stretch: kill each service in turn to infer edge types |

Validate request bodies; return JSON errors with a consistent shape. Outside this API, `/shop-api` forwards an allowlist of four shop routes to the gateway for the `/shop` UI (never `/chaos` or `/health`).

The BR tool also has a read-only MCP server (`br-tool/server/src/mcp/`, registered in `.mcp.json`). It speaks MCP over stdio, not HTTP, and never injects faults, starts or aborts experiments, or writes to Mongo. `get_dependency_graph`, `check_graph`, `inspect_service`, `predict_failure` and `rank_critical_services` read `services/` from disk; `list_experiments` and `get_experiment` only `GET` this API. Arguments and results are listed in the README.

## 8. Repository layout

```
package.json               npm workspaces: shared, services/*, br-tool/server, br-tool/client
AGENTS.md                  this file
docs/DESIGN.md             design note
.mcp.json                  registers the MCP server
services/<name>/           index.js, manifest.json (8 services)
shared/                    serviceClient.js, chaosMiddleware.js, health.js, thresholds.js
br-tool/server/src/
  core/                    pure functions (section 6)
  analyzer/                scanServices.js (AST scan), buildSnapshot.js (graph, cycles, drift; used by the API and MCP)
  runner/                  experimentRunner.js (state machine, load generator, poller)
  api/                     routes.js
  mcp/                     read-only stdio MCP server (index.js, server.js, tools.js)
  models/                  mongoose models (section 5)
  config/                  BR tool settings (ports, Mongo URI, phase durations); not thresholds
br-tool/server/tests/      unit, integration and fault tests
br-tool/client/            plain React 18 UI (index.html, src/*.js as browser ES modules, no JSX, no bundler); served statically by the BR server, which also serves React's UMD builds under /vendor
br-tool/shop/              storefront demo UI, served at /shop by the BR server; reaches the shop only through br-tool/server/src/shop/forwarder.js
tutorial/                  standalone learning page; not part of the product
```

Note: every workspace has its own package.json; the shop service folders contain only package.json until their own steps add code.

## 9. Resolved design gaps

Decided on 2026-12-16; already reflected above.

1. Soft-dependency failure observed as HEALTHY -> `classifyHealth` reads `deps`; a soft dependency at errorRate >= 50% makes the caller DEGRADED (4.3).
2. Fault and intensity -> predicted own state via expected metrics through `classifyHealth` (4.3a).
3. Thresholds in one file, `shared/thresholds.js` (4.3).
4. Model name is `GraphSnapshot`; no `EdgeObservation` model (5).

## 10. Conventions and constraints

- Module style: ESM everywhere (`"type": "module"` in every package.json); tests run with `node --test` (`node:test`).
- Node.js; Express for every server; plain React 18 for the UI (UMD builds from br-tool/server's react and react-dom, `React.createElement` aliased as `h`, no JSX, no Vite/Webpack/Babel/CRA), served by the BR Express server so the API and UI share one origin; MongoDB via mongoose in the BR tool only.
- Service-to-service calls only through `serviceClient.callService` with a literal service name. No other HTTP client in services, or the analyzer misses the edge.
- Core functions stay pure and deterministic so they can be unit-tested against the shop fixture and the cyclic fixture.
- Every fault auto-expires; REVERT always runs.
- Ports 4000 to 4007 for the shop; the BR tool uses its own port.
- Scope beyond section 2 (discovery run, combined-kill group inference, drift in the UI) is stretch and only happens if time remains.
- Known limits to state in the README: single host; HTTP-level fault simulation; in-memory db service; observed edge types depend on traffic exercising each route.
