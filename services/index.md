---
title: Shop services
nav_order: 5
has_children: true
---

# Shop services

The dummy shop is eight real Express processes under `services/`. Each folder has `index.js`, `manifest.json`, `package.json` and, in `test/`, its tests. Each package is named `@chaosgraph/service-<name>`, requires Node 20 or newer and depends only on `@chaosgraph/shared` and `express ^5.3.0`. See the [shared modules](../shared/index.md).

## Ports and dependencies

| Service | Port | Hard | Soft |
|---|---|---|---|
| [gateway](gateway.md) | 4000 | none | admin, browse, cart (redundancy group) |
| [admin](admin.md) | 4001 | db | none |
| [browse](browse.md) | 4002 | db | recommender, cache |
| [cart](cart.md) | 4003 | payment, db | none |
| [payment](payment.md) | 4004 | db | none |
| [recommender](recommender.md) | 4005 | cache | none |
| [cache](cache.md) | 4006 | db | none |
| [db](db.md) | 4007 | none | none |

An arrow `A --> B` means A depends on B. Dashed arrows are soft.

```mermaid
flowchart TD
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

## Common contract

Every service:

- Exports `loadManifest()` (reads the `manifest.json` beside it) and `createApp(options)`, which returns an Express app. Options are `manifest`, `now`, `random` (passed to the chaos middleware) and, for services with dependencies, `client` (`{callService, dependencyStats}`) so tests can point calls at ephemeral ports.
- Listens on the manifest port only when run directly (`npm start` in its folder, or through the shop launcher), on `127.0.0.1` unless `SHOP_HOST` is set.
- Mounts [health](../shared/health.md), then [chaos](../shared/chaosMiddleware.md), then `express.json()`, then routes.
- Calls others only through [callService](../shared/serviceClient.md) with a literal name.

Routes present on all eight:

| Route | Behaviour |
|---|---|
| `GET /health` | `{service, state, errorRate, p95Ms, deps}` over a 10 s window |
| `POST /chaos` | Set or clear a fault |

Common error responses, all shaped `{"error": {"code", "message"}}`:

| Status | Code | When |
|---|---|---|
| 404 | `NOT_FOUND` | No matching route |
| 400 | `INVALID_BODY` | The JSON body parser rejects the body (malformed or too large) |
| 500 | `INTERNAL` | Unexpected error |

Active faults can add 500 `CHAOS_FAULT`, 503 `CHAOS_OVERLOAD`, a reset connection or no response.

Services that call db map a failed call the same way: an upstream 4xx keeps its status (`..._REJECTED`), a timeout is 504 (`..._TIMEOUT`), anything else is 502 (`..._UNAVAILABLE`). The gateway differs: it has no 504 and reports timeouts as 502.

`SHOP_HOST` is the only environment variable a service reads, and no service has authentication. State is in memory and lost on restart.

## Running and testing

`npm run shop` starts all eight ([`scripts/shop.js`](https://github.com/RishiTez/chaosgraph/blob/main/scripts/shop.js)). Each service's tests run with `node --test` against apps on ephemeral ports; the fixed ports are not used. The root `npm test` does not run them; use `npm test --workspaces`, or `npm test` inside a service folder.
