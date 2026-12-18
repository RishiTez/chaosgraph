# ChaosGraph MCP server

A stdio MCP server that lets an AI agent analyze the system (it is not an HTTP endpoint). It is read-only:
it cannot inject faults, start or abort experiments, or write to MongoDB. Arguments and return fields of
each tool are listed in the [root README](../../../../README.md#mcp-server).

## Setup

Run `npm install` at the repository root. Claude Code picks up `.mcp.json` when started from the root and
asks you to approve the `chaosgraph` server. Other clients: run `node br-tool/server/src/mcp/index.js`
(or `npm run mcp --workspace @chaosgraph/br-server`; use the `node` form in client configs, because npm
prints a banner on stdout).

| Variable | Default | Purpose |
|---|---|---|
| `SERVICES_PATH` | the repository's `services/` | directory to analyze |
| `BR_URL` | `http://127.0.0.1:4100` | BR tool origin, used by the two experiment tools |

## Tools

| Tool | Answers | Needs BR tool |
|---|---|---|
| `get_dependency_graph` | services, edges, redundancy groups, evaluation order | no |
| `check_graph` | cycles, drift, whether experiments are blocked | no |
| `inspect_service` | dependencies, dependents, groups, blast radius of one service | no |
| `predict_failure` | predicted state under one or more simultaneous faults | no |
| `rank_critical_services` | which service hurts most when killed | no |
| `list_experiments` | past runs | yes |
| `get_experiment` | predicted vs observed, time to impact and recover | yes |

The first five tools re-read the source and manifests from disk on every call. The two experiment tools
read the BR tool's API, so the BR tool and its MongoDB must be running; the shop need not be.

## Example questions

- What breaks if payment goes down?
- What happens if admin, browse and cart all die at once?
- Which service is the most critical, and why?
- Is there any drift or cycle that I should fix before running an experiment?
- Did the last experiment match its prediction, and how long did recovery take?

## Limits

- Predictions are static (manifest types plus code edges), not measurements. An edge in code but not in a
  manifest is assumed hard.
- Drift here compares code and manifests only. Drift against observed behavior is computed by the BR tool's
  `POST /api/analyze`.
- Services on or downstream of a cycle are reported as `undefined`.
- The analyzer only sees `callService('<literal>', ...)` calls.
