import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findCycles } from '../../src/core/findCycles.js';
import { cyclicGraph } from '../fixtures/graphs.js';

const require = createRequire(import.meta.url);
globalThis.React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const clientUrl = (p) => pathToFileURL(fileURLToPath(new URL(`../../../client/src/${p}`, import.meta.url))).href;
const P = await import(clientUrl('components/Panels.js'));
const h = globalThis.React.createElement;

const services = ['gateway', 'browse', 'recommender', 'cache', 'db'];
const at = (sec, phase, over = {}) =>
  services.map((service) => ({ service, phase, t: new Date(1_000_000 + sec * 1000).toISOString(), state: over[service] ?? 'HEALTHY' }));
const bad = { cache: 'DOWN', recommender: 'DOWN', browse: 'DEGRADED' };
const samples = [
  ...at(0, 'BASELINE'), ...at(1, 'INJECT'), ...at(2, 'HOLD', bad), ...at(3, 'HOLD', bad),
  ...at(4, 'REVERT', bad), ...at(5, 'RECOVERY', { recommender: 'DOWN' }), ...at(7, 'RECOVERY'),
].reverse();

test('time metrics: impact after INJECT, recovery from REVERT', () => {
  const m = P.resilienceMetrics(samples);
  assert.deepEqual(m.affected, ['browse', 'cache', 'recommender']);
  assert.equal(m.timeToImpactSec, 1);
  assert.equal(m.timeToRecoverSec, 3);
  assert.deepEqual(P.resilienceMetrics([]), { affected: [], timeToImpactSec: null, timeToRecoverSec: null });
});

test('cache run: predicted and observed render side by side, differences highlighted', () => {
  const experiment = { target: 'cache', predicted: ['cache', 'recommender', 'browse'], observed: ['cache', 'recommender', 'gateway'], samples };
  const html = renderToStaticMarkup(h(P.ResiliencePanel, { experiment }));
  assert.match(html, /<th>Predicted<\/th><th>Observed<\/th>/);
  assert.match(html, /data-service="cache" data-match="true"/);
  assert.match(html, /data-service="browse" data-match="false"[^>]*>.*?<td>yes<\/td><td>no<\/td>/);
  assert.match(html, /data-service="gateway" data-match="false"[^>]*>.*?<td>no<\/td><td>yes<\/td>/);
  assert.match(html, /2 mismatch\(es\): browse, gateway/);
  assert.match(html, /time-to-impact">1s/);
});

test('a perfect prediction reports no mismatch', () => {
  const html = renderToStaticMarkup(h(P.ResiliencePanel, { experiment: { predicted: ['cache'], observed: ['cache'], samples: [] } }));
  assert.match(html, /Prediction matched observation/);
  assert.match(html, /time-to-recover">n\/a/);
});

test('the cyclic demo shows the cycle path', () => {
  const cycles = findCycles(cyclicGraph);
  const html = renderToStaticMarkup(h(P.CyclePanel, { cycles }));
  assert.match(html, /data-severity="error"/);
  assert.match(html, /(recommender -&gt; cache -&gt; recommender|cache -&gt; recommender -&gt; cache)/);
});

test('drift panel lists each kind; analyze button is wired', () => {
  const drift = [{ kind: 'undeclared', from: 'a', to: 'b' }, { kind: 'stale', from: 'c', to: 'd' },
    { kind: 'type-mismatch', from: 'e', to: 'f', declared: 'soft', observed: 'hard' }];
  const html = renderToStaticMarkup(h(P.AnalysisPanels, { snapshot: { cycles: [], drift } }));
  assert.match(html, /a -&gt; b: in code, not in manifest/);
  assert.match(html, /c -&gt; d: in manifest, not in code/);
  assert.match(html, /declared soft, observed hard/);
  assert.match(html, /name="analyze"/);
  assert.match(html, /No cycles/);
});
