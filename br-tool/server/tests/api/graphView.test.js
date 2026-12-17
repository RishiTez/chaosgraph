import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
globalThis.React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Graph, STATE_COLORS, UNKNOWN_COLOR } = await import(
  pathToFileURL(fileURLToPath(new URL('../../../client/src/components/Graph.js', import.meta.url))).href
);

const servicesDir = fileURLToPath(new URL('../../../../services/', import.meta.url));
const manifests = readdirSync(servicesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => path.join(servicesDir, d.name, 'manifest.json'))
  .flatMap((p) => {
    try {
      return [JSON.parse(readFileSync(p, 'utf8'))];
    } catch {
      return [];
    }
  });

const nodes = manifests.map((m) => m.name);
// What /graph returns: edges arrive once per source, so duplicates are expected.
const edges = manifests.flatMap((m) =>
  m.dependsOn.flatMap((d) => [
    { from: m.name, to: d.service, type: d.type, source: 'manifest' },
    { from: m.name, to: d.service, type: d.type, source: 'code' },
  ]),
);

const render = (props) => renderToStaticMarkup(globalThis.React.createElement(Graph, props));
const attr = (tag, name) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];
const tags = (html, cls) => html.match(new RegExp(`<(?:line|g)[^>]*class="${cls}[^"]*"[^>]*>`, 'g')) ?? [];

test('there are 8 manifests to check against', () => {
  assert.equal(manifests.length, 8);
});

test('edges: hard solid, soft dashed, one per from->to, arrow at dependency', () => {
  const html = render({ nodes, edges, states: {} });
  const lines = tags(html, 'edge');
  const expected = manifests.flatMap((m) => m.dependsOn.map((d) => ({ from: m.name, to: d.service, type: d.type })));
  assert.equal(lines.length, expected.length);
  for (const e of expected) {
    const line = lines.find((l) => attr(l, 'data-from') === e.from && attr(l, 'data-to') === e.to);
    assert.ok(line, `${e.from}->${e.to} drawn`);
    assert.equal(attr(line, 'data-type'), e.type);
    if (e.type === 'soft') assert.match(line, /stroke-dasharray="[^"]+"/);
    else assert.doesNotMatch(line, /stroke-dasharray/);
    assert.match(line, /marker-end="url\(#arrow\)"/);
  }
});

test('node colours come from the states prop', () => {
  const states = { gateway: 'DEGRADED', browse: 'DEGRADED', db: 'DOWN', admin: 'DOWN', cart: 'HEALTHY' };
  const html = render({ nodes, edges, states });
  const groups = html.split('<g ').slice(1);
  for (const n of nodes) {
    const g = groups.find((x) => x.includes(`data-service="${n}"`));
    assert.ok(g, n);
    const want = STATE_COLORS[states[n]] ?? UNKNOWN_COLOR;
    assert.match(g, new RegExp(`<circle[^>]*fill="${want}"`), n);
  }
});

test('renders from the edges it is given, not a hard-coded list', () => {
  const custom = [
    { from: 'gateway', to: 'db', type: 'hard', source: 'code' },
    { from: 'cache', to: 'recommender', type: 'soft', source: 'code' },
  ];
  const html = render({ nodes, edges: custom, states: {} });
  const lines = tags(html, 'edge');
  assert.equal(lines.length, 2);
  assert.deepEqual(
    lines.map((l) => `${attr(l, 'data-from')}->${attr(l, 'data-to')}:${attr(l, 'data-type')}`).sort(),
    ['cache->recommender:soft', 'gateway->db:hard'],
  );
  assert.equal(tags(render({ nodes, edges: [], states: {} }), 'edge').length, 0);
});
