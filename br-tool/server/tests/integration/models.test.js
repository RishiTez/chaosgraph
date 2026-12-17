import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { loadConfig } from '../../src/config/env.js';
import { startServer } from '../../src/server.js';
import { Experiment, Sample, GraphSnapshot } from '../../src/models/index.js';

const MONGO_URI = process.env.MONGO_URI;
if (!MONGO_URI) throw new Error('MONGO_URI must be set to run integration tests (local Mongo or Atlas)');

const serverFile = fileURLToPath(new URL('../../src/server.js', import.meta.url));
let app;

before(async () => {
  app = await startServer(loadConfig({ NODE_ENV: 'test', PORT: '0', MONGO_URI }));
});
after(async () => {
  await Sample.deleteMany({ service: 'models-test' });
  await GraphSnapshot.deleteMany({ 'edges.from': 'models-test' });
  await app.close();
});

test('server starts and answers /api/health with Mongo connected', async () => {
  const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(mongoose.connection.readyState, 1);
});

test('saves and reads a Sample', async () => {
  const exp = await Experiment.create({ target: 'db', faultType: 'kill' });
  const t = new Date();
  await Sample.create({ experimentId: exp._id, phase: 'BASELINE', service: 'models-test', t, state: 'HEALTHY', errorRate: 0.1, p95Ms: 12 });
  const got = await Sample.findOne({ experimentId: exp._id }).lean();
  assert.equal(got.service, 'models-test');
  assert.equal(got.state, 'HEALTHY');
  assert.equal(got.t.getTime(), t.getTime());
  await Experiment.deleteOne({ _id: exp._id });
});

test('Sample has an index on {experimentId, t}', async () => {
  const keys = Sample.schema.indexes().map(([k]) => k);
  assert.ok(keys.some((k) => Object.keys(k).join() === 'experimentId,t'));
});

test('saves and reads a GraphSnapshot with an observed edge', async () => {
  await GraphSnapshot.create({ edges: [{ from: 'models-test', to: 'db', type: 'hard', source: 'observed' }] });
  const got = await GraphSnapshot.findOne({ 'edges.from': 'models-test' }).lean();
  assert.equal(got.edges[0].source, 'observed');
  assert.ok(got.createdAt instanceof Date);
});

test('GraphSnapshot rejects an unknown edge source', async () => {
  await assert.rejects(GraphSnapshot.create({ edges: [{ from: 'a', to: 'b', type: 'hard', source: 'guess' }] }), /source/);
});

test('exactly the three models are registered', () => {
  assert.deepEqual(mongoose.modelNames().sort(), ['Experiment', 'GraphSnapshot', 'Sample']);
});

test('missing MONGO_URI stops startup with a clear message', async () => {
  await assert.rejects(startServer(loadConfig({ NODE_ENV: 'test', PORT: '0' })), /MONGO_URI is not set/);
  const env = { ...process.env, NODE_ENV: 'test', PORT: '0' };
  delete env.MONGO_URI;
  const r = spawnSync(process.execPath, [serverFile], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /MONGO_URI is not set/);
});
