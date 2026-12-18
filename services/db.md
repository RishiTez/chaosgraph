---
title: db
parent: Shop services
nav_order: 8
---

# db

Source: [`services/db/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/db/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/db/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/db/package.json)

Port 4007. The leaf of the dependency graph: no dependencies and no outbound calls (`deps` is always `{}`). All state is in memory; a restart loses carts and orders, and products are re-seeded.

Seed products:

| id | name | priceCents |
|---|---|---|
| p1 | Keyboard | 4999 |
| p2 | Mouse | 1999 |
| p3 | Monitor | 15999 |

## Routes

| Route | Success | Errors |
|---|---|---|
| `GET /products` | 200 array of products | |
| `GET /products/:id` | 200 product | 404 `NOT_FOUND` |
| `GET /carts/:id` | 200 `{id, items}` | 404 `NOT_FOUND` |
| `PUT /carts/:id` | 200 the stored cart (create or replace) | 400 `INVALID_BODY` |
| `POST /orders` | 201 `{id, cartId, items, total, createdAt}` | 400 `INVALID_BODY` |
| `GET /stats` | 200 `{products, carts, orders}` counts | |

- `PUT /carts/:id` body: `{items: [{productId, qty}]}`, `productId` a non-empty string, `qty` a positive integer. Extra item fields are dropped. An empty list is allowed.
- `POST /orders` body: `{cartId, items, total}`, `cartId` non-empty, `total` a finite number of 0 or more. `createdAt` uses the injected `now`, else the current time.

db does not check that product ids or cart ids exist, or that `total` matches the items. It trusts its callers and has no authentication.

## Timeouts

No outbound calls. Callers wait 1000 ms.

## Tests

[`test/db.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/db/test/db.test.js): cart round trip; `/health` HEALTHY; a new app does not see old data; seeded products and 404; invalid cart and order bodies; order creation and stats; manifest; a fault fails routes but not `/health`.

Exports: `loadManifest()`, `createStore()` and `createApp({manifest, now, random})`. `createStore()` returns fresh, independent state: `{products, carts, orders, nextOrderId}`, three Maps and an id generator (`o1`, `o2`, ...). `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
