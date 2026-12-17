const TICK_MS = 25;
const DEFAULT_RATE = 5;
const DEFAULT_TIMEOUT_MS = 5000;
const FLOWS = ['browse', 'cart', 'pay', 'admin'];

function fail(message) {
  throw new TypeError(`loadGenerator: ${message}`);
}

function checkRate(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) fail('rate must be a finite number >= 0');
}

/**
 * Load generator (AGENTS.md 3.2): plays the synthetic shop flows through the gateway so every edge
 * carries traffic for the whole run.
 *
 * Open-loop: a timer fires new flows at `rate` per second whether or not earlier ones have finished,
 * so a slow or dead shop does not slow the generator down (an overload fault sees the full offered load).
 * In-flight flows are bounded by rate * timeoutMs because every request has a timeout.
 *
 * One flow start = one tick slot, cycling browse -> cart -> pay -> admin:
 *   browse: GET  /browse/products          (gateway -> browse -> db, recommender, cache)
 *   cart:   POST /cart/add                 (gateway -> cart -> db)
 *   pay:    POST /cart/add then /cart/checkout on a fresh cart (cart -> payment -> db), so checkout is never empty
 *   admin:  GET  /admin/stats              (gateway -> admin -> db)
 * Rate counts flow starts per second; the pay flow sends two requests.
 * Request failures are counted, never thrown: faults are expected while this runs.
 *
 * In:  baseUrl (gateway, e.g. http://127.0.0.1:4000), rate (default 5).
 *      Optional: fetchFn, now, timeoutMs, productId (default 'p1').
 * Out: {start(), stop(), setRate(n), getRate(), stats()}. stop() resolves after in-flight flows settle.
 */
export function createLoadGenerator({
  baseUrl,
  rate = DEFAULT_RATE,
  fetchFn = fetch,
  now = Date.now,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  productId = 'p1',
} = {}) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) fail('baseUrl must be an http(s) URL');
  checkRate(rate);
  if (typeof fetchFn !== 'function') fail('fetchFn must be a function');
  if (typeof now !== 'function') fail('now must be a function');
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) fail('timeoutMs must be a positive integer');
  const base = baseUrl.replace(/\/+$/, '');

  let timer = null;
  let lastTick = 0;
  let owed = 0; // fractional flows carried between ticks
  let slot = 0;
  let cartSeq = 0;
  const inFlight = new Set();
  const counts = { started: 0, requests: 0, failures: 0 };

  async function send(method, path, body) {
    counts.requests++;
    try {
      const res = await fetchFn(`${base}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      await res.arrayBuffer(); // drain so the socket is released
      if (res.status >= 500) counts.failures++;
      return res.ok;
    } catch {
      counts.failures++;
      return false;
    }
  }

  async function runFlow(name) {
    if (name === 'browse') return send('GET', '/browse/products');
    if (name === 'admin') return send('GET', '/admin/stats');
    const cartId = `lg-${++cartSeq}`;
    const added = await send('POST', '/cart/add', { cartId, productId, qty: 1 });
    if (name === 'cart') return added;
    if (!added) return false; // no point checking out an empty cart; the failed add already counted
    return send('POST', '/cart/checkout', { cartId });
  }

  function launch() {
    const name = FLOWS[slot++ % FLOWS.length];
    counts.started++;
    const p = runFlow(name).finally(() => inFlight.delete(p));
    inFlight.add(p);
  }

  function tick() {
    const t = now();
    owed += ((t - lastTick) / 1000) * rate;
    lastTick = t;
    while (owed >= 1) {
      owed -= 1;
      launch();
    }
  }

  return {
    start() {
      if (timer) fail('already started');
      lastTick = now();
      owed = 0;
      timer = setInterval(tick, TICK_MS);
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      await Promise.all([...inFlight]);
    },
    /** Takes effect on the next tick; flows already owed at the old rate are kept. */
    setRate(n) {
      checkRate(n);
      rate = n;
    },
    getRate: () => rate,
    stats: () => ({ ...counts, inFlight: inFlight.size }),
  };
}
