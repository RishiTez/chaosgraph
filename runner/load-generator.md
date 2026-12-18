---
title: Load generator
parent: Experiment runner
nav_order: 2
---

# Load generator

Source: [`loadGenerator.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/runner/loadGenerator.js)

Sends synthetic shop traffic through the gateway so that every dependency edge is exercised during a run.

## createLoadGenerator(options)

| Option | Default | Rule |
|---|---|---|
| `baseUrl` | required | http or https URL; trailing slashes removed |
| `rate` | 5 | flows started per second, finite and 0 or more |
| `timeoutMs` | 5000 | positive integer, per request |
| `productId` | `'p1'` | |
| `fetchFn`, `now` | `fetch`, `Date.now` | |

Invalid options throw `TypeError`. It returns:

- `start()`: begins ticking every 25 ms; throws if already started.
- `stop()`: stops the timer and waits for in-flight flows.
- `setRate(n)` / `getRate()`: a new rate applies from the next tick.
- `stats()`: `{started, requests, failures, inFlight}`. A failure is a status of 500 or above, or a network error or timeout.

## Flows

Flows rotate in this order:

| Flow | Requests |
|---|---|
| browse | `GET /browse/products` |
| cart | `POST /cart/add` |
| pay | `POST /cart/add` on a fresh cart, then `POST /cart/checkout` |
| admin | `GET /admin/stats` |

Pay uses a fresh cart so checkout is never empty, and skips checkout if the add failed. Cart ids are `lg-<n>`.

The generator is open-loop: it starts flows at the set rate whether or not earlier ones finished, so a slow or dead shop does not reduce the offered load. The per-request timeout keeps the number in flight bounded. Request failures are counted, never thrown.

## Tests

[`integration/loadGenerator.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/integration/loadGenerator.test.js): at 20 flows per second against the real shop every service gets traffic and all 12 edges appear in some `deps` map; `setRate` changes the offered rate without waiting for responses; invalid input.
