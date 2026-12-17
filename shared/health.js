// Sliding-window recorder (AGENTS.md 3.1). Every health number comes out of one of these.
// No Express, no I/O, no clock reads: the caller injects now().

// Window length in milliseconds. Not a classification threshold, so it is not in thresholds.js.
export const WINDOW_MS = 10_000;

const P95 = 0.95;

/**
 * Create an independent recorder (one for inbound requests, one per dependency).
 * now() must return a finite number of milliseconds and must never go backwards;
 * anything else throws (TypeError for a bad value, RangeError for a backwards step).
 * @param {{ now: () => number, windowMs?: number }} options
 * @returns {{
 *   record: (ok: boolean, ms: number) => void,
 *   stats: () => { count: number, errorRate: number, p95Ms: number },
 *   size: () => number,
 * }}
 */
export function createRecorder({ now, windowMs = WINDOW_MS } = {}) {
  if (typeof now !== 'function') {
    throw new TypeError('createRecorder requires now: () => number');
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new TypeError('windowMs must be a positive finite number');
  }

  // Entries are in time order because readNow() rejects a backwards clock, so entries before
  // `head` are exactly the expired ones and pruning only has to advance `head`.
  let entries = [];
  let head = 0;
  let lastNow = -Infinity;

  function readNow() {
    const t = now();
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new TypeError(`now() must return a finite number, got ${String(t)}`);
    }
    if (t < lastNow) {
      throw new RangeError(`now() went backwards: ${t} after ${lastNow}`);
    }
    lastNow = t;
    return t;
  }

  // Drop entries strictly older than the window (an entry exactly windowMs old is kept).
  function prune(t) {
    const cutoff = t - windowMs;
    while (head < entries.length && entries[head].t < cutoff) head++;
    // Compact once the dead prefix is at least half the array, so memory stays within a
    // small multiple of the live window without copying the array on every call.
    if (head > 0 && head >= entries.length / 2) {
      entries = entries.slice(head);
      head = 0;
    }
  }

  function record(ok, ms) {
    if (typeof ok !== 'boolean') {
      throw new TypeError('record: ok must be a boolean');
    }
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      throw new TypeError('record: ms must be a finite number >= 0');
    }
    const t = readNow();
    prune(t);
    entries.push({ t, ok, ms });
  }

  function stats() {
    prune(readNow());

    const count = entries.length - head;
    if (count === 0) return { count: 0, errorRate: 0, p95Ms: 0 };

    let failures = 0;
    const latencies = [];
    for (let i = head; i < entries.length; i++) {
      if (!entries[i].ok) failures++;
      latencies.push(entries[i].ms);
    }

    // Nearest-rank percentile: always returns a latency that actually occurred.
    latencies.sort((a, b) => a - b);
    const p95Ms = latencies[Math.ceil(P95 * count) - 1];

    return { count, errorRate: failures / count, p95Ms };
  }

  // Entries currently held in memory (live plus not-yet-compacted expired), without pruning.
  function size() {
    return entries.length;
  }

  return { record, stats, size };
}
