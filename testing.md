---
title: Testing
nav_order: 13
---

# Testing

All tests use `node:test`. API tests use `supertest`; view tests render with `react-dom/server`, without a browser.

## Running

| Command | Runs |
|---|---|
| `npm test` | The `shared` workspace only |
| `npm run test:shop` | The shop smoke test |
| `npm test --workspace @chaosgraph/br-server -- --test-concurrency=1` | All BR server tests |
| `npm test --workspace @chaosgraph/service-cart` | One service's tests (the same pattern works for each service) |

- `tests/integration/models.test.js` and `healthPoller.test.js` need `MONGO_URI` and fail with a message without it.
- `healthPoller.test.js`, `loadGenerator.test.js` and the smoke test start the real shop on ports 4000 to 4007. Run them one at a time, with nothing else on those ports.
- The other tests use stubs or ephemeral ports.

The descriptions below come from reading the test sources.

## shared/test

| File | What it proves |
|---|---|
| [serviceClient.test.js](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/serviceClient.test.js) | `callService`: timeouts, refused connections, HTTP and invalid-JSON errors, per-dependency stats over a 10 s window, the `ok` flag at 50% errors, unknown services, argument validation, manifest resolution, and forwarding of method, headers and body. |
| [chaosMiddleware.test.js](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/chaosMiddleware.test.js) | Each fault type (error, kill, packet loss, overload) and its TTL expiry; clearing; defaults (intensity 0.5, TTL 60 s); validation; `/health` and `/chaos` are not faulted except that kill takes `/health` down; the overload cap releases after a burst; new fault types need one registry entry. |
| [health.test.js](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/health.test.js) | The sliding-window recorder: 10 s window edges, nearest-rank p95, argument and clock validation, bounded memory. |
| [injectedLoss.test.js](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/injectedLoss.test.js) | A request lost to packet loss (reset or hang) counts as one error; `/health` and `/chaos` do not; an ordinary client disconnect is not recorded. |
| [mountHealth.test.js](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/mountHealth.test.js) | The `/health` payload and state: error and p95 thresholds, soft versus hard dependency effect, 4xx counted as success, `/health` and `/chaos` excluded from stats, argument validation. |
| [thresholds.test.js](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/thresholds.test.js) | Threshold values match `AGENTS.md` 4.3 and the module exports constants only. |
| [placeholder.test.js](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/placeholder.test.js) | The workspace is named `@chaosgraph/shared`. |

## services

Each test runs the service under test with real or stub dependencies on ephemeral ports.

