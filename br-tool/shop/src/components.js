// Storefront views. React is the global UMD build; no component fetches anything.
import { isUsable, formatPrice } from './viewState.js';

const h = (...args) => globalThis.React.createElement(...args);
const time = (at) => new Date(at).toLocaleTimeString();

/** One boundary per section, so a bad response never blanks the page. */
export function createBoundary() {
  return class SectionBoundary extends globalThis.React.Component {
    constructor(props) {
      super(props);
      this.state = { error: null };
    }

    static getDerivedStateFromError(error) {
      return { error };
    }

    render() {
      if (!this.state.error) return this.props.children;
      return h(
        'section',
        { className: 'card', role: 'alert' },
        h('h2', null, this.props.title),
        h('p', { className: 'problem' }, `This section crashed: ${this.state.error.message}`),
        h('button', { onClick: () => this.setState({ error: null }) }, 'Try again'),
      );
    }
  };
}

export function StatusChip({ view }) {
  const latency = view.ms === undefined ? '' : ` · ${view.ms} ms`;
  return h(
    'span',
    { className: `chips` },
    h('span', { className: `chip chip-${view.kind}`, 'data-state': view.kind }, `${view.label}${latency}`),
    view.slow && view.kind !== 'slow' ? h('span', { className: 'chip chip-slow' }, 'Slow') : null,
  );
}

export function Problem({ view }) {
  if (view.kind !== 'failed' && view.kind !== 'timeout' && view.kind !== 'rejected') return null;
  const status = view.status ? `HTTP ${view.status}: ` : '';
  return h('p', { className: 'problem', role: 'alert' }, `${status}${view.message || view.label}`);
}

// Simple line drawings, so the store needs no image files.
const ART = {
  p1: ['M6 20h52v24H6z', 'M13 28h3M23 28h3M33 28h3M43 28h3M18 36h28'],
  p2: ['M22 24a10 10 0 0 1 20 0v18a10 10 0 0 1-20 0z', 'M32 16v14M22 30h20'],
  p3: ['M8 12h48v32H8z', 'M26 44l-2 10h16l-2-10M20 54h24'],
  other: ['M14 18h36v30H14z', 'M14 28h36'],
};

const Art = ({ id }) =>
  h(
    'svg',
    { viewBox: '0 0 64 64', className: 'art', 'aria-hidden': true },
    (ART[id] ?? ART.other).map((d) => h('path', { key: d, d })),
  );

const Skeleton = () =>
  h('div', { className: 'products' }, [1, 2, 3].map((i) => h('div', { key: i, className: 'product skeleton' })));

/** data is the last usable browse body (kept, and labelled, when a refresh fails). */
export function Catalogue({ view, data, loadedAt, onAdd, adding }) {
  const stale = data && !isUsable(view);
  const products = data?.products ?? [];
  const byId = new Map(products.map((p) => [p.id, p]));
  const recommended = (data?.recommendations ?? []).map((id) => byId.get(id)).filter(Boolean);
  return h(
    'section',
    { className: 'card', 'aria-label': 'Products' },
    h('header', null, h('h2', null, 'Products'), h(StatusChip, { view })),
    h(Problem, { view }),
    view.notes.map((n) => h('p', { key: n, className: 'notice' }, n)),
    stale ? h('p', { className: 'notice' }, `Could not refresh. Showing the copy loaded at ${time(loadedAt)}.`) : null,
    !data && view.kind === 'loading' ? h(Skeleton) : null,
    !data && !isUsable(view) && view.kind !== 'loading' ? h('p', { className: 'empty' }, 'Products could not be loaded.') : null,
    h(
      'ul',
      { className: stale ? 'products stale' : 'products' },
      products.map((p) =>
        h(
          'li',
          { key: p.id, className: 'product' },
          h(Art, { id: p.id }),
          h('h3', null, p.name),
          h('p', { className: 'price' }, formatPrice(p.priceCents)),
          h('p', { className: 'views' }, data.views ? `${data.views[p.id] ?? 0} views` : 'views unavailable'),
          h('button', { disabled: adding, onClick: () => onAdd(p.id) }, 'Add to cart'),
        ),
      ),
    ),
    data
      ? h(
          'div',
          { className: 'recommended' },
          h('h3', null, 'Recommended for you'),
          data.recommendations === undefined
            ? h('p', { className: 'empty' }, 'No recommendations right now.')
            : h('ul', null, recommended.map((p) => h('li', { key: p.id }, p.name))),
        )
      : null,
  );
}

