---
title: Server, config and data model
nav_order: 11
---

# Server, config and data model

This page covers the BR tool server outside the pure core, analyzer and runner. Its endpoints are on [HTTP API](api.md).

All paths below are under [br-tool/server/](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/package.json).

## Startup

[src/server.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/server.js) exports `startServer(config)`. It connects to MongoDB, builds the app, listens on `config.port` and returns `{server, close}`. `close()` closes the HTTP server and disconnects MongoDB. It rejects if `MONGO_URI` is missing, the connection fails or the port cannot be bound.

When run directly it calls `loadConfig()`, logs the port, and closes cleanly on SIGINT or SIGTERM. A startup error prints `Startup failed: ...` and exits with code 1. Shutdown does not abort an active experiment first; the fault's TTL is what clears it in that case.

`npm start` in this workspace does not read `.env`. `npm run dev` does (and restarts on changes). The root `npm start` launcher passes `.env` to the server if the file exists.

```mermaid
flowchart LR
  S[server.js] --> C[loadConfig]
  S --> D[connectDb]
  S --> A[createApp]
  A --> API["/api"]
  A --> F["/shop-api forwarder"]
  A --> SH["/shop static"]
  A --> CL["/ static client"]
```

## Application

[src/app.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/app.js) exports `createApp(config, deps)`, an Express app that does not listen or touch the database, so tests can use it directly. In order it applies:

1. `helmet()` security headers (`x-powered-by` is disabled), CORS for `config.corsOrigins`, and a 100 kB JSON parser.
2. `GET /vendor/react.development.js` and `/vendor/react-dom.development.js`, taken from the installed React 18 packages. The files are located through each package's main entry because its export map hides `umd/`.
3. `/api`, then `/shop-api` (`deps.shop` overrides forwarder options in tests).
4. `GET /shop/thresholds.js`, which serves `shared/thresholds.js` to the browser, then the static `br-tool/shop/` folder.
5. The static `br-tool/client/` folder.
6. The JSON 404 and error handlers.

`sendFile` uses `dotfiles: 'allow'` so a clone under a dot-directory still works.

The client folder is served whole, so its `package.json`, `README.md`, `public/` and any local `node_modules/` are also reachable over HTTP. See [BR tool client](ui/br-client.md#unused-leftovers).

## Database connection

[src/db.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/db.js):

- `connectDb(config)`: throws `MONGO_URI is not set...` if there is no URI. Connects with a 5 s server selection timeout and returns the Mongoose connection.
- `disconnectDb()`: disconnects Mongoose.

## Configuration

[src/config/env.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/config/env.js) exports `loadConfig(env = process.env)`. It returns a frozen object, or throws `Invalid environment configuration: ...`.

| Variable | Default | Rule |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `PORT` | `4100` | Integer 0 to 65535 (0 picks a free port) |
| `CORS_ORIGINS` | empty | Comma-separated; required in production |
| `MONGO_URI` | none | Required to start the server, not to build the app |
| `SERVICES_PATH` | `../../services` | Resolved against the working directory |
| `POLL_INTERVAL_MS` | `1000` | Integer above 800 (the health probe timeout) |
| `BASELINE_MS` | `10000` | Whole seconds, 5 to 300 s |
| `HOLD_MS` | `30000` | Whole seconds, 5 to 600 s |
| `RECOVERY_MAX_MS` | `30000` | Whole seconds, 5 to 600 s |

[.env.example](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/.env.example) lists the first four. Its `CORS_ORIGINS=http://localhost:3000` is not needed for the bundled UIs, which are same-origin. `.gitignore` excludes `node_modules` and `.env`.

[src/config/durationLimits.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/config/durationLimits.js):

- `DURATION_LIMITS_SEC`: frozen `{min, max}` per `baselineSec`, `holdSec`, `recoveryMaxSec`. The maximums bound the sample count and the polling payload, and how long a fault can outlive a tool that died mid-run.
- `DURATION_KEYS`: maps those API field names to the keys of `config.phaseDurationsMs` (`baseline`, `hold`, `recoveryMax`).

The same limits validate both environment defaults and per-run values, so the UI's prefilled values are always valid. Health thresholds are not here; they are in `shared/thresholds.js`.

[src/config/polling.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/config/polling.js) exports `POLL_TIMEOUT_MS` (800), after which the health poller abandons a `/health` probe. `loadConfig` requires `POLL_INTERVAL_MS` to be above it, so one tick never overlaps the next.

## Error handling

- [middleware/httpError.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/middleware/httpError.js): `new HttpError(status, message)`.
- [middleware/errorHandler.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/middleware/errorHandler.js): `notFound` raises a 404 `HttpError`. `errorHandler(config)` keeps the status of an `HttpError` or any 4xx error, turns everything else into 500, logs 500s, and hides their message in production.

## Data model

MongoDB is used only by the BR tool. [models/index.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/models/index.js) re-exports the three models and the constants. No model has a version key.

### Experiment

[models/experiment.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/models/experiment.js)

| Field | Type and default |
|---|---|
| `target` | String, required |
| `faultType` | required, one of `FAULT_TYPES` |
| `intensity` | Number, default 0.5, min 0 |
| `ttlSec` | Number, default 60, min 1 |
| `durations` | `{baselineSec, holdSec, recoveryMaxSec}`, each min 0 |
| `phase` | one of `PHASES`, default `IDLE` |
| `status` | one of `STATUSES`, default `running` |
| `startedAt`, `endedAt` | Date |
| `predicted`, `observed` | arrays of service names, default empty |

- `PHASES`: `IDLE`, `BASELINE`, `INJECT`, `HOLD`, `REVERT`, `RECOVERY`, `DONE`, `ABORTED`
- `FAULT_TYPES`: `kill`, `overload`, `fault-injection`, `packet-loss`
- `STATUSES`: `running`, `completed`, `aborted`, `failed`

A run is not resumed or repaired after a server restart, so an interrupted experiment can stay `running` in the database.

### Sample

[models/sample.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/models/sample.js): `experimentId` (ObjectId), `phase`, `service`, `t` (Date), `state` (`HEALTHY`, `DEGRADED`, `DOWN`), all required; `errorRate` (0 to 1) and `p95Ms` (0 or more), default 0. Indexed on `{experimentId, t}`.

### GraphSnapshot

[models/graphSnapshot.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/models/graphSnapshot.js): `edges` of `{from, to, type: hard|soft, source: code|manifest|observed}`, `cycles` and `drift` (free-form), `createdAt`. `observed` edges are written by `POST /analyze` when completed kill experiments give evidence.

Tests: `test/app.test.js`, `tests/integration/models.test.js`; see [Testing](testing.md).
