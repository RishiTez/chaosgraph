---
title: recommender
parent: Shop services
nav_order: 6
---

# recommender

Source: [`services/recommender/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/recommender/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/recommender/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/recommender/package.json)

Port 4005. **Hard** dependency on cache, and so indirectly on db. There is deliberately no fallback: the view counts are the whole answer.

## Routes

### GET /recommend

Reads `cache GET /views/<id>` for the fixed candidates `p1`, `p2`, `p3`, one after another, and sorts by views descending, then by id.

The list is static because the manifest declares only cache; asking db for products would be an undeclared edge. The ids match db's seed products.

Response 200: `{ "productIds": ["p2", "p3", "p1"] }`

| Failure | Response |
|---|---|
| cache 4xx | same status, `CACHE_REJECTED` |
| cache timeout | 504 `CACHE_TIMEOUT` |
| other cache failure | 502 `CACHE_UNAVAILABLE` |

The first failed call ends the request.

## Timeouts

Each cache call 1200 ms. browse waits 1400 ms, so several slow (not hung) cache calls in a row can make browse time out first; browse then omits recommendations.

## Tests

[`test/recommender.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/recommender/test/recommender.test.js), with real db and cache: ranking; tie-break; cache stopped; db stopped behind cache; `/health` DOWN; manifest against code; 404.

Exports: `loadManifest()` and `createApp({manifest, client, now, random})`. `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