export function Cart({ items, products, addView, payView, order, onPay, busy }) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const total = items.reduce((sum, i) => sum + (byId.get(i.productId)?.priceCents ?? 0) * i.qty, 0);
  return h(
    'section',
    { className: 'card', 'aria-label': 'Cart' },
    h('header', null, h('h2', null, 'Your cart')),
    h('div', { className: 'action' }, h('span', null, 'Last add to cart'), h(StatusChip, { view: addView })),
    h(Problem, { view: addView }),
    items.length === 0
      ? h('p', { className: 'empty' }, 'Your cart is empty.')
      : h(
          'ul',
          { className: 'lines' },
          items.map((i) =>
            h('li', { key: i.productId }, h('span', null, `${byId.get(i.productId)?.name ?? i.productId} x ${i.qty}`)),
          ),
        ),
    items.length > 0 ? h('p', { className: 'total' }, `Total ${formatPrice(total)}`) : null,
    h('div', { className: 'action' }, h('span', null, 'Last payment'), h(StatusChip, { view: payView })),
    h(Problem, { view: payView }),
    addView.kind === 'timeout' || payView.kind === 'timeout'
      ? h('p', { className: 'notice' }, 'A request that timed out may still have gone through.')
      : null,
    h('button', { className: 'pay', disabled: busy || items.length === 0, onClick: onPay }, busy ? 'Working...' : 'Pay now'),
    order ? h('p', { className: 'success' }, `Order ${order.orderId} placed: ${formatPrice(order.total)}`) : null,
  );
}

export function Admin({ view, data }) {
  return h(
    'section',
    { className: 'card', 'aria-label': 'Store admin' },
    h('header', null, h('h2', null, 'Store admin'), h(StatusChip, { view })),
    h(Problem, { view }),
    isUsable(view) && data
      ? h(
          'dl',
          null,
          ['products', 'carts', 'orders'].map((k) => h('div', { key: k }, h('dt', null, k), h('dd', null, data[k]))),
        )
      : h('p', { className: 'empty' }, view.kind === 'loading' ? 'Loading...' : 'Statistics unavailable.'),
  );
}

export function StoreDown({ kind, latest }) {
  return h(
    'section',
    { className: 'down', role: 'alert' },
    h('h2', null, kind === 'server' ? 'Cannot reach the server' : 'The store is down'),
    h('p', null, latest?.message ?? ''),
    h('p', { className: 'empty' }, 'Retrying automatically.'),
  );
}

export function RequestLog({ log }) {
  return h(
    'section',
    { className: 'card log', 'aria-label': 'Request log' },
    h('header', null, h('h2', null, 'Request log')),
    h(
      'div',
      { className: 'scroll' },
      h(
        'table',
        null,
        h('thead', null, h('tr', null, ['Time', 'Request', 'Status', 'ms'].map((c) => h('th', { key: c }, c)))),
        h(
          'tbody',
          null,
          log.map((e) =>
            h(
              'tr',
              { key: e.seq, className: e.status >= 200 && e.status < 300 ? '' : 'bad' },
              h('td', null, time(e.at)),
              h('td', null, `${e.method} ${e.path}`),
              h('td', null, e.status === 0 ? e.code : `${e.status}${e.code ? ` ${e.code}` : ''}`),
              h('td', null, e.ms),
            ),
          ),
        ),
      ),
    ),
  );
}
