---
title: Storefront
parent: User interfaces
nav_order: 2
---

# Storefront

A small shop page at `/shop/` showing what a user sees while a fault is active. It reaches the real shop only through the [forwarder](../api.md#shop-forwarder-shop-api).

![Storefront with recommender killed](../assets/storefront.png)

Files: [index.html](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/shop/index.html), [styles.css](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/shop/styles.css) (light theme, one column below 800 px), and the four modules below.

```mermaid
flowchart LR
  main[main.js] --> api[api.js] --> F["/shop-api"] --> GW[gateway]
  main --> VS[viewState.js]
  main --> C[components.js]
```

## Behaviour

- Products and admin statistics are polled every 3 s. The next request is scheduled only after the previous one ends, and a hidden tab sends nothing.
- Add to cart and Pay run only on a click. The cart id is random per cart and replaced after a successful payment. The cart lines shown are what the server returned.
- When a refresh fails, the last good data stays on screen, dimmed and labelled with its load time.
- A full-page "store is down" or "cannot reach the server" screen is based on the most recently finished request. Polling continues underneath, so it recovers by itself.
- Each section has its own error boundary.
- The request log keeps the last 30 requests.
- Storefront requests are real traffic and count in the services' health windows during an experiment.

## api.js

[src/api.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/shop/src/api.js): `SHOP_API` (`/shop-api`), `CLIENT_TIMEOUT_MS` (5000, above the forwarder's 3000), and `shopRequest(method, path, body, options)`. It never throws. It resolves to `{method, path, status, ms, at, body, code, message}`. Status 0 means no answer from the BR server (`CLIENT_TIMEOUT` or `SERVER_UNREACHABLE`); non-JSON is `BAD_RESPONSE`. Options `base`, `fetchImpl`, `now`, `timeoutMs` are for tests.

## viewState.js

[src/viewState.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/shop/src/viewState.js) is pure.

`viewState(section, outcome, {pending, slowMs})` takes a section (`browse`, `admin`, `add`, `checkout`) and returns `{kind, label, slow, notes, message, ...}`. It throws `TypeError` for an unknown section or a non-finite `slowMs`. The first matching rule wins:

| Kind | Condition |
|---|---|
| `loading` / `idle` | No outcome yet |
| `timeout` | Timeout code, status 504, or a downstream "no response within N ms" message |
| `rejected` | 4xx |
| `failed` | Any other non-2xx, or a 2xx body with the wrong shape |
| `degraded` | Browse answered without `recommendations` or `views` |
| `slow` | Took at least `slowMs` (`DEGRADED_P95_MS` from `shared/thresholds.js`) |
| `ok` | Otherwise |

Other exports: `isUsable(view)` (ok, slow or degraded), `outage(latest)` (`gateway`, `server` or null), `LOG_LIMIT` (30), `appendLog(log, entry)` (newest first), `formatPrice(cents)`.

## components.js

[src/components.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/shop/src/components.js): views only, no fetching. `createBoundary()` returns an error-boundary class. Also `StatusChip`, `Problem`, `Catalogue` (products, recommendations, skeleton), `Cart`, `Admin`, `StoreDown`, `RequestLog`. Product art is inline SVG, so there are no image files.

## main.js

[src/main.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/shop/src/main.js) holds all state and the `usePoll` hook. It imports the threshold from `/shop/thresholds.js`, which the server serves from `shared/`.

Tests: `tests/unit/shopViewState.test.js` and `tests/api/shopForwarder.test.js`; see [Testing](../testing.md).
