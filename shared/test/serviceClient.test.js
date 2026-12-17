import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ServiceCallError,
  CALL_TIMEOUT_MS,
  createManifestPortResolver,
  createServiceClient,
} from '@chaosgraph/shared/serviceClient.js';

// Two throwaway stub servers. The real shop is never started.
const pendingTimers = new Set();

function makeStub(name) {
  return http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ from: name }));
    } else if (req.url === '/slow') {
      const t = setTimeout(() => {
        pendingTimers.delete(t);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ from: name, slow: true }));
      }, 2000);
      pendingTimers.add(t);
    } else if (req.url === '/e500') {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: 'boom' }));
    } else if (req.url === '/e404') {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'nope' }));
    } else if (req.url === '/badjson') {
      res.end('this is not json');
    } else if (req.url === '/echo') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            method: req.method,
            xTest: req.headers['x-test'],
            contentType: req.headers['content-type'],
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      });
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

async function closedPort() {
  const s = http.createServer();
  const port = await listen(s);
  await closeServer(s);
  return port;
}

function fakeClock(start = 0) {
  let t = start;
  return { now: () => t, advance: (d) => (t += d) };
}

let stubA;
let stubB;
const ports = {};

before(async () => {
  stubA = makeStub('A');
  stubB = makeStub('B');
  ports.alpha = await listen(stubA);
  ports.beta = await listen(stubB);
  ports.dead = await closedPort();
});

after(async () => {
  for (const t of pendingTimers) clearTimeout(t);
  pendingTimers.clear();
  await closeServer(stubA);
  await closeServer(stubB);
});

function newClient(extra = {}) {
  return createServiceClient({
    resolvePort: (name) => {
      if (!(name in ports)) throw new Error(`no stub for ${name}`);
      return ports[name];
    },
    ...extra,
  });
}

async function catchError(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.fail('expected the call to throw');
}

test('CALL_TIMEOUT_MS is 1 second', () => {
  assert.equal(CALL_TIMEOUT_MS, 1000);
});

test('1. a port nothing listens on throws connection-refused at once and is recorded', async () => {
  const client = newClient();
  const started = performance.now();
  const err = await catchError(client.callService('dead', '/ok'));
  const elapsed = performance.now() - started;

  assert.ok(err instanceof ServiceCallError);
  assert.equal(err.kind, 'connection-refused');
  assert.equal(err.service, 'dead');
  assert.ok(elapsed < 500, `took ${elapsed} ms`);

  const stats = client.dependencyStats().dead;
  assert.equal(stats.count, 1);
  assert.equal(stats.errorRate, 1);
  assert.equal(stats.ok, false);
});

test('2. a stub that sleeps 2 s throws timeout after about 1 s and is recorded', async () => {
  const client = newClient();
  const started = performance.now();
  const err = await catchError(client.callService('alpha', '/slow'));
  const elapsed = performance.now() - started;

  assert.ok(err instanceof ServiceCallError);
  assert.equal(err.kind, 'timeout');
  assert.ok(elapsed >= 900 && elapsed <= 1500, `took ${elapsed} ms`);

  const stats = client.dependencyStats().alpha;
  assert.equal(stats.count, 1);
  assert.equal(stats.errorRate, 1);
});

test('3. a success returns the parsed JSON and is recorded', async () => {
  const client = newClient();
  const body = await client.callService('alpha', '/ok');
  assert.deepEqual(body, { from: 'A' });

  const stats = client.dependencyStats().alpha;
  assert.equal(stats.count, 1);
  assert.equal(stats.errorRate, 0);
  assert.equal(stats.ok, true);
  assert.equal(typeof stats.p95Ms, 'number');
});

test('4. each dependency has its own stats and every call is counted', async () => {
  const client = newClient();
  await client.callService('alpha', '/ok');
  await client.callService('alpha', '/ok');
  await client.callService('beta', '/ok');
  await catchError(client.callService('beta', '/e500'));
  await catchError(client.callService('dead', '/ok'));

  const stats = client.dependencyStats();
  assert.deepEqual(Object.keys(stats).sort(), ['alpha', 'beta', 'dead']);
  assert.equal(stats.alpha.count, 2);
  assert.equal(stats.alpha.errorRate, 0);
  assert.equal(stats.beta.count, 2);
  assert.equal(stats.beta.errorRate, 0.5);
  assert.equal(stats.dead.count, 1);
  assert.equal(stats.dead.errorRate, 1);
});

