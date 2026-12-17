import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { startShop } from '../../../../scripts/shop.js';
import { Experiment, Sample } from '../../src/models/index.js';
import { createHealthPoller, loadTargets } from '../../src/runner/healthPoller.js';

const MONGO_URI = process.env.MONGO_URI;
if (!MONGO_URI) throw new Error('MONGO_URI must be set to run integration tests (local Mongo or Atlas)');

const servicesDir = path.resolve(fileURLToPath(import.meta.url), '../../../../../services');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shop;
const experimentIds = [];

before(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  shop = await startShop({ log: () => {} });
});
after(async () => {
  await Sample.deleteMany({ experimentId: { $in: experimentIds } });
  await Experiment.deleteMany({ _id: { $in: experimentIds } });
  await shop.stop();
  await mongoose.disconnect();
});

async function newExperiment() {
  const exp = await Experiment.create({ target: 'db', faultType: 'kill' });
  experimentIds.push(exp._id);
  return exp._id;
}

test('10 s of polling the running shop stores about 80 Samples', async () => {
  const experimentId = await newExperiment();
  const poller = createHealthPoller({ experimentId, getPhase: () => 'BASELINE', targets: loadTargets(servicesDir) });
  poller.start();
  await sleep(10_000);
  await poller.stop();
  const samples = await Sample.find({ experimentId }).lean();
  assert.ok(samples.length >= 72 && samples.length <= 88, `expected about 80, got ${samples.length}`);
  assert.equal(new Set(samples.map((s) => s.service)).size, 8);
  assert.ok(samples.every((s) => s.phase === 'BASELINE'));
  assert.ok(samples.every((s) => s.state === 'HEALTHY'), 'an idle shop is HEALTHY');
});

test('a killed service shows DOWN within 2 samples, tagged with the phase the caller supplies', async () => {
  const experimentId = await newExperiment();
  let phase = 'BASELINE';
  const poller = createHealthPoller({ experimentId, getPhase: () => phase, targets: loadTargets(servicesDir) });
  poller.start();
  await sleep(2200);
  const killedAt = new Date();
  phase = 'HOLD';
  const res = await fetch(`http://127.0.0.1:${shop.ports.cache}/chaos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'kill', ttlSec: 5 }),
  });
  assert.equal(res.status, 200);
  await sleep(2500);
  await poller.stop();
  await fetch(`http://127.0.0.1:${shop.ports.cache}/chaos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});

  const cache = await Sample.find({ experimentId, service: 'cache', t: { $gte: killedAt } }).sort({ t: 1 }).lean();
  const firstDown = cache.findIndex((s) => s.state === 'DOWN');
  assert.ok(firstDown >= 0 && firstDown < 2, `DOWN should appear within 2 samples, first at index ${firstDown}`);
  assert.ok(cache.every((s) => s.phase === 'HOLD'));
});

test('a slow service does not delay the others', async () => {
  const experimentId = await newExperiment();
  const slow = http.createServer(() => {}); // accepts and never answers
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const targets = loadTargets(servicesDir);
  targets.find((t) => t.name === 'payment').port = slow.address().port;
  const inserted = [];
  const poller = createHealthPoller({
    experimentId,
    getPhase: () => 'BASELINE',
    targets,
    insertMany: async (docs) => inserted.push({ at: Date.now(), docs }),
  });
  poller.start();
  await sleep(3500);
  await poller.stop();
  slow.closeAllConnections();
  slow.close();

  // Ticks keep their 1 s cadence even though one probe hangs until its timeout.
  assert.ok(inserted.length >= 3, `expected >= 3 batches, got ${inserted.length}`);
  for (const b of inserted) {
    const byName = Object.fromEntries(b.docs.map((d) => [d.service, d]));
    assert.equal(byName.payment.state, 'DOWN');
    assert.equal(byName.db.state, 'HEALTHY');
    assert.equal(byName.cache.state, 'HEALTHY');
  }
  const gaps = inserted.slice(1).map((b, i) => b.at - inserted[i].at);
  assert.ok(gaps.every((g) => g < 1300), `batch gaps drifted: ${gaps}`);
  // The hung service is cut off by the timeout, not waited on.
  assert.ok(inserted[0].at - inserted[0].docs[0].t.getTime() < 1000);
});
