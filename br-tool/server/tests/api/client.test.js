import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const clientSrc = fileURLToPath(new URL('../../../client/src/', import.meta.url));
const config = loadConfig({ NODE_ENV: 'test', PORT: '0' });
const app = createApp(config, {
  experimentStore: { list: async () => [], get: async () => null, samples: async () => [] },
});

test('serves react and react-dom UMD builds under /vendor', async () => {
  for (const f of ['react.development.js', 'react-dom.development.js']) {
    const res = await request(app).get(`/vendor/${f}`);
    assert.equal(res.status, 200, f);
    assert.match(res.headers['content-type'], /javascript/);
  }
});

test('serves index.html and client modules statically', async () => {
  const page = await request(app).get('/');
  assert.equal(page.status, 200);
  assert.match(page.text, /src="\/src\/main\.js"/);
  assert.equal((await request(app).get('/src/api.js')).status, 200);
});

test('client api helpers surface server errors as ApiError messages', async () => {
  const api = await import(pathToFileURL(path.join(clientSrc, 'api.js')));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    assert.deepEqual(await api.listExperiments({ base }), []);
    await assert.rejects(api.getExperiment('nope', { base }), (e) => e instanceof api.ApiError && e.status === 404);
    await assert.rejects(api.getGraph({ base: 'http://127.0.0.1:1/api' }), (e) => e.status === 0 && /Cannot reach/.test(e.message));
  } finally {
    server.close();
  }
});

test('experiment list renders data and renders errors instead of a blank page', async () => {
  globalThis.React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { ExperimentList } = await import(pathToFileURL(path.join(clientSrc, 'components.js')));
  const h = globalThis.React.createElement;
  const list = renderToStaticMarkup(
    h(ExperimentList, { experiments: [{ _id: '1', target: 'db', faultType: 'kill', intensity: 1, phase: 'DONE', status: 'ok' }] }),
  );
  assert.match(list, /db kill/);
  const err = renderToStaticMarkup(h(ExperimentList, { error: new Error('boom from server') }));
  assert.match(err, /boom from server/);
});

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.git', 'package-lock.json'].includes(name)) continue;
    const p = path.join(dir, name);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}

test('no source file imports vite or uses JSX', () => {
  const files = walk(repoRoot).filter((f) => /\.(js|mjs|cjs|jsx|tsx)$/.test(f) && !f.endsWith('client.test.js'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const rel = path.relative(repoRoot, f);
    assert.ok(!/\.(jsx|tsx)$/.test(f), `JSX file extension: ${rel}`);
    const src = readFileSync(f, 'utf8');
    assert.ok(!/from\s+['"]vite|require\(['"]vite|import\(['"]vite/.test(src), `imports vite: ${rel}`);
    assert.ok(!/(return|\(|=|=>)\s*<[A-Za-z][\w.]*(\s[^<>]*)?\/?>/.test(src.replace(/`[^`]*`|'[^'\n]*'|"[^"\n]*"/g, '""')), `JSX in ${rel}`);
  }
});
