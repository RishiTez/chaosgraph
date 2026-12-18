---
title: Analyzer
nav_order: 7
---

# Analyzer

Source: [`scanServices.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/analyzer/scanServices.js), [`buildSnapshot.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/analyzer/buildSnapshot.js)

The analyzer finds dependency edges by parsing each service's source into a syntax tree (`acorn`, `acorn-walk`) and looking for `callService` calls. Only the tree is inspected, so text in comments or strings never matches. No service code is executed.

## scanSource(source, from, file = from)

- **Input:** source text of an ES module, the owning service name, and a label used in messages.
- **Output:** `{codeEdges: [{from, to, source: 'code'}], warnings: [string]}`, edges de-duplicated and sorted.
- **Errors:** throws if `source` is not a string or cannot be parsed, so a broken file never silently yields no edges.

Recognised calls are `callService(...)` and `x.callService(...)` (not `x['callService'](...)`). The first argument must be a string literal or a template literal without substitutions. Otherwise, or if it is empty, a warning with file, line and column is added and no edge is produced. A renamed import or alias is not followed.

## scanServices(servicesDir)

- **Input:** path to the `services/` directory.
- **Output:** `{codeEdges, manifestEdges, warnings}`. Manifest edges are `{from, to, type, source: 'manifest'}`, where `from` is the folder name.
- **Errors:** throws for an empty path, an unreadable directory, unparsable source or manifest JSON, or a manifest without a `dependsOn` array. Edge contents are not validated here; [`buildGraph`](core/graph.md) does that.
- **Side effects:** synchronous file reads only.

Folders are read in sorted order, skipping `node_modules`. A folder lacking `index.js` or `manifest.json` is skipped for that part. **Only `index.js` is scanned**: a `callService` in any other file of a service would be missed.

## How the results are used

```mermaid
flowchart LR
  src[services/*/index.js] --> scan[scanServices]
  man[services/*/manifest.json] --> scan
  scan --> merge[merge edges]
  merge --> built[buildGraph]
  built --> cycles[findCycles]
  scan --> drift[computeDrift]
```

`POST /analyze` in [`api/routes.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/src/api/routes.js) and the [MCP server](mcp.md) get the merged graph from `buildSnapshot`; the [experiment runner](runner/index.md) pre-check merges the edges the same way itself. The manifest supplies the type; a code edge with no manifest entry is treated as `hard`, the conservative choice because it can only raise a cycle to an error. `POST /analyze` also compares the result with edge types [observed in kill runs](core/drift.md). `POST /analyze` and the runner discard `warnings`; the MCP server returns them.

## buildSnapshot(servicesDir, {withGroups})

Scans the services and returns `{edges, graph, cycles, drift, warnings, codeEdges, manifestEdges}`, with drift comparing code and manifests only. `withGroups` also reads redundancy groups and makes every service with a manifest a node. `withObserved(snapshot, observed)` returns a new snapshot with the observed edges added and drift recomputed against them; cycles are unchanged.

## Tests

[`scanServices.test.js`](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/server/tests/unit/scanServices.test.js): the real shop yields the same 12 edges in code and manifests with no warnings; a variable target warns; comments and strings are ignored; duplicate and member calls; parse errors throw; a temporary services directory.
