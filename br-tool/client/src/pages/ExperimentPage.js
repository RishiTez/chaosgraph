// Experiment form and live run. Three layers, each with one job:
//   latestStates / defaultIntensity / buildStartBody   pure helpers
//   createRunController                                the run lifecycle (start, poll, abort), no React, no DOM
//   ExperimentForm / RunStatus / ExperimentPage        views; the page only wires the controller to React state
// The API is injected so the controller never knows about fetch.
import * as realApi from '../api.js';
import { isTerminal } from '../usePolling.js';
import { Graph } from '../components/Graph.js';
import { ErrorBanner } from '../components.js';

const h = (...args) => globalThis.React.createElement(...args);

export const FAULT_TYPES = Object.freeze(['kill', 'overload', 'fault-injection', 'packet-loss']);

const INTENSITY_RULES = Object.freeze({
  kill: null, // ignored by the fault (AGENTS.md 3.2)
  overload: { min: 0.1, max: 10, step: 0.1, initial: 2, label: 'Intensity (load multiplier)' },
  'fault-injection': { min: 0, max: 1, step: 0.05, initial: 0.5, label: 'Intensity (error probability)' },
  'packet-loss': { min: 0, max: 1, step: 0.05, initial: 0.5, label: 'Intensity (loss probability)' },
});

export const intensityRule = (faultType) => INTENSITY_RULES[faultType] ?? null;
export const defaultIntensity = (faultType) => intensityRule(faultType)?.initial ?? null;

// Edges arrive once per source, so the node list is the union of every endpoint.
export function nodesFromEdges(edges) {
  return [...new Set((edges ?? []).flatMap((e) => [e.from, e.to]))].sort();
}

// Latest observed state per service: the sample with the greatest t wins.
export function latestStates(samples) {
  const latest = new Map();
  for (const s of samples ?? []) {
    const t = new Date(s.t).getTime();
    const cur = latest.get(s.service);
    if (!cur || t >= cur.t) latest.set(s.service, { t, state: s.state });
  }
  return Object.fromEntries([...latest].map(([service, v]) => [service, v.state]));
}

// Body for POST /experiments. Kill sends no intensity; everything else sends a finite number.
export const DURATION_FIELDS = Object.freeze([
  { name: 'baselineSec', label: 'Baseline (s)' },
  { name: 'holdSec', label: 'Hold (s)' },
  { name: 'recoveryMaxSec', label: 'Max recovery (s)' },
]);

// Only the durations the user filled in; the server applies its defaults to the rest.
function chosenDurations(form) {
  const out = {};
  for (const { name } of DURATION_FIELDS) {
    const value = form[name];
    if (value !== undefined && value !== '') out[name] = Number(value);
  }
  return out;
}

export function buildStartBody(form) {
  const { target, faultType, intensity } = form;
  if (!target) throw new Error('Choose a target service');
  if (!FAULT_TYPES.includes(faultType)) throw new Error('Choose a fault type');
  if (faultType === 'kill') return { target, faultType, ...chosenDurations(form) };
  const n = Number(intensity);
  const rule = intensityRule(faultType);
  if (intensity === '' || intensity === null || !Number.isFinite(n) || n < rule.min || n > rule.max) {
    throw new Error(`Intensity for ${faultType} must be between ${rule.min} and ${rule.max}`);
  }
  return { target, faultType, intensity: n, ...chosenDurations(form) };
}

/**
 * Run lifecycle. In: {api, intervalMs?, autoPoll?}. api has getGraph, getExperimentDefaults,
 * startExperiment, getExperiment, abort (same shapes as ../api.js). Out: {getState, subscribe, loadGraph, loadDefaults,
 * setGraph, start, abort, poll, dispose}. State: {edges, nodes, experimentId, experiment, samples, error, busy}.
 * Server error messages (the 409 hard-cycle block included) land in state.error unchanged.
 */
export function createRunController({ api = realApi, intervalMs = 1000, autoPoll = true } = {}) {
  let state = { edges: [], nodes: [], experimentId: null, experiment: null, samples: [], error: null, busy: false,
    durationDefaults: null, defaultsError: null };
  let timer = null;
  let disposed = false;
  let graphVersion = 0; // bumped by setGraph so an older loadGraph reply cannot overwrite it
  const listeners = new Set();

  const set = (patch) => {
    state = { ...state, ...patch };
    for (const l of listeners) l(state);
  };
  const stopTimer = () => {
    clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    if (!autoPoll || disposed) return;
    stopTimer();
    timer = setTimeout(poll, intervalMs);
  };

  // Replaces only the graph (and any graph error); the run's state is left alone.
  const applyGraph = (graph) => set({ edges: graph.edges ?? [], nodes: nodesFromEdges(graph.edges), error: null });

  async function poll() {
    const id = state.experimentId;
    if (id === null || disposed) return false;
    try {
      const data = await api.getExperiment(id);
      if (disposed || state.experimentId !== id) return false;
      set({ experiment: data, samples: data.samples ?? [], error: null });
      if (isTerminal(data)) return false;
    } catch (error) {
      if (disposed || state.experimentId !== id) return false;
      set({ error }); // keep polling: a single failed request should not freeze the live view
    }
    schedule();
    return true;
  }

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async loadGraph() {
      const version = graphVersion;
      try {
        const graph = await api.getGraph();
        if (version === graphVersion) applyGraph(graph);
      } catch (error) {
        if (version === graphVersion) set({ error });
      }
    },
    async loadDefaults() {
      try {
        set({ durationDefaults: await api.getExperimentDefaults(), defaultsError: null });
      } catch (error) {
        set({ defaultsError: error }); // the form still works: blank fields mean server defaults
      }
    },
    setGraph(graph) {
      graphVersion += 1;
      applyGraph(graph);
    },
    async start(form) {
      if (state.busy || (state.experimentId !== null && !isTerminal(state.experiment))) return false;
      let body;
      try {
        body = buildStartBody(form);
      } catch (error) {
        set({ error });
        return false;
      }
      set({ busy: true, error: null });
      try {
        const { id } = await api.startExperiment(body);
        stopTimer();
        set({ busy: false, experimentId: id, experiment: { phase: 'IDLE', ...body }, samples: [] });
      } catch (error) {
        set({ busy: false, error });
        return false;
      }
      await poll();
      return true;
    },
    async abort() {
      const id = state.experimentId;
      if (id === null || state.busy) return;
      set({ busy: true });
      try {
        const experiment = await api.abort(id);
        set({ busy: false, experiment: { ...state.experiment, ...experiment }, error: null });
        await poll(); // pull the final samples
      } catch (error) {
        set({ busy: false, error });
      }
    },
    poll,
    dispose() {
      disposed = true;
      stopTimer();
      listeners.clear();
    },
  };
}

