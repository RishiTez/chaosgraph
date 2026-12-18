---
title: admin
parent: Shop services
nav_order: 2
---

# admin

Source: [`services/admin/index.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/admin/index.js), [`manifest.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/admin/manifest.json), [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/services/admin/package.json)

Port 4001. **Hard** dependency on db. No fallback.

## Routes

### GET /admin/stats

Calls `db GET /stats`.

Response 200:

```json
{ "products": 3, "carts": 0, "orders": 0 }
```

| Failure | Response |
|---|---|
| db 4xx | same status, `DB_REJECTED` |
| db timeout (1000 ms) | 504 `DB_TIMEOUT` |
| any other db failure | 502 `DB_UNAVAILABLE` |

Its caller, gateway, waits 1400 ms.

## Tests

[`test/admin.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/services/admin/test/admin.test.js), with a real db: response equals db's stats; db stopped gives 502/504 within 1.5 s; `/health` becomes DOWN with db failing; the manifest matches the `callService` literals and port; 404.

Exports: `loadManifest()` and `createApp({manifest, client, now, random})`. `/health`, `/chaos` and the common errors are described in the [overview](index.md#common-contract).
