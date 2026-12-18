---
title: payment
parent: Shop services
nav_order: 5
---

# payment

Source: [`services/payment/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/payment/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/payment/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/payment/package.json)

Port 4004. **Hard** dependency on db. No fallback. The caller sends only a cart id; payment reads the cart and prices from db and computes the total itself, so a caller cannot dictate the amount.

## Routes

### POST /pay

Body `{ "cartId": "c1" }` (`^[A-Za-z0-9_-]+$`). Any other field, including `total`, is ignored.

1. `db GET /carts/<cartId>`.
2. `db GET /products/<id>`, once per distinct product, in sequence.
3. `db POST /orders` with `{cartId, items, total}`.

Response 200: `{ "orderId": "o1", "cartId": "c1", "total": 11997, "createdAt": "<ISO time>" }`

| Failure | Response |
|---|---|
| bad `cartId` | 400 `INVALID_BODY` |
| cart has no items | 400 `EMPTY_CART` |
| db 4xx (such as unknown cart or product) | same status, `DB_REJECTED` |
| db timeout | 504 `DB_TIMEOUT` |
| other db failure | 502 `DB_UNAVAILABLE` |

There is no idempotency key, so each successful call records a new order.

## Timeouts

Each db call 1000 ms. The calls are sequential, so the total can exceed the 1400 ms cart waits if more than one is slow; cart then reports a timeout while payment may still record the order.

## Tests

[`test/payment.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/payment/test/payment.test.js), with a real db: pricing and one order recorded; caller-supplied total ignored; db stopped (502/504, then `/health` DOWN); manifest against code; validation, unknown and empty cart, 404.

Exports: `loadManifest()` and `createApp({manifest, client, now, random})`. `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