export const isRunning = (s) => s.experimentId !== null && !isTerminal(s.experiment);

export function ExperimentForm({ nodes, form, durationDefaults, disabled, running, busy, onChange, onStart, onAbort }) {
  const rule = intensityRule(form.faultType);
  const field = (label, control) => h('label', { className: 'field' }, label, ' ', control);
  return h(
    'form',
    {
      className: 'experiment-form',
      onSubmit: (e) => {
        e.preventDefault();
        onStart?.();
      },
    },
    field(
      'Target',
      h(
        'select',
        { name: 'target', value: form.target, disabled, onChange: (e) => onChange?.({ target: e.target.value }) },
        h('option', { value: '' }, 'Select a service'),
        (nodes ?? []).map((n) => h('option', { key: n, value: n }, n)),
      ),
    ),
    field(
      'Fault type',
      h(
        'select',
        {
          name: 'faultType',
          value: form.faultType,
          disabled,
          onChange: (e) => onChange?.({ faultType: e.target.value, intensity: defaultIntensity(e.target.value) ?? '' }),
        },
        FAULT_TYPES.map((f) => h('option', { key: f, value: f }, f)),
      ),
    ),
    field(
      rule ? rule.label : 'Intensity (not used by kill)',
      h('input', {
        name: 'intensity',
        type: 'number',
        min: rule?.min,
        max: rule?.max,
        step: rule?.step,
        value: rule ? form.intensity : '',
        disabled: disabled || !rule,
        onChange: (e) => onChange?.({ intensity: e.target.value }),
      }),
    ),
    DURATION_FIELDS.map(({ name, label }) => {
      const recommended = durationDefaults?.defaults[name];
      const limit = durationDefaults?.limits[name];
      return h(
        'label',
        { key: name, className: 'field' },
        recommended === undefined ? label : `${label}, recommended ${recommended}`,
        ' ',
        h('input', {
          name,
          type: 'number',
          min: limit?.min,
          max: limit?.max,
          step: 1,
          value: form[name] ?? recommended ?? '',
          disabled,
          onChange: (e) => onChange?.({ [name]: e.target.value }),
        }),
      );
    }),
    h('button', { type: 'submit', name: 'start', disabled: disabled || busy || !form.target }, 'Start'),
    h('button', { type: 'button', name: 'abort', disabled: !running || busy, onClick: () => onAbort?.() }, 'Abort'),
  );
}

export function RunStatus({ experiment }) {
  if (!experiment) return h('p', { className: 'run-status' }, 'No experiment running.');
  return h(
    'p',
    { className: 'run-status', 'data-phase': experiment.phase },
    `Phase: ${experiment.phase}`,
    experiment.target ? ` (${experiment.faultType} on ${experiment.target})` : null,
  );
}

// Pure view: everything it shows comes from the controller state and the form.
export function ExperimentView({ state, form, onChange, onStart, onAbort }) {
  const running = isRunning(state);
  return h(
    'section',
    { className: 'experiment-page' },
    h('h2', null, 'Run an experiment'),
    h(ExperimentForm, { nodes: state.nodes, form, durationDefaults: state.durationDefaults, disabled: running, running, busy: state.busy, onChange, onStart, onAbort }),
    h(ErrorBanner, { error: state.error }),
    h(ErrorBanner, { error: state.defaultsError }),
    h(RunStatus, { experiment: state.experiment }),
    h(Graph, { nodes: state.nodes, edges: state.edges, states: latestStates(state.samples) }),
  );
}

// graph is an optional GraphSnapshot {edges} from the parent; a new object replaces the shown graph.
export function ExperimentPage({ graph = null, api = realApi, intervalMs = 1000 } = {}) {
  const { useState, useEffect, useRef } = globalThis.React;
  const ref = useRef(null);
  if (ref.current === null) ref.current = createRunController({ api, intervalMs });
  const controller = ref.current;
  const [state, setState] = useState(controller.getState());
  const [form, setForm] = useState({ target: '', faultType: 'kill', intensity: '' });
  useEffect(() => {
    const unsubscribe = controller.subscribe(setState);
    controller.loadGraph();
    controller.loadDefaults();
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [controller]);
  useEffect(() => {
    if (graph) controller.setGraph(graph);
  }, [controller, graph]);
  return h(ExperimentView, {
    state,
    form,
    onChange: (patch) => setForm((f) => ({ ...f, ...patch })),
    onStart: () => controller.start(form),
    onAbort: () => controller.abort(),
  });
}
