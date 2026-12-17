import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecorder, WINDOW_MS } from '@chaosgraph/shared/health.js';

function fakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    set: (v) => {
      t = v;
    },
    advance: (d) => {
      t += d;
    },
  };
}

test('WINDOW_MS is 10 seconds', () => {
  assert.equal(WINDOW_MS, 10_000);
});

test('10 records with 2 failures give errorRate 0.2', () => {
  const clock = fakeClock();
  const r = createRecorder({ now: clock.now });
  for (let i = 0; i < 8; i++) r.record(true, 10);
  for (let i = 0; i < 2; i++) r.record(false, 10);
  const s = r.stats();
  assert.equal(s.count, 10);
  assert.equal(s.errorRate, 0.2);
});

test('latencies 1..100 ms give nearest-rank p95 of 95', () => {
  const clock = fakeClock();
  const r = createRecorder({ now: clock.now });
  // record out of order to prove stats sorts
  for (let ms = 100; ms >= 1; ms--) r.record(true, ms);
  assert.equal(r.stats().p95Ms, 95);
});

test('entries older than 10 s fall out of stats()', () => {
  const clock = fakeClock();
  const r = createRecorder({ now: clock.now });
  r.record(false, 5);
  clock.set(10_001);
  assert.deepEqual(r.stats(), { count: 0, errorRate: 0, p95Ms: 0 });
});

test('only entries still inside the window are counted', () => {
  const clock = fakeClock();
  const r = createRecorder({ now: clock.now });
  r.record(false, 500); // t=0
  clock.set(6_000);
  r.record(true, 20); // t=6000
  clock.set(10_500);
  const s = r.stats();
  assert.equal(s.count, 1);
  assert.equal(s.errorRate, 0);
  assert.equal(s.p95Ms, 20);
});

test('empty window returns count 0, errorRate 0, p95Ms 0', () => {
  const r = createRecorder({ now: fakeClock().now });
  assert.deepEqual(r.stats(), { count: 0, errorRate: 0, p95Ms: 0 });
});

test('entry exactly 10_000 ms old is kept; 10_001 ms old is dropped', () => {
  const clock = fakeClock();
  const r = createRecorder({ now: clock.now });
  r.record(true, 1);
  clock.set(10_000);
  assert.equal(r.stats().count, 1);
  clock.set(10_001);
  assert.equal(r.stats().count, 0);
});

test('single entry: p95 equals its latency', () => {
  const r = createRecorder({ now: fakeClock().now });
  r.record(true, 42);
  assert.equal(r.stats().p95Ms, 42);
});

test('two recorders do not share state', () => {
  const clock = fakeClock();
  const a = createRecorder({ now: clock.now });
  const b = createRecorder({ now: clock.now });
  a.record(false, 1);
  assert.equal(a.stats().count, 1);
  assert.equal(b.stats().count, 0);
});

test('record rejects invalid arguments', () => {
  const r = createRecorder({ now: fakeClock().now });
  assert.throws(() => r.record('yes', 1), TypeError);
  assert.throws(() => r.record(1, 1), TypeError);
  assert.throws(() => r.record(true, -1), TypeError);
  assert.throws(() => r.record(true, NaN), TypeError);
  assert.throws(() => r.record(true, Infinity), TypeError);
  assert.throws(() => r.record(true, '5'), TypeError);
  assert.throws(() => r.record(true), TypeError);
});

test('createRecorder requires an injected now()', () => {
  assert.throws(() => createRecorder({}), TypeError);
  assert.throws(() => createRecorder(), TypeError);
  assert.throws(() => createRecorder({ now: 5 }), TypeError);
});

// Bug 1: a now() that returns a non-finite or non-number value must not be accepted.
for (const bad of [NaN, undefined, '5', Infinity, null]) {
  test(`now() returning ${String(bad)} makes record() and stats() throw TypeError`, () => {
    const r = createRecorder({ now: () => bad });
    assert.throws(() => r.record(true, 1), TypeError);
    assert.throws(() => r.stats(), TypeError);
  });
}

test('now() turning invalid after valid use throws instead of disabling expiry', () => {
  let value = 0;
  const r = createRecorder({ now: () => value });
  r.record(false, 1);
  value = NaN;
  assert.throws(() => r.stats(), TypeError);
});

// Bug 2: a clock that moves backwards must be rejected.
test('clock moving backwards makes record() throw RangeError', () => {
  const clock = fakeClock(5000);
  const r = createRecorder({ now: clock.now });
  r.record(true, 1);
  clock.set(4000);
  assert.throws(() => r.record(true, 1), RangeError);
});

test('clock moving backwards makes stats() throw RangeError', () => {
  const clock = fakeClock(5000);
  const r = createRecorder({ now: clock.now });
  r.record(true, 1);
  clock.set(4000);
  assert.throws(() => r.stats(), RangeError);
});

test('a clock that stays level is accepted', () => {
  const clock = fakeClock(5000);
  const r = createRecorder({ now: clock.now });
  r.record(true, 1);
  r.record(false, 2);
  assert.equal(r.stats().count, 2);
});

// Bug 3: memory must stay bounded by the window even if stats() is never called.
test('record() alone keeps retained entries bounded by the window', () => {
  const clock = fakeClock();
  const r = createRecorder({ now: clock.now });
  for (let i = 0; i < 30_000; i++) {
    clock.set(i);
    r.record(true, 1);
  }
  // 1 entry per ms, 10 s window: at most 10_001 live entries (ages 0..10_000).
  // Compaction may leave some dead entries in the array; allow up to twice the live set.
  assert.ok(r.size() <= 20_002, `retained ${r.size()} entries`);
  assert.equal(r.stats().count, 10_001);
});
