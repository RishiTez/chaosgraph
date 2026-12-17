// Pure presentational service graph. Props: {nodes, edges, states}. No fetching, no state.
// Edge convention: from -> to means "from depends on to"; the arrow points at the dependency.
const h = (...args) => globalThis.React.createElement(...args);

export const STATE_COLORS = Object.freeze({
  HEALTHY: '#2e9e5b',
  DEGRADED: '#e0a21a',
  DOWN: '#d64545',
});
export const UNKNOWN_COLOR = '#9aa3ad';

const WIDTH = 640;
const HEIGHT = 440;
const NODE_R = 28;

// Hand-placed layout for the 8-service shop (callers on top, dependencies below).
const POSITIONS = Object.freeze({
  gateway: { x: 320, y: 50 },
  admin: { x: 110, y: 145 },
  browse: { x: 320, y: 145 },
  cart: { x: 530, y: 145 },
  recommender: { x: 190, y: 255 },
  payment: { x: 530, y: 255 },
  cache: { x: 190, y: 345 },
  db: { x: 360, y: 400 },
});

// Nodes outside the known shop go on a row at the bottom-left so they stay visible.
function positionFor(name, extraIndex) {
  return POSITIONS[name] ?? { x: 50 + extraIndex * 70, y: HEIGHT - 20 };
}

// The same edge can arrive once per source (code, manifest, observed). Draw it once;
// the manifest declares hard/soft, so its type wins, then code, then observed.
const SOURCE_RANK = { manifest: 0, code: 1, observed: 2 };
function dedupeEdges(edges) {
  const byKey = new Map();
  for (const e of edges) {
    const key = `${e.from}->${e.to}`;
    const cur = byKey.get(key);
    const rank = SOURCE_RANK[e.source] ?? 3;
    if (!cur || rank < cur.rank) byKey.set(key, { ...e, rank });
  }
  return [...byKey.values()];
}

// Shorten the segment so the arrow tip stops at the circle border.
function trim(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  return { x1: a.x + ux * NODE_R, y1: a.y + uy * NODE_R, x2: b.x - ux * (NODE_R + 2), y2: b.y - uy * (NODE_R + 2) };
}

export function Graph({ nodes, edges, states }) {
  const nodeList = nodes ?? [];
  const stateMap = states ?? {};
  const extras = nodeList.filter((n) => !POSITIONS[n]);
  const pos = {};
  for (const n of nodeList) pos[n] = positionFor(n, Math.max(0, extras.indexOf(n)));

  const drawn = dedupeEdges(edges ?? []).filter((e) => pos[e.from] && pos[e.to]);

  const edgeEls = drawn.map((e) => {
    const t = trim(pos[e.from], pos[e.to]);
    return h('line', {
      key: `e:${e.from}->${e.to}`,
      className: `edge edge-${e.type}`,
      'data-from': e.from,
      'data-to': e.to,
      'data-type': e.type,
      x1: t.x1,
      y1: t.y1,
      x2: t.x2,
      y2: t.y2,
      stroke: '#4b5563',
      strokeWidth: 2,
      strokeDasharray: e.type === 'soft' ? '6 4' : undefined,
      markerEnd: 'url(#arrow)',
    });
  });

  const nodeEls = nodeList.map((n) => {
    const state = stateMap[n];
    const fill = STATE_COLORS[state] ?? UNKNOWN_COLOR;
    return h(
      'g',
      { key: `n:${n}`, className: 'node', 'data-service': n, 'data-state': state ?? 'UNKNOWN' },
      h('circle', { cx: pos[n].x, cy: pos[n].y, r: NODE_R, fill, stroke: '#1f2937', strokeWidth: 2 }),
      h(
        'text',
        { x: pos[n].x, y: pos[n].y + 4, textAnchor: 'middle', fontSize: 11, fill: '#fff', fontWeight: 600 },
        n,
      ),
    );
  });

  return h(
    'svg',
    {
      className: 'graph',
      viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
      width: '100%',
      role: 'img',
      'aria-label': 'Service dependency graph',
    },
    h(
      'defs',
      null,
      h(
        'marker',
        { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
        h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#4b5563' }),
      ),
    ),
    edgeEls,
    nodeEls,
  );
}
