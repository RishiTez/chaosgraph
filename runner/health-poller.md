---
title: Health poller
parent: Experiment runner
nav_order: 1
---

# Health poller

Source: [`healthPoller.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/runner/healthPoller.js)

## loadTargets(servicesDir)

Reads `<servicesDir>/<name>/manifest.json` for every subfolder and returns `[{name, port, softDeps}]` sorted by name. It throws for an empty path, a missing or unparsable manifest, a name that differs from the folder, or a non-integer port.

## createHealthPoller(options)

| Option | Default | Rule |
|---|---|---|
| `experimentId` | required | not null |
| `getPhase` | required | function returning a phase name |
| `targets` | required | non-empty array |
| `intervalMs` | 1000 | positive integer |
| `timeoutMs` | 800 (`POLL_TIMEOUT_MS` from [`config/polling.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/config/polling.js)) | positive integer below `intervalMs`, so ticks do not overlap |
| `fetchFn`, `now` | `fetch`, `Date.now` | |
| `insertMany` | `Sample.insertMany` | |

Invalid options throw `TypeError`. It returns `{start(), stop()}`.

Each tick reads the phase once, probes `GET /health` on all targets in parallel, classifies each answer with [`classifyHealth`](../core/health.md) and inserts one batch of `{experimentId, phase, service, t, state, errorRate, p95Ms}`. All samples in a batch share `t`, the tick start. The `state` field returned by the service is ignored.

A refused connection, timeout, non-2xx status or invalid JSON is "unreachable", stored as DOWN with `errorRate: 1` and `p95Ms: 0`.

- `start()` ticks immediately and then every interval, without waiting for earlier ticks. Calling it twice throws.
- `stop()` stops the timer, waits for in-flight ticks, then throws the first tick error. Errors include an unknown phase, a failed insert, or a reachable service returning non-numeric metrics (which loses that whole batch).

## Tests

[`integration/healthPoller.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/integration/healthPoller.test.js) starts the real shop and needs `MONGO_URI`: about 80 samples in 10 s, a killed service showing DOWN within 2 samples, and a hung service not delaying the others.
