---
title: Experiment runner
nav_order: 8
has_children: true
---

# Experiment runner

Source: [`experimentRunner.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/runner/experimentRunner.js)

The file has two layers: a phase machine with every side effect injected, and the wiring that connects it to the analyzer, core, the [health poller](health-poller.md), the [load generator](load-generator.md), the services' `/chaos` endpoint and MongoDB.

## State machine

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> BASELINE: run()
  BASELINE --> INJECT: baseline elapsed
  INJECT --> HOLD: fault posted
  HOLD --> REVERT: hold elapsed
  REVERT --> RECOVERY: fault cleared
  RECOVERY --> DONE: all healthy or time limit
  BASELINE --> ABORTED: abort or error
  INJECT --> ABORTED: abort or error
  HOLD --> ABORTED: abort or error
  REVERT --> ABORTED: revert failed
  RECOVERY --> ABORTED: abort or error
  DONE --> [*]
  ABORTED --> [*]
```

Default durations are 10 s baseline, 30 s hold and at most 30 s recovery, set by `BASELINE_MS`, `HOLD_MS` and `RECOVERY_MAX_MS` in [`config/env.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/config/env.js), and overridable per run within [`config/durationLimits.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/config/durationLimits.js).

## Abort and revert

- Once injection has been attempted, `revert` is called whatever happens next, including when the `/chaos` call itself failed.
- On an abort or error before REVERT, the fault is reverted **without entering the REVERT phase**: the phase goes straight to ABORTED. RECOVERY is skipped and recording stops.
- An abort before INJECT neither injects nor reverts.
- `abort()` interrupts the sleep in progress. It does nothing after DONE or ABORTED.
- An abort that arrives during REVERT takes effect at the first RECOVERY sleep. If everything is already healthy there is no sleep, and the run ends DONE.
- If revert fails, RECOVERY is skipped, recording stops and `run()` rejects.
- The REVERT phase is announced just before the revert call, so an `onPhase` observer that throws there would skip it. The application's own observer only queues a database write.

If the fault cannot be cleared, or the BR process dies, the fault's TTL (hold rounded up to seconds, plus 10) still expires it in the service.

## createExperimentRunner(options)

`createExperimentRunner({durations, recoveryPollMs = 1000, onPhase, inject, revert, startRecording, stopRecording, allHealthy})`

- `durations` is `{baseline, hold, recoveryMax}` in non-negative integer milliseconds. The five functions are required and may be async. Invalid configuration throws `TypeError` (a missing `durations` too).
- Returns `{run(), abort(), getPhase()}`.
- `run()` may be called once. It resolves to `'DONE'` or `'ABORTED'` (abort), and rejects with the underlying error for a failure.
- RECOVERY calls `allHealthy()` every `recoveryPollMs` until it is true or `recoveryMax` passes. Reaching the limit still ends in DONE.

## startExperiment(options)

`options` is `{target, faultType, intensity?, ttlSec?}` plus dependencies. `durations` is required, as is `servicesDir` unless both `analyze` and `targets` are given.

| Dependency | Default |
|---|---|
| `analyze()` returning `{graph, cycles}` | scan of `servicesDir`, including manifest groups |
| `targets` | `loadTargets(servicesDir)` |
| `gatewayUrl` | the `gateway` target on 127.0.0.1 |
| `fetchFn` | `fetch` |
| `store` `{create, update, insertSamples}` | Mongoose models |
| `loadRate` | 5 flows per second |
| `recoveryPollMs`, `pollIntervalMs`, `pollTimeoutMs` | 1000, 1000, 800 |
| `onPhase` | none |

- `faultType` is `kill`, `overload`, `fault-injection` or `packet-loss`. Omitted `intensity` becomes 1 for kill and 0.5 otherwise (for overload that is 150 ms per request, predicted HEALTHY).
- A given `ttlSec` must outlast the hold phase.
- **Resolves** with `{experimentId, abort(), done}` once the pre-check passed and the experiment record exists; the run continues in the background.
- **Rejects** with `ExperimentBlockedError` on a hard cycle, or `TypeError` for invalid input.
- `done` resolves to the experiment with final `phase`, `status` (`completed` or `aborted`), `predicted` and `observed`. It rejects if the run failed (status `failed`) or a database write failed.

```mermaid
sequenceDiagram
  participant R as Runner
  participant A as Analyzer and core
  participant S as Store
  participant T as Target service
  R->>A: analyze, findCycles
  R->>A: faultToState, predictStates
  R->>S: create experiment
  Note over R: BASELINE, start poller and load
  R->>T: POST /chaos {type, intensity, ttlSec}
  Note over R: HOLD
  R->>T: POST /chaos {} (clear)
  Note over R: RECOVERY, stop load and poller
  R->>S: status, endedAt, observed
```

Internal behaviour:

- `/chaos` calls time out after 3 s; a non-2xx answer is an error.
- During overload the load rate becomes `loadRate * max(1, intensity)` in one step, and returns to `loadRate` on revert.
- Database writes are chained so phase updates land in order. A failed write is remembered and thrown at the end.
- RECOVERY counts as healthy only when the latest poll batch is entirely tagged RECOVERY and HEALTHY. Without the tag check, a batch begun during REVERT could end RECOVERY with no RECOVERY samples.

Known issue: the poller and load generator are constructed after the experiment record is created. If construction throws (for example `POLL_INTERVAL_MS` of 800 or less, which is not above the poll timeout), the record stays in status `running`.

## Other exports

| Export | Description |
|---|---|
| `PHASES` | frozen map of the eight phase names |
| `ExperimentBlockedError` | `code: 'HARD_CYCLE'`, `cycles`: the blocking cycles |
| `computeObserved(samples)` | sorted services whose worst state in HOLD was worse than in BASELINE (no baseline sample counts as HEALTHY); throws `TypeError` on an unknown state |
| `runExperiment(options)` | `startExperiment` and then await `done` |

## Tests

- [`unit/experimentRunner.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/experimentRunner.test.js): phase order, revert on error and on abort, no injection when aborted early, early and timed-out recovery, revert failure, bad configuration.
- [`integration/experimentRunner.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/integration/experimentRunner.test.js): two stub HTTP services and an in-memory store (no MongoDB): sample phase tags, predicted and observed, the fault cleared after an error or abort, hard cycle blocking, soft cycle allowed, invalid input, `computeObserved`.
