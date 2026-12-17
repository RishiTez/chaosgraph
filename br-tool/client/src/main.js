import { listExperiments } from './api.js';
import { ExperimentList } from './components.js';
import { ExperimentPage } from './pages/ExperimentPage.js';

const h = React.createElement;

function App() {
  const [state, setState] = React.useState({ experiments: null, error: null });
  React.useEffect(() => {
    listExperiments().then(
      (experiments) => setState({ experiments, error: null }),
      (error) => setState({ experiments: null, error }),
    );
  }, []);
  return h('main', null, h('h1', null, 'ChaosGraph'), h(ExperimentPage), h(ExperimentList, state));
}

ReactDOM.createRoot(document.getElementById('root')).render(h(App));
