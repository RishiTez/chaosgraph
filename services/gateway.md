---
title: gateway
parent: Shop services
nav_order: 1
---

# gateway

Source: [`services/gateway/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/gateway/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/gateway/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/gateway/package.json)

Port 4000. The entry point. Forwards four shop routes to the front services. All three dependencies are **soft** and form a redundancy group, `requireAtLeastOne: [admin, browse, cart]`.

## Routes

| Gateway route | Forwarded to |
|---|---|
| `GET /browse/products` | browse `GET /products` |
| `GET /admin/stats` | admin `GET /admin/stats` |
| `POST /cart/add` | cart `POST /cart/add` |
| `POST /cart/checkout` | cart `POST /cart/checkout` |

It is not a proxy. Any other method or path is a 404 `NOT_FOUND`, and nothing from the client's path or query is sent upstream, so a front service's `/chaos` and `/health` are unreachable through it.

- The JSON body of a POST is forwarded only when it has at least one key. Request headers are not forwarded.
- A successful upstream response is returned as 200 with its JSON body, whatever 2xx status the upstream used.

See [browse](browse.md), [admin](admin.md) and [cart](cart.md) for bodies.

## Errors and fallbacks

| Upstream result | Response |
|---|---|
| 4xx | Same status, `UPSTREAM_REJECTED`; the upstream body is replaced by a message such as `cart/cart/add: HTTP 400` |
| 5xx, timeout, refused, reset, bad JSON | 502 `UPSTREAM_UNAVAILABLE` |

Each route fails on its own: one broken target leaves the others working. There is no substitute response. The redundancy group is expressed through health: if all three targets fail, every request is a 5xx, the gateway's error rate reaches 100% and it reports DOWN. With one target down it reports whatever the soft-dependency rule gives (DEGRADED once that dependency's error rate is 50% or more).

## Timeouts

browse and cart 2800 ms, admin 1400 ms.

## Tests

[`test/gateway.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/gateway/test/gateway.test.js), with stub front services: routing and body forwarding; only the four routes reach an upstream, including against dot-segment paths; one target stopped (502 for it only, gateway not DOWN); all stopped (DOWN); 4xx pass-through; 404; the manifest; `/health` unaffected by a fault.

[`test/timeouts.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/gateway/test/timeouts.test.js), with all eight real apps and default timeouts, using hanging packet loss: browse falls back through the gateway when recommender, cache or both hang; checkout reports cart's own 502 rather than a gateway timeout when payment or db hangs.

Exports: `loadManifest()` and `createApp({manifest, client, now, random})`. `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
