// Phase machine for one chaos experiment. No I/O: every side effect is injected.
// IDLE > BASELINE > INJECT > HOLD > REVERT > RECOVERY > DONE, or ABORTED from any phase.

export const PHASES = Object.freeze({
  IDLE: 'IDLE',
  BASELINE: 'BASELINE',
  INJECT: 'INJECT',
  HOLD: 'HOLD',
  REVERT: 'REVERT',
  RECOVERY: 'RECOVERY',
  DONE: 'DONE',
  ABORTED: 'ABORTED',
});

const REQUIRED_FUNCTIONS = ['inject', 'revert', 'startRecording', 'stopRecording', 'allHealthy'];
const REQUIRED_DURATIONS = ['baseline', 'hold', 'recoveryMax'];

class AbortSignal extends Error {
  constructor() {
    super('experiment aborted');
    this.name = 'AbortSignal';
  }
}

function requireNonNegativeInt(value, label) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer, got ${value}`);
  }
}

// durations: {baseline, hold, recoveryMax} in ms (shape of config.phaseDurationsMs).
// recoveryPollMs: how often RECOVERY re-checks allHealthy().
// onPhase(phase): optional observer called on every phase entry (e.g. to persist it).
export function createExperimentRunner({ durations, recoveryPollMs = 1000, onPhase, ...fns } = {}) {
  if (onPhase !== undefined && typeof onPhase !== 'function') {
    throw new TypeError('onPhase must be a function when given');
  }
  if (!durations) throw new TypeError('durations is required');
  for (const k of REQUIRED_DURATIONS) requireNonNegativeInt(durations[k], `durations.${k}`);
  requireNonNegativeInt(recoveryPollMs, 'recoveryPollMs');
  for (const k of REQUIRED_FUNCTIONS) {
    if (typeof fns[k] !== 'function') throw new TypeError(`${k} must be a function`);
  }

  let phase = PHASES.IDLE;
  let started = false;
  let aborted = false;
  let wake = null; // resolves the sleep currently in progress

  // Sleep that ends early on abort().
  function sleep(ms) {
    if (aborted) return Promise.reject(new AbortSignal());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = null;
        reject(new AbortSignal());
      };
    });
  }

  function setPhase(next) {
    phase = next;
    onPhase?.(next);
  }

  function checkAborted() {
    if (aborted) throw new AbortSignal();
  }

  async function run() {
    if (started) throw new Error('run() may only be called once per runner');
    started = true;

    let injectAttempted = false;
    let recordingStarted = false;
    let failure = null;

    try {
      setPhase(PHASES.BASELINE);
      await fns.startRecording();
      recordingStarted = true;
      await sleep(durations.baseline);

      setPhase(PHASES.INJECT);
      checkAborted();
      injectAttempted = true;
      await fns.inject();

      setPhase(PHASES.HOLD);
      await sleep(durations.hold);
    } catch (err) {
      failure = err;
    }

    // REVERT always runs once a fault may be active, whatever happened above.
    let revertError = null;
    if (injectAttempted) {
      try {
        if (failure === null) setPhase(PHASES.REVERT);
        await fns.revert();
      } catch (err) {
        revertError = err;
      }
    }

    if (failure === null && revertError === null) {
      try {
        setPhase(PHASES.RECOVERY);
        const deadline = Date.now() + durations.recoveryMax;
        while (!(await fns.allHealthy())) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await sleep(Math.min(recoveryPollMs, remaining));
        }
      } catch (err) {
        failure = err;
      }
    }

    if (recordingStarted) {
      try {
        await fns.stopRecording();
      } catch (err) {
        failure ??= err;
      }
    }

    const error = failure ?? revertError;
    if (error === null) {
      setPhase(PHASES.DONE);
      return PHASES.DONE;
    }
    phase = PHASES.ABORTED;
    try {
      onPhase?.(PHASES.ABORTED);
    } catch {
      // observer failure must not mask the original outcome
    }
    if (error instanceof AbortSignal) return PHASES.ABORTED;
    throw error;
  }

  function abort() {
    if (phase === PHASES.DONE || phase === PHASES.ABORTED) return;
    aborted = true;
    if (wake) wake();
  }

  return { run, abort, getPhase: () => phase };
}
