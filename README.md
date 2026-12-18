# ChaosGraph

ChaosGraph answers one question about a microservice system: **"If this service fails in this way, what else breaks, and was our prediction right?"**

It does this by comparing three views of the same dependency graph:

1. **Code**: edges found by static analysis (AST) of the services' source.
2. **Intent**: edges, and whether each is hard or soft, declared in each service's `manifest.json`.
3. **Behavior**: what actually happened when a fault was injected into the running system.

The repository holds a dummy shop (8 real Express processes) and the blast-radius (BR) tool that attacks it: it injects a fault, watches the shop's health every second, and compares the observed damage with the damage it predicted from the graph.

**Documentation:** [rishitez.github.io/chaosgraph](https://rishitez.github.io/chaosgraph/) (architecture, every module, the HTTP API and the tests).

**Contents:** [Features](#features-and-functionality) · [Technologies](#technologies-used) · [Architecture](#application-architecture) · [Setup](#setup-and-installation) · [Running](#running-the-application) · [MCP server](#mcp-server) · [Screenshots and demo](#screenshots-and-demonstration) · [AI development experience](#ai-development-experience) · [Code0 tasks](#tasks-where-code0-was-used) · [Known limits](#known-limits)

## Features and functionality

- **Service graph** with nodes colored by state and edges drawn solid (hard dependency) or dashed (soft dependency), plus cycle and drift panels.
- **Static analyzer** that finds dependency edges in the services' source code, detects cycles and reports drift between code, manifests and observed behavior.
- **Fault experiments**: pick a target service, a fault type, an intensity and phase durations, then watch the run move through its phases while the graph recolors from live health samples.
- **Timeline scrubber** to replay the recorded samples after a run.
- **Resilience summary**: affected services, time to impact, time to recover, and predicted versus observed blast radius.
- **Storefront** at `/shop` that shows what a user of the shop would see while a fault is active.
- **MCP server** that lets an AI agent query the graph, predict failures and read past experiments, read-only (see [MCP server](#mcp-server)).

### Faults

Faults are applied by the target service's own middleware and auto-expire (a run sets the TTL to its hold duration plus 10 s, so if the BR tool dies mid-run the fault can stay active that long). REVERT runs in a `finally` path, so a crash or abort never leaves a fault active.

| Fault | Behavior | Intensity |
|---|---|---|
| kill | Destroy incoming sockets and fail `/health`. | ignored |
| overload | Each request burns CPU for `intensity * 300 ms`; in-flight requests above a cap get 503. | multiplier |
| fault injection | HTTP 500 with probability `intensity`. | 0..1 |
| packet loss | With probability `intensity`, hang or reset the connection so callers time out. | 0..1 |

### State rules

States are `HEALTHY`, `DEGRADED`, `DOWN`. All thresholds live in `shared/thresholds.js`.

**Predicted state.** For each service, dependencies first:

1. DOWN if any hard dependency is DOWN, or every member of a redundancy group is DOWN.
2. Else DEGRADED if any hard dependency is DEGRADED, or any soft dependency is DOWN.
3. A DEGRADED soft dependency does not propagate (one slow cache must not yellow the whole graph).
4. Else HEALTHY.

The target's own state under a fault comes from the expected metrics (kill: unreachable; fault injection and packet loss: errorRate = intensity; overload: p95 = intensity * 300 ms) passed through the same classifier used for observation. The final state is the worse of that and the state derived from dependencies.

**Observed state** (from the 1 s health poller):

1. DOWN if unreachable or errorRate >= 50%.
2. Else DEGRADED if errorRate >= 5%, or p95 >= 500 ms, or any soft dependency reports errorRate >= 50%.
3. Else HEALTHY.

**Cycles** are found by DFS and reported as exact paths. A cycle with any hard edge is an error and blocks experiments; a soft-only cycle is a warning. **Drift** is any disagreement between code, manifest and observed behavior: an undeclared dependency, a stale declaration, or a declared type that behavior contradicts.

## Technologies used

| Area | Technology |
|---|---|
| Runtime | Node.js 20 or newer, ES modules, npm workspaces |
| Backend | Express 5 (every server), with `helmet` and `cors` in the BR tool |
| Database | MongoDB through Mongoose (BR tool only) |
| Frontend | React 18 (UMD builds, no JSX, no build step), served by the BR server |
| Static analysis | `acorn` and `acorn-walk` |
| AI agent interface | Model Context Protocol (`@modelcontextprotocol/sdk`, `zod`) over stdio |
| Testing | `node:test` and `supertest` |

## Application architecture

```
BR tool (Express + MongoDB + plain React)
  analyzer (AST)                  -> code edges, cycles, drift
  experiment runner               -> contains the Chaos Monkey; owns record start/stop
  health poller + load generator  -> samples tagged {experimentId, phase}
  UI                              -> graph colored by state over time, timeline, reports
        | GET /health, POST /chaos            | reads services/*/ source
Dummy shop: 8 real Express processes

AI agent <-- stdio --> MCP server (separate process, read-only)
                         reads services/*/ source; GETs past runs from the BR tool API
```

Edge convention everywhere: **A -> B means "A depends on B".**

| Service | Port | Depends on |
|---|---|---|
| gateway | 4000 | admin, browse, cart (soft each; at least one must be up) |
| admin | 4001 | db (hard) |
| browse | 4002 | db (hard); recommender, cache (soft) |
| cart | 4003 | payment (hard), db (hard) |
| payment | 4004 | db (hard) |
| recommender | 4005 | cache (hard) |
| cache | 4006 | db (hard) |
| db | 4007 | none (in-memory store) |

Every service exposes `GET /health` (computed from a 10 s sliding window of real request outcomes) and `POST /chaos` (set or clear a fault). Services call each other only through `shared/serviceClient`, with a literal service name, which is what lets the analyzer find the edge.

Layout:

```
shared/                 serviceClient, chaosMiddleware, health, thresholds
services/<name>/        the 8 shop services (index.js, manifest.json)
scripts/shop.js         launcher for the shop
br-tool/server/src/     core/ (pure functions), analyzer/, runner/, routes/, models/, config/, mcp/
.mcp.json               registers the MCP server with MCP clients such as Claude Code
br-tool/client/         plain React 18 UI, no build step, served by the BR server
br-tool/shop/           the storefront at /shop, same style as the client
AGENTS.md               design decisions (the source of truth)
```

The API lives under `/api`: `GET /api/graph`, `POST /api/analyze`, `POST /api/experiments` (`{target, faultType, intensity, baselineSec?, holdSec?, recoveryMaxSec?}`; 409 if a hard cycle exists or a run is active), `GET /api/experiment-defaults`, `GET /api/experiments`, `GET /api/experiments/:id`, `POST /api/experiments/:id/abort`.

## Setup and installation

Requirements: Node.js 20 or newer, and MongoDB (installed locally, or a reachable server such as Atlas).

```sh
git clone https://github.com/RishiTez/chaosgraph.git
cd chaosgraph
npm install
```

## Running the application

**Start everything** (the 8 shop services on ports 4000 to 4007, then the BR tool's API and UI on port 4100; Ctrl+C stops them all):

```sh
npm start
```

If something is already listening on port 27017, the script uses that MongoDB and leaves it running. Otherwise it starts `mongod` itself (it must be on your `PATH`), keeps the data in `.mongo-data/`, and stops it on exit. To use a different database, set `MONGO_URI` or create `br-tool/server/.env`; the script then starts no MongoDB. To run only the shop, use `npm run shop`.

Then open <http://localhost:4100>. Other settings are in `br-tool/server/.env.example` (`PORT`, `CORS_ORIGINS`, `SERVICES_PATH`) and can also be set through `POLL_INTERVAL_MS`, `BASELINE_MS`, `HOLD_MS` and `RECOVERY_MAX_MS` (the last three are the default phase durations, in milliseconds; whole seconds within the limits below). `POLL_INTERVAL_MS` must be above 800. The shop services listen on `127.0.0.1`; set `SHOP_HOST` to change that (`/chaos` has no authentication).

In the UI:

1. Press **Analyze** to scan the services' source and fill the cycle and drift panels.
2. Pick a target service, a fault type and an intensity, then **Start**. The graph recolors from live health samples as the run moves through BASELINE, INJECT, HOLD, REVERT and RECOVERY. The form also sets how long each timed phase lasts, prefilled with the recommended values: baseline 10 s (5 to 300), hold 30 s (5 to 600) and maximum recovery 30 s (5 to 600; recovery ends early once every service is healthy).
3. When the run is done, scrub the timeline and read the resilience summary.

### The storefront

With the shop and the BR tool running, open <http://localhost:4100/shop/> (or follow "Open the shop" in the BR tool) and keep it in a window beside the tool. It is a small store that talks to the real shop: the BR server forwards only `GET /browse/products`, `GET /admin/stats`, `POST /cart/add` and `POST /cart/checkout` to the gateway, so `/chaos` is not reachable through it. Every section shows its own state (OK, Degraded, Slow, Failed, Timed out) with the latency, and a request log lists what happened.

Products and admin refresh every 3 s (not while the tab is hidden); the cart and payment are only called when you click. Start an experiment in the BR tool, then watch or click:

| Experiment | What the store shows |
|---|---|
| kill `recommender` | Products still load, but Degraded: no recommendations. |
| kill `cache` | Degraded: no view counts and no recommendations. |
| kill `payment` | Browsing and add to cart work; Pay now fails. |
| kill `db` | Products, admin, add to cart and payment all fail. |
| kill `gateway` | The whole page reports that the store is down, and recovers by itself. |
| overload `gateway`, 3 | Sections time out. Recovery takes about 10 s after the run ends while the queued requests drain. |
| fault-injection `browse`, 0.5 | The product list fails on some refreshes and recovers on others. |

The storefront's requests are real shop traffic, so they are counted in the services' health windows during an experiment. The volume is small next to the load generator's (under 1 request per second per open tab, against about 6), but close the tab for a run whose numbers you want undisturbed.

### MCP server

`br-tool/server/src/mcp/` lets an AI agent analyze the system over the [Model Context Protocol](https://modelcontextprotocol.io). It speaks MCP over **stdio**: the client starts it as a child process. It is not an HTTP endpoint and listens on no port. It is **read-only**: it cannot inject faults, start or abort experiments, or write to MongoDB.

**Connect.** Run `npm install`, then start Claude Code from the repository root; it reads `.mcp.json` and asks you to approve the `chaosgraph` server:

```json
{
  "mcpServers": {
    "chaosgraph": { "command": "node", "args": ["br-tool/server/src/mcp/index.js"] }
  }
}
```

Other clients run the same command, with an absolute path to `index.js` if they do not start in the repository root. Two environment variables are optional: `SERVICES_PATH` (directory to analyze, default the repository's `services/`) and `BR_URL` (BR tool origin, default `http://127.0.0.1:4100`).

**Graph tools.** These read the source and manifests from disk on every call and need neither MongoDB, the shop nor the BR tool.

| Tool | Arguments | Returns |
|---|---|---|
| `get_dependency_graph` | none | `services`, `edges` (`from`, `to`, `type`, `inCode`, `inManifest`), `redundancyGroups`, `evaluationOrder` (dependencies first), `unordered` (stuck on a cycle), `edgeConvention`, scanner `warnings` |
| `check_graph` | none | `cycles` (`path`, `severity`), `blocksExperiments`, `drift` (code against manifests only, as `driftScope` says), `warnings` |
| `inspect_service` | `service` | the service's `dependsOn` and `dependents`, `ownRedundancyGroups`, `memberOfGroups`, `blastRadius` (everything that depends on it, directly or not) |
| `predict_failure` | `faults`: one or more `{service, type, intensity?}`, at most one per service | `targets` (each with its `ownState`), `affected`, `predicted` (`service`, `state`, `reason`) |
| `rank_critical_services` | none | `ranking`, worst first: per service `killedState`, `down`, `degraded`, `downCount`, `degradedCount`; `basis` |

`type` is `kill`, `overload`, `fault-injection` or `packet-loss`. `intensity` is a probability from 0 to 1 for the last two (default 0.5), is required for `overload` (a multiplier; about 1.7 or more degrades) and is ignored for `kill`. `predict_failure` and `rank_critical_services` are static predictions: nothing is injected. When a cycle leaves services without an evaluation order, both also return `undefined` (those services) and a `note`.

**Experiment tools.** These `GET` the BR tool's API, so the BR tool must be running, with its MongoDB (`npm start` starts both). Reading past runs does not need the shop; creating runs does, and is done in the UI or the HTTP API.

| Tool | Arguments | Returns |
|---|---|---|
| `list_experiments` | `limit?` (1 to 100, default 10) | `total` and the newest `experiments`: `id`, `target`, `faultType`, `intensity`, `status`, `phase`, `startedAt`, `endedAt`, `predicted`, `observed` |
| `get_experiment` | `id` (24 hex characters, from `list_experiments`) | the run's fields above, `sampleCount`, `comparison` (`matched`, `unexpected`, `missed`), `timeToImpactSec`, `timeToRecoverSec`, and `affected`: per service `worstState` and both times. While the run is in progress `observed` and `comparison` are `null`. Raw samples are never returned |

Invalid arguments, unknown services and an unreachable BR tool come back as tool errors with a message. More in [br-tool/server/src/mcp/README.md](br-tool/server/src/mcp/README.md).

### Tests

Tests use `node --test`.

```sh
npm test                  # shared modules
npm run test:shop         # smoke test: starts the real shop and checks propagation
```

BR tool tests need a MongoDB (the unit tests do not, but the integration tests do), and they must run one file at a time because several of them start the shop on ports 4000 to 4007:

```sh
MONGO_URI=mongodb://127.0.0.1:27017/chaosgraph_test \
  npm test --workspace @chaosgraph/br-server -- --test-concurrency=1
```

Without `MONGO_URI`, the two Mongo-backed test files fail with a clear message and everything else passes. Coverage: a unit test for every pure core function (run against the shop fixture and a deliberately cyclic fixture), integration tests for the runner, poller, load generator and models, one test per fault type, API tests, and client tests for the graph, panels and timeline.

## Screenshots and demonstration

[Watch the video demonstration](https://github.com/RishiTez/chaosgraph/releases/download/demo-video/chaosgraph-demo.mp4) (MP4, 25 minutes, 90 MB).

The BR tool during the HOLD phase of a `kill` fault on `db` (red = DOWN, amber = DEGRADED, green = HEALTHY; solid edge = hard dependency, dashed = soft):

![Live run](docs/screenshots/live-run.png)

After the run: the timeline scrubber, the replayed graph, and the resilience summary with predicted versus observed blast radius. The red rows are real mismatches between prediction and observation, which is the point of the tool:

![Finished run](docs/screenshots/finished-run.png)

The storefront at `/shop` while `recommender` is killed: products still load through the soft-dependency fallback, and the section reports itself Degraded (see [The storefront](#the-storefront)):

![Storefront with recommender killed](docs/screenshots/storefront.png)

## AI development experience

I used Code0 for three parts of development: planning and implementing a design, writing test cases, and analysing the finished code for ways it could break. The specific tasks are described below, followed by the problems I ran into.

## Tasks where Code0 was used

### Task 1: Plan and implement a design

I used Code0 to implement a piece of code that I had designed. I like how it asks me questions while creating the plan, which keeps design gaps to a minimum. Approving the plan and running tasks with coffee mode is a nice touch for controlled environments.

### Task 2: Write test cases

I follow a TDD approach: write the test cases first, watch them fail, then write the minimal code to make them pass. With Code0, this process was automatic.

### Task 3: Code analysis

Once the code was written, I asked Code0 what could break it. It gave me a number of cases, such as `NaN` and `0` being accepted as valid inputs that could break the system. This helped me fix the code immediately.

### Problems faced while using Code0

- **Discrepancy in commit history:** the agent's messages said none of the code was committed, while `git log` showed that it was.
- **Default branch across sessions:** instead of selecting a working branch for every session, a global setting for a default branch would be much appreciated.
- **Opening new plans automatically:** when a new plan is ready for review, it would be better if the tasks pane opened it automatically.
- **Auto-closing new sessions:** if the prompt box has any content, it would be better not to close that session automatically.

## Known limits

- Single host: all processes run on one machine.
- Faults are simulated at the HTTP layer (including packet loss), not the network layer.
- The `db` service is an in-memory store; the shop does not use MongoDB. MongoDB is used by the BR tool only.
- Observed edge types depend on traffic exercising each route. A dependency that no synthetic flow touches can show as "not affected" even when the prediction says it should be. The finished-run screenshot above shows this: with the recommended phase durations, the observed blast radius of a `db` kill did not include `cache`, `payment` and `recommender`, while the prediction did.
- Redundancy groups (gateway's any-of) cannot be learned from single kills; that needs a combined kill, which is not built.
- The discovery run (killing each service in turn to infer edge types) is a stretch goal and is not part of this version.
- If the shop launcher is killed with SIGKILL it cannot clean up, and its children keep running until stopped by hand.
