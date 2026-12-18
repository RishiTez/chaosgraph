---
title: cart
parent: Shop services
nav_order: 4
---

# cart

Source: [`services/cart/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/cart/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/cart/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/cart/package.json)

Port 4003. **Hard** dependencies on payment and db. No fallbacks. Checkout reaches db by two paths (through payment and directly), which is why a db failure spreads widely.

Ids (`cartId`, `productId`) must match `^[A-Za-z0-9_-]+$`, which also stops an id from altering the upstream path.

## Routes

### POST /cart/add

Body `{ "cartId": "c1", "productId": "p1", "qty": 2 }`, with `qty` a positive integer. Invalid input gives 400 `INVALID_BODY`.

1. `db GET /carts/<cartId>`. A 404 means a new, empty cart.
2. Add `qty` to the existing line or append one.
3. `db PUT /carts/<cartId>`.

Response 200: `{ "id": "c1", "items": [{ "productId": "p1", "qty": 2 }] }`

The product is not checked against db. An unknown `productId` is accepted, and that cart then fails checkout with a 404.

### POST /cart/checkout

Body `{ "cartId": "c1" }`; invalid gives 400 `INVALID_BODY`.

1. `payment POST /pay`, which prices the cart and records the order.
2. `db PUT /carts/<cartId>` with no items.

Response 200: `{ "orderId": "o1", "cartId": "c1", "total": 9998, "createdAt": "<ISO time>" }`

## Errors

The code names the failed upstream (`DB_` or `PAYMENT_`):

| Failure | Response |
|---|---|
| upstream 4xx | same status, `..._REJECTED` (for example 404 for an unknown cart, 400 for an empty one, from payment) |
| upstream timeout | 504 `..._TIMEOUT` |
| other upstream failure | 502 `..._UNAVAILABLE` |

## Known limits

- Add is a read-modify-write without locking, so concurrent adds to one cart can lose an update.
- Checkout is not atomic. If clearing the cart fails after payment, the caller gets a 5xx although the order exists and the cart keeps its items; retrying would create a second order.

## Timeouts

db 1000 ms, payment 1400 ms. The gateway waits 2800 ms.

## Tests

[`test/cart.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/cart/test/cart.test.js), with real db and payment: add creates, merges and appends; db stopped; input validation; successful checkout; payment or db stopped; clear failing after payment (the known limit); 4xx pass-through; `/health` DOWN with db stopped; manifest against code.

Exports: `loadManifest()` and `createApp({manifest, client, now, random})`. `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
