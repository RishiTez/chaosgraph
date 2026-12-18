---
title: cache
parent: Shop services
nav_order: 7
---

# cache

Source: [`services/cache/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/cache/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/cache/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/cache/package.json)

Port 4006. Gets and sets product view counts. **Hard** dependency on db: both routes first check the product exists there, so a db failure fails the request.

The counts are held in this process's memory (db has no key-value route) and are lost on restart.

## Routes

`productId` must match `^[A-Za-z0-9_-]+$`, otherwise 400 `INVALID_PRODUCT_ID`.

### GET /views/:productId

Calls `db GET /products/<id>`. Response 200: `{ "productId": "p1", "views": 0 }` (0 if never set).

### PUT /views/:productId

Body `{ "views": 5 }`, a non-negative integer, otherwise 400 `INVALID_BODY` (checked before the id and db). Response 200: `{ "productId": "p1", "views": 5 }`. It sets the value; it does not increment.

| db failure | Response |
|---|---|
| 4xx (such as unknown product) | same status, `DB_REJECTED` |
| timeout (1000 ms) | 504 `DB_TIMEOUT` |
| other | 502 `DB_UNAVAILABLE` |

No other shop service calls the PUT route, so counts stay 0 unless something external sets them.

## Timeouts

db 1000 ms. recommender and browse wait 1200 ms.

## Tests

[`test/cache.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/cache/test/cache.test.js), with a real db: set then get; default 0; db stopped on both routes; `/health` DOWN; manifest against code; validation and 404s.

Exports: `loadManifest()` and `createApp({manifest, client, now, random})`. `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
