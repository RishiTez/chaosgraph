// Storefront page. Reads (products, admin) refresh on an interval; writes (add, pay) happen only
// on a click. All state lives here so polling carries on while the outage screen is shown.
import { DEGRADED_P95_MS } from '/shop/thresholds.js';
import { shopRequest } from './api.js';
import { viewState, isUsable, outage, appendLog } from './viewState.js';
import { createBoundary, Catalogue, Cart, Admin, StoreDown, RequestLog } from './components.js';

const h = React.createElement;
const REFRESH_MS = 3000;
const SectionBoundary = createBoundary();
const options = (pending) => ({ pending, slowMs: DEGRADED_P95_MS });

// Sequential polling: the next request is scheduled only after the previous one has finished.
// A hidden tab sends nothing, so a forgotten tab adds no traffic to the shop.
function usePoll(section, path, send) {
  const [state, setState] = React.useState({ outcome: null, data: null, loadedAt: null });
  React.useEffect(() => {
    let cancelled = false;
    let timer = null;
    const tick = async () => {
      if (!document.hidden) {
        const outcome = await send('GET', path);
        if (cancelled) return;
        setState((prev) =>
          isUsable(viewState(section, outcome, options(false)))
            ? { outcome, data: outcome.body, loadedAt: outcome.at }
            : { ...prev, outcome },
        );
      }
      if (!cancelled) timer = setTimeout(tick, REFRESH_MS);
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [section, path, send]);
  return state;
}

const newCartId = () => `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function App() {
  const [log, setLog] = React.useState([]);
  const [latest, setLatest] = React.useState(null);
  const seq = React.useRef(0);
  const send = React.useCallback(async (method, path, body) => {
    const outcome = await shopRequest(method, path, body);
    seq.current += 1;
    const entry = { ...outcome, seq: seq.current };
    setLog((prev) => appendLog(prev, entry));
    setLatest(entry);
    return outcome;
  }, []);

  const browse = usePoll('browse', '/browse/products', send);
  const admin = usePoll('admin', '/admin/stats', send);

  const [cartId, setCartId] = React.useState(newCartId);
  const [items, setItems] = React.useState([]);
  const [add, setAdd] = React.useState({ outcome: null, pending: false });
  const [pay, setPay] = React.useState({ outcome: null, pending: false });
  const [order, setOrder] = React.useState(null);
  const busy = add.pending || pay.pending;

  const onAdd = async (productId) => {
    setAdd({ outcome: null, pending: true });
    const outcome = await send('POST', '/cart/add', { cartId, productId, qty: 1 });
    setAdd({ outcome, pending: false });
    if (isUsable(viewState('add', outcome, options(false)))) {
      setItems(outcome.body.items);
      setOrder(null);
    }
  };

  const onPay = async () => {
    setPay({ outcome: null, pending: true });
    const outcome = await send('POST', '/cart/checkout', { cartId });
    setPay({ outcome, pending: false });
    if (isUsable(viewState('checkout', outcome, options(false)))) {
      setOrder(outcome.body);
      setItems([]);
      setCartId(newCartId());
    }
  };

  const down = outage(latest);
  const section = (title, child) => h(SectionBoundary, { title }, child);

  return h(
    React.Fragment,
    null,
    h(
      'nav',
      null,
      h('strong', null, 'ChaosGraph Store'),
      h('a', { href: '/', target: '_blank', rel: 'noopener' }, 'Open the blast radius tool'),
    ),
    h(
      'main',
      null,
      down ? h(StoreDown, { kind: down, latest }) : null,
      h(
        'div',
        { className: 'layout', hidden: down !== null },
        section(
          'Products',
          h(Catalogue, {
            view: viewState('browse', browse.outcome, options(true)),
            data: browse.data,
            loadedAt: browse.loadedAt,
            onAdd,
            adding: busy,
          }),
        ),
        h(
          'div',
          { className: 'side' },
          section(
            'Your cart',
            h(Cart, {
              items,
              products: browse.data?.products ?? [],
              addView: viewState('add', add.outcome, options(add.pending)),
              payView: viewState('checkout', pay.outcome, options(pay.pending)),
              order,
              onPay,
              busy,
            }),
          ),
          section('Store admin', h(Admin, { view: viewState('admin', admin.outcome, options(true)), data: admin.data })),
        ),
      ),
      section('Request log', h(RequestLog, { log })),
    ),
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(h(App));
