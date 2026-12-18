import { listExperiments, getExperiment, getGraph, analyze } from './api.js';
import { ExperimentList } from './components.js';
import { ExperimentPage } from './pages/ExperimentPage.js';
import { AnalysisPanels, ResiliencePanel } from './components/Panels.js';
import { Replay } from './components/Timeline.js';

const h = React.createElement;
const TERMINAL = ['DONE', 'ABORTED'];
const nodesOf = (edges) => [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort();

function App() {
  const [list, setList] = React.useState({ experiments: null, error: null });
  const [snapshot, setSnapshot] = React.useState(null);
  const [analysis, setAnalysis] = React.useState({ busy: false, error: null });
  const [latest, setLatest] = React.useState(null);

  React.useEffect(() => {
    getGraph().then(setSnapshot, () => {}); // 404 until the first analyze is fine
    const refresh = () =>
      listExperiments().then(
        (experiments) => setList({ experiments, error: null }),
        (error) => setList({ experiments: null, error }),
      );
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, []);

  // Replay and resilience show the newest finished experiment.
  const newestFinished = (list.experiments ?? []).find((e) => TERMINAL.includes(e.phase ?? e.status));
  const newestId = newestFinished?._id ?? newestFinished?.id;
  React.useEffect(() => {
    if (!newestId) return;
    getExperiment(newestId).then(setLatest, () => {});
  }, [newestId]);

  const onAnalyze = () => {
    setAnalysis({ busy: true, error: null });
    analyze().then(
      (s) => {
        setSnapshot(s);
        setAnalysis({ busy: false, error: null });
      },
      (error) => setAnalysis({ busy: false, error }),
    );
  };

  return h(
    'main',
    null,
    h('h1', null, 'ChaosGraph'),
    h('p', null, h('a', { className: 'shop-link', href: '/shop/', target: '_blank', rel: 'noopener' }, 'Open the shop in a new tab')),
    h(AnalysisPanels, { snapshot, busy: analysis.busy, error: analysis.error, onAnalyze }),
    h(ExperimentPage, { graph: snapshot }),
    latest
      ? h(
          'section',
          null,
          h('h2', null, 'Last finished run'),
          h(Replay, { nodes: nodesOf(snapshot?.edges ?? []), edges: snapshot?.edges ?? [], samples: latest.samples ?? [] }),
          h(ResiliencePanel, { experiment: latest }),
        )
      : null,
    h('section', null, h('h2', null, 'Experiment history'), h(ExperimentList, list)),
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(h(App));
