---
title: User interfaces
nav_order: 12
has_children: true
---

# User interfaces

Two browser UIs are served by the BR server from the same origin. Both are plain React 18 loaded as UMD globals, written as browser ES modules with `React.createElement`: no JSX, no bundler, no build step.

| UI | URL | Talks to |
|---|---|---|
| [BR tool client](br-client.md) | `/` | `/api` |
| [Storefront](storefront.md) | `/shop/` | `/shop-api` |

Running an experiment in one while watching the other shows the same fault from the operator's and the user's side.
