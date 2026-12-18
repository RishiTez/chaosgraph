---
title: serviceClient
parent: Shared modules
nav_order: 1
---

# serviceClient.js

Source: [`shared/serviceClient.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/serviceClient.js)

The only way one shop service calls another. Call sites pass the service name as a string literal, because the analyzer reads those literals as code edges. Every attempted call is recorded in that dependency's [recorder](health.md), which becomes the `deps` map of `/health`.

## Timeouts

The timeout depends on the callee, so that a caller waits longer than whatever its callee may be waiting on. Otherwise a hung service further down would surface as this hop's timeout instead of the callee's fallback or error.

| Callee | Timeout |
|---|---|
| `db` and any unlisted name | 1000 ms (`CALL_TIMEOUT_MS`) |
| `cache` | 1200 ms |
| `recommender`, `payment`, `admin` | 1400 ms |
| `browse`, `cart` | 2800 ms |

Exports: `CALL_TIMEOUT_MS` and the frozen object `CALLEE_TIMEOUT_MS`. They cannot be overridden per call. `createServiceClient({ timeoutMs })` replaces all of them for one client (used in tests).

The nesting is designed around one slow call per hop. Services that make several calls in sequence ([payment](../services/payment.md), [recommender](../services/recommender.md)) can exceed their caller's timeout if more than one of those calls is slow.

## Exports

### `callService(name, callPath, opts)` and `dependencyStats()`

The default instance, created with `createServiceClient()`. Ports come from `services/<name>/manifest.json`; requests go to `127.0.0.1` (not `localhost`, which can resolve to `::1` and obscure a refused connection).

`callService`:

- `name`: non-empty string. `callPath`: string starting with `/`.
- `opts`: optional `{ method = 'GET', headers = {}, body }`. A string body is sent as is; any other body is JSON-encoded and gets `content-type: application/json` unless one is already set.
- Returns the parsed JSON body of a 2xx response.
- Bad arguments throw `TypeError` and record nothing.
- Failures throw `ServiceCallError`.
- The timer covers reading the body, so a slow body is also a timeout. The body of a non-2xx response is discarded.

`dependencyStats()` returns `{name: {ok, errorRate, count, p95Ms}}` for dependencies called at least once. `ok` is `errorRate < 0.5`. A dependency stays listed after its window empties, with zeros and `ok: true`.

### `ServiceCallError`

Extends `Error` with `name: 'ServiceCallError'`, `kind`, `service`, `path`, and optionally `status`, `durationMs` and `cause`. The constructor throws `TypeError` for an unknown kind.

| `kind` | When | Recorded as failure |
|---|---|---|
| `timeout` | No complete response in time | yes |
| `connection-refused` | `ECONNREFUSED` | yes |
| `http` | Non-2xx status (`status` set), including 4xx | yes |
| `network` | Any other fetch failure, such as a reset socket | yes |
| `invalid-json` | 2xx body that is not JSON | yes |
| `unknown-service` | Name cannot be resolved to a port | no |

A 4xx counts as a failure for the caller's view of the dependency, although the callee's own inbound metrics count it as a success.

```mermaid
flowchart TD
  a[callService] --> b{arguments valid?}
  b -- no --> te[TypeError]
  b -- yes --> c{port resolved?}
  c -- no --> us[unknown-service]
  c -- yes --> f[fetch with abort timer]
  f -- aborted --> to[timeout]
  f -- ECONNREFUSED --> cr[connection-refused]
  f -- other error --> ne[network]
  f -- non-2xx --> ht[http]
  f -- 2xx --> j{JSON?}
  j -- no --> ij[invalid-json]
  j -- yes --> ok[return body, record success]
```

### `createManifestPortResolver({ servicesDir })`

Returns `resolvePort(name)`. It reads the manifest synchronously on first use and caches successful lookups. Names must match `^[a-z][a-z0-9-]*$`, which also stops a name from escaping the services directory. A bad name, unreadable manifest or port outside 1 to 65535 throws `ServiceCallError` with kind `unknown-service`. Throws `TypeError` without `servicesDir`.

### `createServiceClient({ resolvePort, now, timeoutMs, fetchImpl })`

Returns `{ callService, dependencyStats }` with its own recorders.

| Option | Default |
|---|---|
| `resolvePort` | Manifest resolver on `../services/`, created on first call |
| `now` | `performance.now()`, monotonic because the recorder rejects a backwards clock |
| `timeoutMs` | unset (use the callee table) |
| `fetchImpl` | `globalThis.fetch` |

Bad option types throw `TypeError`. An error thrown by a custom resolver is wrapped as `unknown-service`.

No environment variables are read.

## Tests

[`shared/test/serviceClient.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/shared/test/serviceClient.test.js) uses two stub HTTP servers. It covers connection-refused, the 1 s timeout, success, per-dependency counting, HTTP 500 and 404, invalid JSON, unknown service (not recorded), the `ok` flip at 50%, window expiry, argument validation, the manifest resolver (caching, missing, broken, no port, path traversal) and forwarding of method, headers and body.

The per-callee values are not asserted there; the nesting is exercised by the [gateway timeout tests](../services/gateway.md#tests).
