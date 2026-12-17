// Cycle, drift and resilience panels. Pure helpers first, then presentational components.
//   resilienceMetrics / compareBlastRadius   pure helpers (no clock, no DOM)
//   CyclePanel / DriftPanel / ResiliencePanel views; AnalysisPanels owns the Analyze button
// In: GraphSnapshot {cycles, drift} and Experiment {predicted, observed, samples}.
const h = (...args) => globalThis.React.createElement(...args);
const ms = (t) => new Date(t).getTime();

// Time to impact: first non-HEALTHY sample from INJECT onward, relative to the first INJECT-or-later
// sample (HOLD stands in when INJECT was too short to be sampled). Time to recover: from the first
// REVERT-or-later sample until the first moment every service sampled then is HEALTHY.
// Both are seconds, or null when the event never happened. affected = services ever non-HEALTHY.
const AFTER_INJECT = new Set(['INJECT', 'HOLD', 'REVERT', 'RECOVERY']);
const AFTER_REVERT = new Set(['REVERT', 'RECOVERY']);

export function resilienceMetrics(samples) {
  const list = [...(samples ?? [])].sort((a, b) => ms(a.t) - ms(b.t));
  const affected = [...new Set(list.filter((s) => AFTER_INJECT.has(s.phase) && s.state !== 'HEALTHY').map((s) => s.service))].sort();
  const injectStart = list.find((s) => AFTER_INJECT.has(s.phase));
  const firstBad = list.find((s) => AFTER_INJECT.has(s.phase) && s.state !== 'HEALTHY');
  const timeToImpactSec = injectStart && firstBad ? (ms(firstBad.t) - ms(injectStart.t)) / 1000 : null;

  let timeToRecoverSec = null;
  const revertStart = list.find((s) => AFTER_REVERT.has(s.phase));
  if (revertStart) {
    const byT = new Map();
    for (const s of list) {
      if (ms(s.t) < ms(revertStart.t)) continue;
      if (!byT.has(ms(s.t))) byT.set(ms(s.t), []);
      byT.get(ms(s.t)).push(s);
    }
    for (const [t, group] of byT) {
      if (group.every((s) => s.state === 'HEALTHY')) {
        timeToRecoverSec = (t - ms(revertStart.t)) / 1000;
        break;
      }
    }
  }
  return { affected, timeToImpactSec, timeToRecoverSec };
}

// Predicted vs observed blast radius as one row per service in either list. Every difference is kept.
export function compareBlastRadius(predicted, observed) {
  const p = new Set(predicted ?? []);
  const o = new Set(observed ?? []);
  return [...new Set([...p, ...o])].sort().map((service) => ({
    service,
    predicted: p.has(service),
    observed: o.has(service),
    match: p.has(service) === o.has(service),
  }));
}

export const formatSeconds = (s) => (s === null || s === undefined ? 'n/a' : `${s}s`);

export function CyclePanel({ cycles }) {
  if (!cycles) return h('section', { className: 'cycle-panel' }, h('h3', null, 'Cycles'), h('p', null, 'No analysis yet.'));
  return h(
    'section',
    { className: 'cycle-panel' },
    h('h3', null, 'Cycles'),
    cycles.length === 0
      ? h('p', null, 'No cycles.')
      : h(
          'ul',
          null,
          cycles.map((c, i) =>
            h('li', { key: i, className: 'cycle', 'data-severity': c.severity }, `${c.severity}: ${c.path.join(' -> ')}`),
          ),
        ),
  );
}

const describeDrift = (d) => {
  const edge = `${d.from} -> ${d.to}`;
  if (d.kind === 'undeclared') return `${edge}: in code, not in manifest`;
  if (d.kind === 'stale') return `${edge}: in manifest, not in code`;
  if (d.kind === 'type-mismatch') return `${edge}: declared ${d.declared}, observed ${d.observed}`;
  return `${edge}: ${d.kind}`;
};

export function DriftPanel({ drift }) {
  if (!drift) return h('section', { className: 'drift-panel' }, h('h3', null, 'Drift'), h('p', null, 'No analysis yet.'));
  return h(
    'section',
    { className: 'drift-panel' },
    h('h3', null, 'Drift'),
    drift.length === 0
      ? h('p', null, 'No drift.')
      : h('ul', null, drift.map((d, i) => h('li', { key: i, className: 'drift', 'data-kind': d.kind }, describeDrift(d)))),
  );
}

export function ResiliencePanel({ experiment }) {
  if (!experiment) return h('section', { className: 'resilience-panel' }, h('h3', null, 'Resilience'), h('p', null, 'No experiment selected.'));
  const m = resilienceMetrics(experiment.samples);
  const rows = compareBlastRadius(experiment.predicted, experiment.observed);
  const mismatches = rows.filter((r) => !r.match);
  const mark = (b) => (b ? 'yes' : 'no');
  return h(
    'section',
    { className: 'resilience-panel' },
    h('h3', null, 'Resilience'),
    h(
      'dl',
      null,
      h('dt', null, 'Affected services'),
      h('dd', { className: 'affected' }, m.affected.length ? m.affected.join(', ') : 'none'),
      h('dt', null, 'Time to impact'),
      h('dd', { className: 'time-to-impact' }, formatSeconds(m.timeToImpactSec)),
      h('dt', null, 'Time to recover'),
      h('dd', { className: 'time-to-recover' }, formatSeconds(m.timeToRecoverSec)),
    ),
    h(
      'table',
      { className: 'blast-compare' },
      h('thead', null, h('tr', null, h('th', null, 'Service'), h('th', null, 'Predicted'), h('th', null, 'Observed'))),
      h(
        'tbody',
        null,
        rows.map((r) =>
          h(
            'tr',
            { key: r.service, 'data-service': r.service, 'data-match': String(r.match), style: r.match ? undefined : { background: '#fde2e2', fontWeight: 600 } },
            h('td', null, r.service),
            h('td', null, mark(r.predicted)),
            h('td', null, mark(r.observed)),
          ),
        ),
      ),
    ),
    h(
      'p',
      { className: 'mismatch-summary' },
      mismatches.length === 0
        ? 'Prediction matched observation.'
        : `${mismatches.length} mismatch(es): ${mismatches.map((r) => r.service).join(', ')}`,
    ),
  );
}

// Owns the Analyze button; the API call is injected by the caller.
export function AnalysisPanels({ snapshot, busy, error, onAnalyze }) {
  return h(
    'section',
    { className: 'analysis' },
    h('button', { type: 'button', name: 'analyze', disabled: busy, onClick: () => onAnalyze?.() }, busy ? 'Analyzing...' : 'Analyze'),
    error ? h('p', { role: 'alert' }, `Error: ${error.message}`) : null,
    h(CyclePanel, { cycles: snapshot?.cycles }),
    h(DriftPanel, { drift: snapshot?.drift }),
  );
}