test('5. HTTP 500 and 404 throw kind http with the status and are recorded as failures', async () => {
  const client = newClient();
  const e500 = await catchError(client.callService('alpha', '/e500'));
  assert.equal(e500.kind, 'http');
  assert.equal(e500.status, 500);
  const e404 = await catchError(client.callService('alpha', '/e404'));
  assert.equal(e404.kind, 'http');
  assert.equal(e404.status, 404);

  const stats = client.dependencyStats().alpha;
  assert.equal(stats.count, 2);
  assert.equal(stats.errorRate, 1);
});

test('6. a 200 with a body that is not JSON throws invalid-json and is recorded', async () => {
  const client = newClient();
  const err = await catchError(client.callService('alpha', '/badjson'));
  assert.equal(err.kind, 'invalid-json');
  const stats = client.dependencyStats().alpha;
  assert.equal(stats.count, 1);
  assert.equal(stats.errorRate, 1);
});

test('7. an unknown service throws unknown-service and is not recorded', async () => {
  const client = newClient();
  const err = await catchError(client.callService('ghost', '/ok'));
  assert.ok(err instanceof ServiceCallError);
  assert.equal(err.kind, 'unknown-service');
  assert.equal(err.service, 'ghost');
  assert.deepEqual(client.dependencyStats(), {});
});

test('8. ok flips to false when errorRate reaches DOWN_ERROR_RATE (0.5)', async () => {
  const clock = fakeClock();
  const client = newClient({ now: clock.now });

  await client.callService('alpha', '/ok');
  assert.equal(client.dependencyStats().alpha.ok, true);

  await catchError(client.callService('alpha', '/e500'));
  const stats = client.dependencyStats().alpha;
  assert.equal(stats.errorRate, 0.5);
  assert.equal(stats.ok, false);
});

test('9. stats expire with the 10 s sliding window', async () => {
  const clock = fakeClock();
  const client = newClient({ now: clock.now });
  await catchError(client.callService('alpha', '/e500'));
  assert.equal(client.dependencyStats().alpha.count, 1);

  clock.advance(10_001);
  const stats = client.dependencyStats().alpha;
  assert.equal(stats.count, 0);
  assert.equal(stats.errorRate, 0);
  assert.equal(stats.ok, true);
});

test('10. a bad name, path or opts throws TypeError and records nothing', async () => {
  const client = newClient();
  for (const args of [
    ['', '/ok'],
    [42, '/ok'],
    [undefined, '/ok'],
    ['alpha', 'ok'],
    ['alpha', 7],
    ['alpha', '/ok', 'not-an-object'],
  ]) {
    const err = await catchError(client.callService(...args));
    assert.ok(err instanceof TypeError, `args ${JSON.stringify(args)}`);
  }
  assert.deepEqual(client.dependencyStats(), {});
});

test('11. manifest resolver reads services/<name>/manifest.json, caches it, and rejects bad ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-manifests-'));
  try {
    fs.mkdirSync(path.join(dir, 'payment'));
    fs.writeFileSync(
      path.join(dir, 'payment', 'manifest.json'),
      JSON.stringify({ name: 'payment', port: 4004 }),
    );
    fs.mkdirSync(path.join(dir, 'broken'));
    fs.writeFileSync(path.join(dir, 'broken', 'manifest.json'), '{ not json');
    fs.mkdirSync(path.join(dir, 'noport'));
    fs.writeFileSync(path.join(dir, 'noport', 'manifest.json'), JSON.stringify({ name: 'noport' }));

    const resolve = createManifestPortResolver({ servicesDir: dir });
    assert.equal(resolve('payment'), 4004);

    fs.rmSync(path.join(dir, 'payment'), { recursive: true });
    assert.equal(resolve('payment'), 4004, 'second lookup comes from the cache');

    for (const name of ['missing', 'broken', 'noport']) {
      assert.throws(
        () => resolve(name),
        (e) => e instanceof ServiceCallError && e.kind === 'unknown-service' && e.service === name,
      );
    }
    // A name that tries to leave the services directory is not a service.
    assert.throws(
      () => resolve('../etc'),
      (e) => e instanceof ServiceCallError && e.kind === 'unknown-service',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('12. method, headers and a JSON body reach the stub', async () => {
  const client = newClient();
  const echoed = await client.callService('beta', '/echo', {
    method: 'POST',
    headers: { 'x-test': 'yes' },
    body: { a: 1 },
  });
  assert.equal(echoed.method, 'POST');
  assert.equal(echoed.xTest, 'yes');
  assert.match(echoed.contentType, /application\/json/);
  assert.deepEqual(JSON.parse(echoed.body), { a: 1 });
});
