---
title: HTTP API
nav_order: 9
---

# HTTP API

The BR tool server listens on port 4100 by default. It serves this API under `/api`, a narrow shop forwarder under `/shop-api`, and the two [user interfaces](ui/index.md). See [Server, config and data model](server.md) for how it is wired.

AI agents use the [MCP server](mcp.md) instead. It speaks over stdio and is not part of this HTTP API, though two of its tools `GET` it.

Source: [routes/index.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/routes/index.js), [api/routes.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/api/routes.js), [routes/health.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/routes/health.js), [shop/forwarder.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/shop/forwarder.js).

## Conventions

- Request and response bodies are JSON. The body limit is 100 kB.
- `/api` errors have the shape `{"error": {"message": "..."}}`. In production the message of a 500 is replaced with `Internal Server Error`.
- Malformed JSON is a 400, an oversized body a 413, an unknown route a 404 (`Route not found: METHOD /path`).
- There is no authentication. The server does not bind to a specific host, so it accepts connections on all interfaces. Run it only on a trusted machine or network.
- CORS allows only the origins listed in `CORS_ORIGINS`. With none set, no cross-origin access is granted. CORS does not stop a cross-site request that needs no preflight, such as the body-less `POST /api/analyze` or abort.

| Method | Path | Success |
|---|---|---|
| GET | `/api/health` | 200 |
| POST | `/api/analyze` | 201 |
| GET | `/api/graph` | 200 |
| GET | `/api/experiment-defaults` | 200 |
| POST | `/api/experiments` | 202 |
| GET | `/api/experiments` | 200 |
| GET | `/api/experiments/:id` | 200 |
| POST | `/api/experiments/:id/abort` | 200 |

`AGENTS.md` also lists `POST /discovery-run` as a stretch goal. It is not implemented.

## GET /api/health

```json
{ "status": "ok", "uptime": 12.34 }
```

It reports only that the process is up. It does not check MongoDB or the shop.

## POST /api/analyze

Scans `SERVICES_PATH`, builds the merged graph, finds cycles, infers observed edge types from past runs, computes drift, and stores a new snapshot.

- Request: no body. A non-empty JSON body is a 400 (`POST /analyze takes no request body`).
- A code edge takes the manifest's `hard`/`soft` type. A code edge with no manifest entry is treated as `hard`, so it can only raise a cycle's severity.
- Observed edges are inferred from the stored samples of every `completed` experiment with fault `kill` (see [killObservations](core/drift.md)). Edges of unknown type are left out.
- Drift reports `undeclared`, `stale` and, where an observed type differs from the manifest, `type-mismatch`.
- Observed edges do not affect cycle detection.
- A scan or graph failure (for example an unparsable service file) is a 500.

Response 201:

```json
{
  "edges": [
    { "from": "admin", "to": "db", "type": "hard", "source": "manifest" },
    { "from": "admin", "to": "db", "type": "hard", "source": "code" }
  ],
  "cycles": [],
  "drift": [],
  "createdAt": "2026-01-01T00:00:00.000Z"
}
```

Each edge appears once per source (`manifest`, `code`, `observed`). Cycle items are `{path, severity}`.

## GET /api/graph

Returns the newest snapshot in the same shape. 404 `No graph snapshot yet; run POST /analyze first` if there is none.

## GET /api/experiment-defaults

```json
{
  "defaults": { "baselineSec": 10, "holdSec": 30, "recoveryMaxSec": 30 },
  "limits": {
    "baselineSec": { "min": 5, "max": 300 },
    "holdSec": { "min": 5, "max": 600 },
    "recoveryMaxSec": { "min": 5, "max": 600 }
  }
}
```

Defaults come from the server configuration.

## POST /api/experiments

```json
{ "target": "cache", "faultType": "kill", "holdSec": 20 }
```

| Field | Rule |
|---|---|
| `target` | Required. A service folder name under `SERVICES_PATH`. |
| `faultType` | Required. `kill`, `overload`, `fault-injection` or `packet-loss`. |
| `intensity` | Optional finite number, 0 or more; at most 1 for `fault-injection` and `packet-loss`. Defaults to 1 for `kill` and 0.5 otherwise. |
| `baselineSec`, `holdSec`, `recoveryMaxSec` | Optional whole seconds within the limits above. |

Unknown fields are rejected. The API sets no upper limit for `overload` intensity, but the services' `/chaos` accepts at most 10. A larger value gets a 202, then the run fails at INJECT and is saved with status `failed`.

