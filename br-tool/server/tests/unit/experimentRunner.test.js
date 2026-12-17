import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExperimentRunner, PHASES } from '../../src/runner/experimentRunner.js';

const durations = { baseline: 10, hold: 10, recoveryMax: 10 };

function harness({ onPhase, allHealthy, durationsOverride } = {}) {
  const calls = [];
  const phases = [];
  let runner;
  const log = (name) => () => {
    calls.push({ name, phase: runner.getPhase() });
  };
  runner = createExperimentRunner({
    durations: durationsOverride ?? durations,
    recoveryPollMs: 2,
    inject: log('inject'),
    revert: log('revert'),
    startRecording: log('startRecording'),
    stopRecording: log('stopRecording'),
    allHealthy: allHealthy ?? (() => false),
    onPhase: (p) => {
      phases.push(p);
      onPhase?.(p);
    },
  });
  return { runner, calls, phases };
}

const count = (calls, name) => calls.filter((c) => c.name === name).length;

test('walks IDLE > BASELINE > INJECT > HOLD > REVERT > RECOVERY > DONE in order', async () => {
  const { runner, calls, phases } = harness();
  assert.equal(runner.getPhase(), PHASES.IDLE);
  assert.equal(await runner.run(), PHASES.DONE);
  assert.equal(runner.getPhase(), PHASES.DONE);
  assert.deepEqual(phases, ['BASELINE', 'INJECT', 'HOLD', 'REVERT', 'RECOVERY', 'DONE']);
  const at = (n) => calls.find((c) => c.name === n).phase;
  assert.equal(at('startRecording'), PHASES.BASELINE);
  assert.equal(at('inject'), PHASES.INJECT);
  assert.equal(at('revert'), PHASES.REVERT);
  assert.equal(at('stopRecording'), PHASES.RECOVERY);
});

test('an exception during HOLD still calls revert exactly once', async () => {
  const boom = new Error('hold failed');
  const { runner, calls } = harness({
    onPhase: (p) => {
      if (p === PHASES.HOLD) throw boom;
    },
  });
  await assert.rejects(runner.run(), boom);
  assert.equal(count(calls, 'revert'), 1);
  assert.equal(count(calls, 'stopRecording'), 1);
  assert.equal(runner.getPhase(), PHASES.ABORTED);
});

test('abort during HOLD ends ABORTED with revert called once', async () => {
  const { runner, calls } = harness({
    durationsOverride: { baseline: 10, hold: 5000, recoveryMax: 10 },
    onPhase: (p) => {
      if (p === PHASES.HOLD) setTimeout(() => runner.abort(), 5);
    },
  });
  const started = Date.now();
  assert.equal(await runner.run(), PHASES.ABORTED);
  assert.ok(Date.now() - started < 1000, 'abort must interrupt the HOLD sleep');
  assert.equal(runner.getPhase(), PHASES.ABORTED);
  assert.equal(count(calls, 'revert'), 1);
  assert.equal(count(calls, 'stopRecording'), 1);
});

test('abort before INJECT never injects and never reverts', async () => {
  const { runner, calls } = harness({
    durationsOverride: { baseline: 5000, hold: 10, recoveryMax: 10 },
    onPhase: (p) => {
      if (p === PHASES.BASELINE) setTimeout(() => runner.abort(), 5);
    },
  });
  assert.equal(await runner.run(), PHASES.ABORTED);
  assert.equal(count(calls, 'inject'), 0);
  assert.equal(count(calls, 'revert'), 0);
  assert.equal(count(calls, 'stopRecording'), 1);
});

test('RECOVERY ends early when allHealthy flips true', async () => {
  let checks = 0;
  const { runner } = harness({
    durationsOverride: { baseline: 10, hold: 10, recoveryMax: 5000 },
    allHealthy: () => ++checks >= 3,
  });
  const started = Date.now();
  assert.equal(await runner.run(), PHASES.DONE);
  assert.ok(Date.now() - started < 1000, 'must not wait for recoveryMax');
  assert.equal(checks, 3);
});

test('RECOVERY ends at recoveryMax when never healthy', async () => {
  const { runner } = harness({ allHealthy: () => false });
  assert.equal(await runner.run(), PHASES.DONE);
});

test('revert failure still stops recording and surfaces the error', async () => {
  const boom = new Error('revert failed');
  const calls = [];
  const runner = createExperimentRunner({
    durations,
    inject: () => {},
    revert: () => {
      throw boom;
    },
    startRecording: () => {},
    stopRecording: () => calls.push('stop'),
    allHealthy: () => true,
  });
  await assert.rejects(runner.run(), boom);
  assert.deepEqual(calls, ['stop']);
});

test('invalid configuration throws', () => {
  assert.throws(() => createExperimentRunner({}), /durations/);
  assert.throws(
    () => createExperimentRunner({ durations: { baseline: 1, hold: 1, recoveryMax: -1 } }),
    /recoveryMax/,
  );
  assert.throws(() => createExperimentRunner({ durations }), /inject/);
});
