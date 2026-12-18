---
title: Home
nav_order: 1
---

# ChaosGraph

ChaosGraph answers one question about a microservice system: **"If this service fails in this way, what else breaks, and was our prediction right?"**

The repository holds two things:

- A **dummy shop** of 8 real Express processes that call each other over HTTP.
- A **blast radius (BR) tool** that reads the shop's source and manifests, predicts the effect of a fault, injects it, samples every service's health once a second, and compares the observed damage with the prediction.

## The three views

The same dependency graph is looked at three ways. Edge convention everywhere: **A -> B means "A depends on B".**

| View | Where it comes from |
|---|---|
| Code | Static (AST) analysis of each service's `index.js`, looking for `callService('<name>', ...)` |
| Intent | Each service's `manifest.json`: which dependencies exist, whether each is hard or soft, and redundancy groups |
| Behavior | What the health poller records while a fault is active |

```mermaid
flowchart LR
  code["Code: callService calls"] --> drift["Drift: code vs manifest"]
  intent["Intent: manifests"] --> drift
  intent --> predict["Predicted blast radius"]
  code --> predict
  behavior["Behavior: health samples"] --> observed["Observed blast radius"]
  predict --> compare["Resilience summary"]
  observed --> compare
```

What the running application does with the third view is narrower than the model allows: it compares predicted and observed **services**. It does not yet turn observations into observed edge types, so drift reported by the API covers code against manifests only. See [Known limits](architecture.md#known-limits).

## Map of this documentation

| Page | What is in it |
|---|---|
| Home | This overview |
| [Getting started](getting-started.md) | Prerequisites, install, run, test, every script and environment variable |
| [Architecture](architecture.md) | System diagrams, request and experiment flows, state rules, repository layout, limits and design decisions |

Any further reference pages are listed in the sidebar.

## Demo and source

- [Video demonstration](https://github.com/RishiTez/chaosgraph/releases/download/demo-video/chaosgraph-demo.mp4) (MP4, 25 minutes, 90 MB)
- [Screenshots](https://github.com/RishiTez/chaosgraph/tree/main/docs/screenshots)
- [README](https://github.com/RishiTez/chaosgraph/blob/main/README.md)

## Build history

The [.code0/tasks](https://github.com/RishiTez/chaosgraph/tree/main/.code0/tasks) folder holds 12 short notes written by the Code0 tool when a plan was approved. They cover the early build of the shop and shared modules, roughly in this order: npm workspaces; shared health thresholds; the sliding-window health recorder and a follow-up that fixed bugs found in it; `serviceClient`; the deep `/health` endpoint; fault-injection middleware; the `db` service; `cache`, `payment` and `admin`; `recommender` and `cart`; `browse` with its soft fallbacks; and the gateway. There are no notes there for the BR tool. The gateway note still shows two unchecked items, although the gateway and its tests are in the repository.