Response 202: `{"id": "<experiment id>"}`. The run continues in the background.

| Status | When |
|---|---|
| 400 | Body is not a JSON object, a field is invalid, or the runner throws a `TypeError` |
| 409 | A run is already active, or the pre-check found a cycle with severity `error` |
| 500 | Storage or scan failure |

One run is allowed at a time per server process. The active run is held in memory and reserved before the pre-check, so two simultaneous requests cannot both start.

## GET /api/experiments

All experiments, newest `startedAt` first, without samples. There is no pagination.

## GET /api/experiments/:id

The experiment plus `samples`, ordered by time. 404 for an unknown or malformed id.

```json
{
  "_id": "...",
  "target": "cache", "faultType": "kill", "intensity": 1, "ttlSec": 30,
  "durations": { "baselineSec": 10, "holdSec": 20, "recoveryMaxSec": 30 },
  "phase": "DONE", "status": "completed",
  "startedAt": "...", "endedAt": "...",
  "predicted": ["browse", "cache", "recommender"],
  "observed": ["browse", "cache", "recommender"],
  "samples": [
    { "experimentId": "...", "phase": "HOLD", "service": "cache", "t": "...", "state": "DOWN", "errorRate": 0, "p95Ms": 0 }
  ]
}
```

The values are illustrative. `ttlSec` defaults to the hold time plus 10 s. `observed` lists services whose worst state in HOLD was worse than in BASELINE.

## POST /api/experiments/:id/abort

No body. Aborts the run, waits until REVERT has finished, then returns the experiment (without samples).

| Status | When |
|---|---|
| 404 | Unknown id |
| 409 | That experiment is not the active run |

## Shop forwarder: /shop-api

The [storefront](ui/storefront.md) reaches the shop only through this router. It is not a proxy: each route has a fixed method and a fixed upstream path on `http://127.0.0.1:4000`. No client URL, query string or header is sent upstream, so `/health` and `/chaos` are unreachable through it.

| Method | Path | Body |
|---|---|---|
| GET | `/shop-api/browse/products` | none |
| GET | `/shop-api/admin/stats` | none |
| POST | `/shop-api/cart/add` | exactly `{cartId, productId, qty}` |
| POST | `/shop-api/cart/checkout` | exactly `{cartId}` |

Ids match `[A-Za-z0-9_-]{1,64}`. `qty` is an integer from 1 to 99. The POST body is rebuilt from the validated fields. Requiring a JSON content type forces a CORS preflight, so another site cannot post blindly.

The gateway's status and JSON body pass through unchanged. All responses carry `Cache-Control: no-store`. The forwarder's own errors have the shape `{"error": {"code", "message"}}`:

| Status | Code | When |
|---|---|---|
| 400 | `INVALID_BODY` | Wrong, missing or extra fields |
| 404 | `NOT_FOUND` | Not one of the four routes |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | POST without a JSON content type |
| 502 | `GATEWAY_UNREACHABLE` | Connection refused or reset, or a redirect |
| 502 | `GATEWAY_BAD_RESPONSE` | The gateway answered without JSON |
| 504 | `GATEWAY_TIMEOUT` | No complete answer within 3000 ms |

Malformed JSON is rejected earlier by the server's JSON parser, so it has the `/api` error shape (no `code`).

### Exports

`shopForwarder({gatewayUrl, timeoutMs, fetchImpl})` returns an Express router. Defaults: `DEFAULT_GATEWAY_URL` (`http://127.0.0.1:4000`), `DEFAULT_TIMEOUT_MS` (3000, above the longest service-to-service timeout so a live gateway answers first) and global `fetch`. These are not read from environment variables.

## Route factories

- `apiRouter(config, deps)`: mounts `/health`, the analyzer routes and the experiment routes. `deps` (`snapshotStore`, `experimentStore`, `runOptions`) exists for tests.
- `healthRouter()`: the health route.
- `analyzerRouter({servicesPath, store, experiments})`: `store` is `{save(doc), latest()}`, defaulting to the `GraphSnapshot` model; `experiments` is `{list(), samples(id)}`, the past runs, defaulting to the Mongo models. Throws if `servicesPath` is empty.
- `experimentRouter({servicesPath, durations, pollIntervalMs, store, runOptions})`: `store` is `{create, update, insertSamples, list, get, samples}`; defaults to the Mongo models. Throws if `servicesPath` is empty or `durations` is missing.

Tests: see [Testing](testing.md) (`tests/api/`).
