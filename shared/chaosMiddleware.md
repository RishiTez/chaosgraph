---
title: chaosMiddleware
parent: Shared modules
nav_order: 2
---

# chaosMiddleware.js

Source: [`shared/chaosMiddleware.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/chaosMiddleware.js)

Each service holds at most one active fault `{type, intensity, expiresAt}`. `POST /chaos` sets or clears it; other inbound requests are passed to the fault's handler until it expires. Expiry is checked on each request, so there is no timer to leak and a fault cannot outlive its TTL.

## POST /chaos

Request body: `{ "type": string, "intensity"?: number, "ttlSec"?: number }`. `ttlSec` defaults to 60.

| Request | Response |
|---|---|
| Valid fault | 200 `{"active": {type, intensity, expiresAt}}`; replaces any active fault |
| No body or `{}` | 200 `{"active": null}`; clears |
| Not a JSON object | 400 `INVALID_BODY` |
| Malformed JSON | 400 `INVALID_BODY` |
| Unknown or missing `type` | 400 `UNSUPPORTED_FAULT_TYPE` |
| `intensity` invalid for the type | 400 `INVALID_INTENSITY` |
| `ttlSec` not a finite number above 0 | 400 `INVALID_TTL` |

Errors have the shape `{"error": {"code", "message"}}`. A rejected request leaves the previous fault in place.

The body is parsed only when sent with a JSON content type. A body sent without it is treated as empty and **clears** the fault.

The route has no authentication, so the services listen on `127.0.0.1` by default. Set `SHOP_HOST` to widen that only on a trusted network. Neither the [gateway](../services/gateway.md) nor the `/shop-api` forwarder passes requests on to `/chaos`.

## Fault types

| `type` | Default intensity | Valid range | Behaviour |
|---|---|---|---|
| `kill` | 1 | any (ignored) | Destroys the socket on every route, including `/health`. |
| `fault` | 0.5 | 0 to 1 | With probability `intensity`, answers 500 `CHAOS_FAULT`. |
| `packetLoss` | 0.5 | 0 to 1 | With probability `intensity`, loses the request: a second random draw below 0.5 destroys the socket, otherwise no response is ever written. |
| `overload` | 1 | 0 to 10 | Burns `intensity * 300` ms of CPU per request; above 8 in flight, answers 503 `CHAOS_OVERLOAD`. |

`/chaos` is never faulted. `/health` is faulted only by `kill`.

Packet loss is simulated at the HTTP layer inside the process. No OS-level packet tooling is used, and real packet loss would also affect `/health`. A hung request holds no timer and ends when the caller aborts. The handler marks each lost response with `INJECTED_LOSS`, so [health](health.md) counts it as an error.

### Overload details

- The busy loop blocks the event loop, so requests are served one at a time. The cap of 8 lets queueing push p95 past 500 ms without an unbounded queue.
- The burn is deferred with `setImmediate` so that concurrent requests are all counted as in flight first.
- The counter is kept per app and released once, on `finish` or `close`.
- If the caller has already gone, the burn is skipped.
- The burn uses `performance.now()`, not the injected `now()`, which tests freeze.

## Exports

| Export | Value or signature |
|---|---|
| `DEFAULT_TTL_SEC` | `60` |
| `OVERLOAD_MS_PER_INTENSITY` | `300` |
| `OVERLOAD_MAX_IN_FLIGHT` | `8` |
| `OVERLOAD_MAX_INTENSITY` | `10` |
| `faultHandlers` | Registry of fault types |
| `mountChaos(app, options)` | Installs the route and gates |

### `faultHandlers`

Each entry has `defaultIntensity`, `validateIntensity(v)`, optional `faultsHealth`, and `apply({req, res, next, fault, random})`, which must either end the response, drop it, or call `next()`. A new fault type needs only a new entry.

### `mountChaos(app, { now, random, handlers })`

- `now`: epoch milliseconds, default `Date.now`.
- `random`: number in [0, 1), default `Math.random`.
- `handlers`: default `faultHandlers`.
- Returns `{ getActive() }`, which gives a copy of the unexpired fault or `null`.
- Throws `TypeError` for a bad app or option, or if a handler has `faultsHealth` and the app has no Express 5 router stack.

Mount after [mountHealth](health.md) and before the routes, so injected 500s are counted in the health window.

For `kill`, `mountChaos` installs a second gate and moves it to the front of `app.router.stack`; otherwise the already registered `/health` route would answer first. This relies on an Express 5 internal.

```mermaid
flowchart LR
  q[request] --> k{kill active?}
  k -- "yes, path not /chaos" --> d[destroy socket]
  k -- no --> t[health timing]
  t --> g{other fault and path not exempt?}
  g -- yes --> h[handler]
  g -- no --> r[routes]
  h --> r
```

## Tests

[`shared/test/chaosMiddleware.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/chaosMiddleware.test.js) runs stub apps with a fake clock and fixed `random`. It covers:

- `fault`: probability boundaries, defaults, TTL expiry, clearing, replacement.
- Validation: every error code, malformed JSON, and a rejected request keeping the old fault.
- Construction errors, the registry's four types, and adding a custom type.
- `kill`: resets including `/health`, ignored intensity, clearing, expiry.
- `packetLoss`: hang (caller timeout), reset (caller network error), about half lost at 0.5, intensity 0, expiry.
- `overload`: p95 above 500 ms with 503s under load from a child process, exempt paths, counter release, expiry, invalid intensity.
