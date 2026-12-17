// Timeline scrubber. Replays a finished run from its recorded samples; nothing is re-run.
//   timePoints / phaseSpans / statesAt   pure helpers
//   Timeline                             slider + phase strip, controlled by `index`
//   Replay                               owns the index, shows Timeline above a Graph
// In: an experiment's samples [{phase, service, state, t}]. Out: a time index and its state map.
// Phase boundaries are read from the samples themselves (each sample carries its phase).
import { Graph } from './Graph.js';

const h = (...args) => globalThis.React.createElement(...args);

const ms = (t) => new Date(t).getTime();

// Distinct sample timestamps (ms), ascending. These are the slider's positions.
export function timePoints(samples) {
  return [...new Set((samples ?? []).map((s) => ms(s.t)))].sort((a, b) => a - b);
}

// Phase markers: [{phase, startIndex, endIndex}] over indexes into timePoints(samples), in time order.
// A phase starts at the first time point carrying one of its samples.
export function phaseSpans(samples) {
  const points = timePoints(samples);
  const indexOf = new Map(points.map((t, i) => [t, i]));
  const phaseAt = new Map();
  for (const s of samples ?? []) {
    const i = indexOf.get(ms(s.t));
    if (!phaseAt.has(i)) phaseAt.set(i, s.phase);
  }
  const spans = [];
  for (let i = 0; i < points.length; i += 1) {
    const phase = phaseAt.get(i);
    const last = spans[spans.length - 1];
    if (last && last.phase === phase) last.endIndex = i;
    else spans.push({ phase, startIndex: i, endIndex: i });
  }
  return spans;
}

// State per service at time index `index`: the latest sample at or before that moment.
// A service with no sample yet is absent (the Graph draws it as unknown).
export function statesAt(samples, index) {
  const points = timePoints(samples);
  if (points.length === 0) return {};
  if (!Number.isInteger(index) || index < 0 || index >= points.length) {
    throw new RangeError(`Time index ${index} is outside 0..${points.length - 1}`);
  }
  const cutoff = points[index];
  const latest = new Map();
  for (const s of samples) {
    const t = ms(s.t);
    if (t > cutoff) continue;
    const cur = latest.get(s.service);
    if (!cur || t >= cur.t) latest.set(s.service, { t, state: s.state });
  }
  return Object.fromEntries([...latest].map(([service, v]) => [service, v.state]));
}

export function Timeline({ samples, index, onChange }) {
  const points = timePoints(samples);
  if (points.length === 0) return h('p', { className: 'timeline-empty' }, 'No samples recorded.');
  const spans = phaseSpans(samples);
  const max = points.length - 1;
  const current = Math.min(Math.max(index ?? 0, 0), max);
  const phase = spans.find((s) => current >= s.startIndex && current <= s.endIndex)?.phase;
  const seconds = ((points[current] - points[0]) / 1000).toFixed(0);
  return h(
    'div',
    { className: 'timeline' },
    h('input', {
      type: 'range',
      name: 'time',
      min: 0,
      max,
      step: 1,
      value: current,
      'aria-label': 'Experiment time',
      onChange: (e) => onChange?.(Number(e.target.value)),
    }),
    h(
      'ol',
      { className: 'timeline-phases', style: { display: 'flex', listStyle: 'none', padding: 0, margin: 0 } },
      spans.map((s) =>
        h(
          'li',
          {
            key: `${s.phase}:${s.startIndex}`,
            className: 'timeline-phase',
            'data-phase': s.phase,
            'data-start': s.startIndex,
            'data-end': s.endIndex,
            style: { flex: Math.max(1, s.endIndex - s.startIndex + 1), fontSize: 11 },
          },
          s.phase,
        ),
      ),
    ),
    h('p', { className: 'timeline-position', 'data-phase': phase }, `t+${seconds}s - ${phase}`),
  );
}

// Slider and graph together. Starts at the end of the run, where recovery is visible.
export function Replay({ nodes, edges, samples }) {
  const { useState } = globalThis.React;
  const last = Math.max(0, timePoints(samples).length - 1);
  const [chosen, setChosen] = useState(null);
  const index = Math.min(chosen ?? last, last);
  return h(
    'section',
    { className: 'replay' },
    h(Timeline, { samples, index, onChange: setChosen }),
    h(Graph, { nodes, edges, states: statesAt(samples, index) }),
  );
}
