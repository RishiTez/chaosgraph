---
title: Getting started
nav_order: 2
---

# Getting started
{: .no_toc }

1. TOC
{:toc}

## Prerequisites

- **Node.js 20 or newer** (the `engines` field). Two features need more than 20.0: the `--env-file` flag that `npm start` uses when a `.env` file exists (Node 20.6+), and `--env-file-if-exists` used by the BR server's `dev` script (added in Node 22.9).
- **MongoDB**, either `mongod` on your `PATH` or a reachable server such as Atlas. Only the BR tool uses it.
- Free ports **4000 to 4007** (shop) and **4100** (BR tool).

## Install

```sh
git clone https://github.com/RishiTez/chaosgraph.git
cd chaosgraph
npm install
```

There is no build step for the UI: the BR server serves the browser modules and React's UMD builds directly.

## Run

```sh
npm start
```

This starts MongoDB if needed, then the 8 shop services, then the BR server. Open <http://localhost:4100> for the tool and <http://localhost:4100/shop/> for the storefront. Ctrl+C stops everything.

To run only the shop:

```sh
npm run shop
```

To run only the BR server, give it a database. It does not read `.env` on its own with this command:

```sh
MONGO_URI=mongodb://127.0.0.1:27017/chaosgraph npm start --workspace @chaosgraph/br-server
```

In the UI, press **Analyze**, pick a target, fault type, intensity and phase durations, start the run, and read the resilience summary when it finishes.

To let an AI agent analyze the system, see [MCP server](mcp.md). It reads `SERVICES_PATH` and `BR_URL` (default `http://127.0.0.1:4100`), separately from the BR server's variables below.

## Test

Tests use `node --test`.

```sh
npm test                    # shared modules only
npm run test:shop           # starts the real shop on 4000-4007 and checks fault propagation
npm test --workspace @chaosgraph/service-db    # one service (same pattern for the others)

MONGO_URI=mongodb://127.0.0.1:27017/chaosgraph_test \
  npm test --workspace @chaosgraph/br-server -- --test-concurrency=1
```

- Stop the running application first: the smoke test and some BR tests need ports 4000 to 4007.
- `--test-concurrency=1` is needed because more than one BR test file starts the shop.
- `healthPoller.test.js` and `models.test.js` need `MONGO_URI` and fail with a clear message without it. Use a separate test database.
- The root `npm test` does not run the service tests, the BR tests or the smoke test.

## npm scripts

| Package | Script | Command |
|---|---|---|
| root `chaosgraph` | `start` | `node scripts/start.js` |
| root | `shop` | `node scripts/shop.js` |
| root | `test` | `npm test --workspace @chaosgraph/shared` |
| root | `test:shop` | `node --test scripts/test/shop.smoke.test.js` |
| `@chaosgraph/shared` | `test` | `node --test` |
| `@chaosgraph/service-*` (8) | `start` | `node index.js` |
| `@chaosgraph/service-*` | `test` | `node --test` |
| `@chaosgraph/br-server` | `start` | `node src/server.js` |
| `@chaosgraph/br-server` | `dev` | `node --watch --env-file-if-exists=.env src/server.js` |
| `@chaosgraph/br-server` | `test` | `node --test` |
| `@chaosgraph/br-server` | `mcp` | `node src/mcp/index.js` |
| `@chaosgraph/br-client` | `start`, `build`, `test`, `eject` | `react-scripts ...` (unused, see below) |

## Workspaces and dependencies

