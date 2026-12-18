// Presentational components: plain functions over globalThis.React, no data fetching.
const h = (...args) => globalThis.React.createElement(...args);

export function ErrorBanner({ error }) {
  if (!error) return null;
  return h('p', { role: 'alert' }, `Error: ${error.message}`);
}

export function ExperimentList({ experiments, error }) {
  if (error) return h(ErrorBanner, { error });
  if (!experiments) return h('p', null, 'Loading experiments...');
  if (experiments.length === 0) return h('p', null, 'No experiments yet.');
  return h(
    'ul',
    { className: 'experiment-list' },
    experiments.map((e) =>
      h('li', { key: e._id }, `${e.target} ${e.faultType} (${e.intensity}) - ${e.phase} / ${e.status}`),
    ),
  );
}
