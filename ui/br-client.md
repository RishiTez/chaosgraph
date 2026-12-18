---
title: BR tool client
parent: User interfaces
nav_order: 1
---

# BR tool client

Source folder: `br-tool/client/`. The page is [index.html](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/index.html), which loads the React UMD builds from `/vendor` and then [src/main.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/main.js).

![Live run during HOLD of a kill fault on db](../assets/live-run.png)

![Finished run with timeline and resilience summary](../assets/finished-run.png)

## Structure

```mermaid
flowchart TD
  main[main.js App] --> AP[AnalysisPanels]
  main --> EP[ExperimentPage]
  main --> RP[Replay]
  main --> RS[ResiliencePanel]
  main --> EL[ExperimentList]
  EP --> CTL[createRunController]
  CTL --> api[api.js]
  EP --> G[Graph]
  RP --> TL[Timeline]
  RP --> G
  main --> api
```

## main.js

The `App` component:

- loads the latest graph once (a 404 before the first analyze is ignored);
- refreshes the experiment list every 3 s;
- fetches the newest finished experiment (`DONE` or `ABORTED`) when its id changes, and shows it under "Last finished run" with `Replay` and `ResiliencePanel`;
- runs `POST /api/analyze` from the Analyze button and passes the new snapshot to `ExperimentPage`.

## api.js

[src/api.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/api.js) is the only place that calls `fetch`.

- `API_BASE` = `/api`.
- `ApiError(message, status)`: the server's `error.message` when present; status 0 when the server cannot be reached.
- `getGraph`, `analyze`, `listExperiments`, `getExperimentDefaults`, `startExperiment(body)`, `getExperiment(id)`, `abort(id)`. Each takes an optional `{base, fetchImpl}` for tests. There is no client-side timeout.

## components.js

[src/components.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/components.js): `ErrorBanner({error})` renders an alert or nothing. `ExperimentList({experiments, error})` shows an error, loading, empty, or one line per run.

## usePolling.js

[src/usePolling.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/usePolling.js) exports `isTerminal(experiment)` (phase `DONE` or `ABORTED`), which the page uses, and a `usePolling(id, fetchExperiment, intervalMs)` hook. No module imports the hook; live polling is done by the run controller.

## components/Graph.js

[src/components/Graph.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/components/Graph.js): `Graph({nodes, edges, states})`, a pure SVG view.

- An arrow points from the caller to its dependency. Soft edges are dashed.
- Edges arriving once per source are drawn once; the manifest's type wins, then code, then observed.
- Positions are hand-placed for the 8 shop services; unknown names go on a bottom row.
- `STATE_COLORS`: green, amber, red. `UNKNOWN_COLOR` (grey) for a service with no state.

## components/Panels.js

[src/components/Panels.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/components/Panels.js)

- `resilienceMetrics(samples)` returns `{affected, timeToImpactSec, timeToRecoverSec}`. Affected: any service non-HEALTHY from INJECT onward. Time to impact: first such sample, measured from the first INJECT-or-later sample. Time to recover: from the first REVERT-or-later sample to the first tick in which every service is HEALTHY. Unknown values are `null`.
- `compareBlastRadius(predicted, observed)`: one `{service, predicted, observed, match}` row per service in either list.
- `formatSeconds(s)`: `n/a` or `<s>s`.
- `CyclePanel`, `DriftPanel`, `ResiliencePanel` (mismatched rows are highlighted), and `AnalysisPanels({snapshot, busy, error, onAnalyze})`.

## components/Timeline.js

[src/components/Timeline.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/components/Timeline.js) replays recorded samples; nothing is re-run.

- `timePoints(samples)`: distinct timestamps, ascending.
- `phaseSpans(samples)`: `{phase, startIndex, endIndex}` spans over those indexes.
- `statesAt(samples, index)`: latest state per service at that moment; throws `RangeError` for a bad index.
- `Timeline({samples, index, onChange})`: slider and phase strip.
- `Replay({nodes, edges, samples})`: timeline plus graph, starting at the end of the run.

## pages/ExperimentPage.js

[src/pages/ExperimentPage.js](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/pages/ExperimentPage.js) has three layers: pure helpers, a run controller with no React or DOM, and views.

| Export | Purpose |
|---|---|
| `FAULT_TYPES`, `DURATION_FIELDS` | Form options |
| `intensityRule`, `defaultIntensity` | Intensity range per fault; none for kill |
| `nodesFromEdges`, `latestStates` | Node list and newest state per service |
| `buildStartBody(form)` | Validated request body; throws on a missing target or bad intensity |
| `createRunController({api, intervalMs, autoPoll})` | Start, poll every 1 s, abort |
| `isRunning`, `ExperimentForm`, `RunStatus`, `ExperimentView`, `ExperimentPage` | State check and views |

The form limits `overload` intensity to 0.1 to 10 (initial 2) and the probabilities to 0 to 1 (initial 0.5). Duration fields are prefilled from `/api/experiment-defaults`; blank fields use server defaults.

The controller keeps polling after a failed request, so one error does not freeze the view, and stops at `DONE` or `ABORTED`. Server messages, such as the 409 hard-cycle block, are shown unchanged.

Limitations:

- The target list comes from the graph, so it is empty until Analyze has been run at least once.
- After a page reload the controller does not reattach to a running experiment, so it cannot be aborted from the UI.

## styles.css

[src/styles.css](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/src/styles.css): dark theme, phase colors, and a single-column layout below 760 px. Presentation only.

## Unused leftovers

The product does not use these Create React App files:

- `br-tool/client/public/` (`index.html`, `manifest.json`, `favicon.ico`, `logo192.png`, `logo512.png`, `robots.txt`): the real page is `br-tool/client/index.html`, which references none of them.
- [README.md](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/README.md): the stock CRA text. It describes port 3000 and a build step that do not apply.
- [package.json](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/package.json): CRA scripts (`react-scripts`), React 19 and testing-library dependencies. The server serves React 18 from its own dependencies. The scripts expect a `src/index.js` that does not exist. Because the folder is an npm workspace, `npm install` still installs these packages.
- [.gitignore](https://github.com/RishiTez/chaosgraph/blob/main/br-tool/client/.gitignore): the CRA template.

The whole folder is served statically, so these files are publicly reachable from the BR server.

Tests: `tests/api/client.test.js`, `experimentPage.test.js`, `graphView.test.js`, `panels.test.js`, `timeline.test.js`; see [Testing](../testing.md).