The root [`package.json`](https://github.com/RishiTez/chaosgraph/blob/main/package.json) declares the workspaces `shared`, `services/*`, `br-tool/server` and `br-tool/client`. All packages are private, and all set `"type": "module"`.

| Package | Dependencies |
|---|---|
| [`shared`](https://github.com/RishiTez/chaosgraph/blob/main/shared/package.json) | none declared (its chaos middleware imports `express`, which is resolved from the hoisted install). Exports every top-level `*.js` file by name |
| [services](https://github.com/RishiTez/chaosgraph/tree/main/services) | `@chaosgraph/shared`, `express` 5 |
| [`br-server`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/package.json) | `@chaosgraph/shared`, `express` 5, `mongoose` 8, `acorn`, `acorn-walk`, `cors`, `helmet`, `@modelcontextprotocol/sdk`, `zod`, `react` and `react-dom` 18; dev: `supertest` |
| [`br-client`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/package.json) | React 19, `react-scripts`, testing libraries |

The client's `package.json` scripts and dependencies are left over from Create React App. The application does not use them: the BR server serves `br-tool/client` as static files with its own React 18. They are still installed by `npm install`.

## Environment variables

The shop services read one variable, `SHOP_HOST`: the address they listen on, `127.0.0.1` by default. `/chaos` has no authentication, so widen it only on a trusted network. The tool and the services call each other on `127.0.0.1`, so the value must still include that address (`0.0.0.0` does). Set it in the shell; `br-tool/server/.env` is passed only to the BR server. Ports come from each `manifest.json`.

All variables below belong to the BR server and are validated in [`config/env.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/config/env.js). An invalid value stops startup with `Invalid environment configuration: ...`.

| Variable | Default | Rules |
|---|---|---|
| `MONGO_URI` | none (`npm start` supplies `mongodb://127.0.0.1:27017/chaosgraph`) | Required by the BR server. Connection attempt gives up after 5 s |
| `PORT` | `4100` | Integer 0 to 65535. Set but empty is read as 0 (a random port) |
| `NODE_ENV` | `development` | `development`, `test` or `production`. In production, 500 errors hide their message |
| `CORS_ORIGINS` | empty | Comma-separated allowed origins. Must be set when `NODE_ENV=production` |
| `SERVICES_PATH` | `../../services` | Folder the analyzer and runner read, resolved from the working directory |
| `POLL_INTERVAL_MS` | `1000` | Integer above 800, the fixed probe timeout |
| `BASELINE_MS` | `10000` | Whole seconds, 5000 to 300000 |
| `HOLD_MS` | `30000` | Whole seconds, 5000 to 600000 |
| `RECOVERY_MAX_MS` | `30000` | Whole seconds, 5000 to 600000 |

The last three are only defaults. Each experiment can override them in the form or the API.

The sample file is [`br-tool/server/.env.example`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/.env.example) (there is none at the repository root). It lists `NODE_ENV`, `PORT`, `MONGO_URI` and `CORS_ORIGINS` (set to `http://localhost:3000`). Copy it to `br-tool/server/.env`, which is git-ignored. Variables already set in your shell take precedence over the file.

## Launcher scripts

### scripts/start.js

[Source](https://github.com/RishiTez/chaosgraph/blob/main/scripts/start.js). Behind `npm start`. It exports nothing.

**MongoDB selection**

```mermaid
flowchart TD
  a{".env file exists or MONGO_URI set?"} -- yes --> ext["Use that database, start nothing"]
  a -- no --> b{"Something listening on 127.0.0.1:27017?"}
  b -- yes --> reuse["Reuse it and leave it running"]
  b -- no --> own["Start mongod, data and log in .mongo-data/"]
```

- A `mongod` it starts binds to `127.0.0.1`, runs detached so that Ctrl+C does not reach it before the BR server disconnects, and must accept connections within 30 s.
- If a `.env` file exists but contains no `MONGO_URI` and the shell has none, the BR server fails to start and the launcher stops everything.
- It then calls `startShop()` and spawns `src/server.js` in `br-tool/server`, adding `--env-file=.env` when that file exists.

**Shutdown.** SIGINT, SIGTERM, SIGHUP, the BR server exiting, a `mongod` it started exiting, or a startup error all trigger one shutdown: BR server, then shop, then `mongod`. A child gets SIGTERM and, after 5 s, SIGKILL. The exit code is 0 for a signal and 1 otherwise. A shop service that crashes after startup is not detected. With Ctrl+C in a terminal, the shop processes receive the signal directly as well.

### scripts/shop.js

[Source](https://github.com/RishiTez/chaosgraph/blob/main/scripts/shop.js). Behind `npm run shop`, and imported by `start.js` and the tests.

`loadServices(servicesDir = <repo>/services)` reads every `manifest.json` and returns `[{ name, port, dir }]` sorted by port. It throws if a manifest is missing or is not valid JSON, its `name` differs from the folder name, `port` is not an integer, or two services share a port.

`startShop({ log = console.log, servicesDir } = {})` returns `Promise<{ ports, stop }>`:

- Spawns `node index.js` in each service folder and passes each output line to `log`, prefixed with the service name.
- Resolves once every service answers `GET /health` with a 2xx. Each probe times out after 500 ms, retries every 100 ms, with 15 s overall.
- If a service exits early or times out, it stops all children and rejects.
- `stop()` sends SIGTERM, then SIGKILL after 3 s, and resolves once every child has closed. It is safe to call more than once.

Run directly, it prints the port list and stops the shop on SIGINT or SIGTERM. A startup failure exits with code 1.

If either launcher is killed with SIGKILL it cannot clean up, and its child processes keep running until stopped by hand.

### scripts/test/shop.smoke.test.js

[Source](https://github.com/RishiTez/chaosgraph/blob/main/scripts/test/shop.smoke.test.js). Starts the real shop and checks:

1. The 8 ports are 4000 to 4007.
2. All services report `HEALTHY` at rest.
3. With a 4 s `fault` of intensity 1 on `db` and traffic through the gateway: `db` is `DOWN`; `admin`, `browse`, `cart` and `payment` are `DOWN`; the gateway's state matches its own error rate. `cache` is skipped and `recommender` is not asserted. Everything must be `HEALTHY` again within 25 s.
