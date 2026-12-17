import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startShop } from '../../../../scripts/shop.js';
import { createLoadGenerator } from '../../src/runner/loadGenerator.js';

const servicesDir = path.resolve(fileURLToPath(import.meta.url), '../../../../../services');
const SERVICES = ['gateway', 'admin', 'browse', 'cart', 'payment', 'recommender', 'cache', 'db'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shop;

before(async () => {
  shop = await startShop({ log: () => {} });
});
after(async () => {
  await shop?.stop();
});

// The 12 edges come from the manifests, so the test cannot drift from the shop.
function manifestEdges() {
  return SERVICES.flatMap((name) => {
    const m = JSON.parse(readFileSync(path.join(servicesDir, name, 'manifest.json'), 'utf8'));
    return m.dependsOn.map((e) => `${name}->${e.service}`);
  });
}

test('at 20 rps every service sees traffic and all 12 edges appear in some deps map within 10 s', async () => {
  const edges = manifestEdges();
  assert.equal(edges.length, 12);

  const gen = createLoadGenerator({ baseUrl: `http://127.0.0.1:${shop.ports.gateway}`, rate: 20 });
  gen.start();
  try {
    await sleep(4000);
  } finally {
    await gen.stop();
  }

  // /health has no raw count; a service with no requests in its window reports p95Ms 0,
  // so p95Ms > 0 proves a non-zero count. The window is 10 s, so read right after stopping.
  const health = {};
  for (const name of SERVICES) health[name] = await (await fetch(`http://127.0.0.1:${shop.ports[name]}/health`)).json();
  for (const name of SERVICES) assert.ok(health[name].p95Ms > 0, `${name} saw no requests: ${JSON.stringify(health[name])}`);
  for (const edge of edges) {
    const [from, to] = edge.split('->');
    assert.ok(to in health[from].deps, `edge ${edge} missing from deps: ${JSON.stringify(health[from].deps)}`);
  }
  assert.ok(gen.stats().requests >= 80, `expected ~80+ requests, got ${gen.stats().requests}`);
});

test('setRate changes the offered rate and is open-loop (does not wait for responses)', async () => {
  let calls = 0;
  const never = () => {
    calls++;
    return new Promise(() => {}); // responses never arrive
  };
  const gen = createLoadGenerator({ baseUrl: 'http://127.0.0.1:1', rate: 10, fetchFn: never });
  gen.start();
  await sleep(1000);
  const slow = calls;
  gen.setRate(40);
  assert.equal(gen.getRate(), 40);
  const before40 = calls;
  await sleep(1000);
  const fast = calls - before40;
  // stop() must not hang on never-resolving flows in this fake; do not await it.
  void gen.stop();
  assert.ok(slow >= 7 && slow <= 13, `10/s for 1 s sent ${slow}`);
  assert.ok(fast >= 30 && fast <= 50, `40/s for 1 s sent ${fast}`);
  assert.ok(fast > slow * 2);
});

test('rejects invalid input', () => {
  assert.throws(() => createLoadGenerator({ baseUrl: 'nope' }), TypeError);
  assert.throws(() => createLoadGenerator({ baseUrl: 'http://x', rate: -1 }), TypeError);
  const gen = createLoadGenerator({ baseUrl: 'http://x' });
  assert.throws(() => gen.setRate(Number.NaN), TypeError);
});