| File | What it proves |
|---|---|
| [gateway/test/gateway.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/gateway/test/gateway.test.js) | Routing and body forwarding; only the four shop routes are forwarded, so upstream `/chaos` and `/health` are unreachable; partial failure of browse, cart or admin; DOWN only when all three are stopped; 4xx pass-through; 404 shape; manifest group; `/health` never faulted. |
| [gateway/test/timeouts.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/gateway/test/timeouts.test.js) | With hanging dependencies and default timeouts, each caller outwaits its callee, so browse still falls back and checkout reports cart's own error. |
| [admin/test/admin.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/admin/test/admin.test.js) | `/admin/stats` mirrors db; fails within 1.5 s and reports DOWN when db is stopped; code matches manifest. |
| [browse/test/browse.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/browse/test/browse.test.js) | Full response; soft fallbacks when recommender or cache fail or hang, or return bad data; hard failure without db; manifest match. |
| [cart/test/cart.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/cart/test/cart.test.js) | Add and checkout; validation; payment or db failures; records the known limit that an order can exist when cart's own db call fails after payment. |
| [payment/test/payment.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/payment/test/payment.test.js) | Prices the cart itself and ignores a caller's total; fails fast without db; validation. |
| [recommender/test/recommender.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/recommender/test/recommender.test.js) | Ranking and tie-breaking; hard failure without cache or db; manifest match. |
| [cache/test/cache.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/cache/test/cache.test.js) | View counts; fails fast and reports DOWN without db; validation; manifest match. |
| [db/test/db.test.js](https://github.com/RishiTez/chaosgraph/blob/main/services/db/test/db.test.js) | In-memory storage, data lost on restart, validation, orders and stats, manifest, `/health` not faulted. |

## scripts/test

| File | What it proves |
|---|---|
| [shop.smoke.test.js](https://github.com/RishiTez/chaosgraph/blob/main/scripts/test/shop.smoke.test.js) | The launcher exposes ports 4000 to 4007, the services listen on the IPv4 loopback only, all start HEALTHY, and a db fault under traffic propagates to dependents and clears after its TTL. |

## br-tool/server/test

| File | What it proves |
|---|---|
| [app.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/test/app.test.js) | Health route, JSON 404, malformed JSON 400, configuration errors for port, production CORS and durations. |
| [thresholds.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/test/thresholds.test.js) | The server imports the shared thresholds by package name, as one module instance. |

## br-tool/server/tests/unit

Pure functions are checked against the literal shop and cyclic graphs in [fixtures/graphs.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/fixtures/graphs.js). The cyclic graph adds one edge, `cache -> recommender`.

| File | What it proves |
|---|---|
| [buildGraph.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/buildGraph.test.js) | The 8 manifests produce the shop fixture, independent of order; no mutation; invalid input rejected. |
| [findCycles.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/findCycles.test.js) | Exact cycle paths, hard versus soft severity, self-loops, disjoint cycles, and a hard cycle overlapping a soft one (checked over all 3-node graphs). |
| [evaluationOrder.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/evaluationOrder.test.js) | Dependencies come first; stuck nodes are reported for cycles; deterministic. |
| [predictStates.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/predictStates.test.js) | Propagation rules, the gateway redundancy group, soft DEGRADED not propagating, undefined state behind cycles. |
| [blastRadius.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/blastRadius.test.js) | Reverse reachability, target excluded, terminates on cycles. |
| [classifyHealth.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/classifyHealth.test.js) | Threshold boundaries, soft dependency rule, parity with `shared/health.js`. |
| [faultToState.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/faultToState.test.js) | Each fault's predicted own state. |
| [inferEdgeType.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/inferEdgeType.test.js) | Hard or soft inference from kill observations. |
| [killObservations.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/killObservations.test.js) | Observations from kill runs: direct callers only, none without evidence, unattributable or partly failing callers skipped. |
| [env.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/env.test.js) | `POLL_INTERVAL_MS` of 800 or less is rejected at startup. |
| [computeDrift.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/computeDrift.test.js) | Undeclared, stale and type-mismatch drift; input validation. |
| [scanServices.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/scanServices.test.js) | The AST scan finds the 12 shop edges; ignores comments and strings; warns on non-literal names; throws on unparsable files. |
| [experimentRunner.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/experimentRunner.test.js) | Phase order, revert on errors and aborts, no revert before inject, recovery exit conditions. |
| [shopViewState.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/shopViewState.test.js) | Storefront view states, outage detection, log bound, price format, `shopRequest` never throwing, section fallbacks and the error boundary. |
| [readme.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/readme.test.js) | README sections, commands, screenshot links, known limits and the 3 to 5 Code0 task descriptions. |

## br-tool/server/tests/integration

| File | What it proves |
|---|---|
| [experimentRunner.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/integration/experimentRunner.test.js) | A full run on two stubs: phase tags, predicted and observed, fault cleared on error and abort, hard cycle blocks while a soft one does not, and a poller that cannot be built leaves the run `failed`. |
| [healthPoller.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/integration/healthPoller.test.js) | Against the real shop and MongoDB: samples stored, a killed service shows DOWN within 2 samples, a hung one does not delay others. |
| [loadGenerator.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/integration/loadGenerator.test.js) | Traffic reaches every service and all 12 edges; rate changes; open-loop sending; input validation. |
| [models.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/integration/models.test.js) | Server startup with MongoDB, model round trips and index, schema rejection, missing `MONGO_URI` message. |

## br-tool/server/tests/api

| File | What it proves |
|---|---|
| [analyze.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/analyze.test.js) | Snapshot endpoints; the shop as shipped has no cycles or drift; adding a bad call yields an error cycle and drift; a completed kill run yields observed edges and `type-mismatch` drift; body rejected. |
| [experiments.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/experiments.test.js) | Start, poll, abort, 409 cases, input validation, durations and fault TTL, on two stubs without MongoDB. |
| [mcp.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/mcp.test.js) | The MCP tools against the real shop sources and a temporary services folder, the experiment tools with a stubbed BR tool, argument errors, through the MCP client over an in-memory transport (not stdio). |
| [shopForwarder.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/shopForwarder.test.js) | The allowlist, no forwarding of queries or headers, body validation, 502 and 504 cases, static files, and nested timeouts. |
| [client.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/client.test.js) | React UMD and client files served, API helper errors, experiment list rendering, no Vite or JSX anywhere. |
| [experimentPage.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/experimentPage.test.js) | The form and run controller: a live cache kill, 409 display, intensity rules, abort, graph replacement races, duration prefill. |
| [graphView.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/graphView.test.js) | Edge styles and direction and node colors, checked against the real manifests. |
| [panels.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/panels.test.js) | Time metrics, predicted versus observed highlighting, cycle and drift panels. |
| [timeline.test.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/api/timeline.test.js) | Time points, phase spans, state at a moment, slider rendering. |
