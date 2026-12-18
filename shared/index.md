---
title: Shared modules
nav_order: 4
has_children: true
---

# Shared modules

`shared/` is the npm workspace `@chaosgraph/shared`. It holds everything the eight [shop services](../services/index.md) have in common, so each service file contains only its own routes.

| Module | Role |
|---|---|
| [serviceClient](serviceClient.md) | The only way one service calls another. Applies timeouts and records every outcome. |
| [chaosMiddleware](chaosMiddleware.md) | Holds the one active fault and applies it to inbound requests. |
| [health](health.md) | Sliding-window metrics and the `GET /health` route. |
| [thresholds](thresholds.md) | The numbers that separate HEALTHY, DEGRADED and DOWN. |

## How they fit together

Every service mounts in this order: health, then chaos, then `express.json()`, then its routes.

```mermaid
flowchart LR
  req[Inbound request] --> t[health timing middleware]
  t --> c[chaos gate]
  c --> r[service routes]
  r --> sc[serviceClient.callService]
  sc --> dep[dependency service]
  sc --> ds[per-dependency recorder]
  t --> ir[inbound recorder]
  ir --> h["GET /health"]
  ds --> h
  th[thresholds.js] --> h
  th --> sc
```

The kill fault is the exception to this order: its gate is moved to the front of the Express router so that `/health` fails too. See [chaosMiddleware](chaosMiddleware.md).

## Package

[`shared/package.json`](https://github.com/RishiTez/chaosgraph/blob/main/shared/package.json): ES modules, Node 20 or newer, exports every file as `@chaosgraph/shared/<file>.js`. `npm test` in this workspace runs `node --test`; the root `npm test` runs only this workspace.

[`shared/test/placeholder.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/placeholder.test.js) asserts only that the package is named `@chaosgraph/shared`.
