---
title: browse
parent: Shop services
nav_order: 3
---

# browse

Source: [`services/browse/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/browse/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/browse/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/browse/package.json)

Port 4002. **Hard** dependency on db; **soft** dependencies on recommender and cache.

## Routes

### GET /products

1. `db GET /products`. If it fails or does not return an array, the request fails and nothing else is called, so a db outage does not also fill the soft dependencies' statistics with failures.
2. In parallel: `recommender GET /recommend`, and `cache GET /views/<id>` once per product.

Response 200:

```json
{
  "products": [{ "id": "p1", "name": "Keyboard", "priceCents": 4999 }],
  "recommendations": ["p2", "p1"],
  "views": { "p1": 3 }
}
```

| Failure | Result |
|---|---|
| db 4xx | same status, `DB_REJECTED` |
| db timeout | 504 `DB_TIMEOUT` |
| db other failure, or a non-array body | 502 `DB_UNAVAILABLE` |
| recommender fails or returns no `productIds` array | 200 without `recommendations` |
| any cache call fails | 200 without `views` (all or nothing) |

Recommended ids that db does not know are filtered out. Only `ServiceCallError` is swallowed; any other error still produces a 500.

A soft failure does not count towards browse's error rate. It appears in `/health` `deps`, which makes browse DEGRADED.

## Timeouts

db 1000 ms, then the longer of recommender (1400 ms) and cache (1200 ms): at most about 2.4 s, under the 2800 ms the gateway waits.

## Tests

[`test/browse.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/browse/test/browse.test.js), with real db, cache and recommender: all up; recommender stopped; cache stopped (both soft parts missing, because recommender depends on cache); db stopped (soft dependencies never called); recommender hanging; unknown ids filtered; malformed recommender body; manifest against code; 404. The end-to-end hang cases are in the [gateway timeout tests](gateway.md#tests).

Exports: `loadManifest()`, `createApp({manifest, client, now, random})` and `sendDbError(res, err)`, which maps a `ServiceCallError` from db to a 4xx, 504 or 502 response and rethrows anything else. `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
