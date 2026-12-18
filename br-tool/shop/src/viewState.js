// Pure view-state logic of the storefront: outcomes (see api.js) in, what to show out.
// No DOM, no fetch, no clock. The slow threshold is passed in (shared/thresholds.js).

const TIMEOUT_CODES = new Set(['GATEWAY_TIMEOUT', 'CLIENT_TIMEOUT']);
// Set by serviceClient and passed on by the gateway when a hop behind it timed out.
const HOP_TIMEOUT = /no response within \d+ ms/;

const isText = (v) => typeof v === 'string' && v !== '';
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isProduct = (p) => isText(p?.id) && isText(p?.name) && Number.isFinite(p?.priceCents);

const SHAPES = {
  browse: (b) =>
    Array.isArray(b?.products) &&
    b.products.every(isProduct) &&
    (b.recommendations === undefined || Array.isArray(b.recommendations)) &&
    (b.views === undefined || (typeof b.views === 'object' && b.views !== null)),
  admin: (b) => isCount(b?.products) && isCount(b?.carts) && isCount(b?.orders),
  add: (b) => Array.isArray(b?.items) && b.items.every((i) => isText(i?.productId) && isCount(i?.qty)),
  checkout: (b) => isText(b?.orderId) && Number.isFinite(b?.total),
};

// What the browse response left out: browse drops a key when that soft dependency fails.
function missingParts(body) {
  const notes = [];
  if (body.recommendations === undefined) notes.push('Recommendations unavailable: browse answered without them');
  if (body.views === undefined) notes.push('View counts unavailable: browse answered without the cache data');
  return notes;
}

const LABELS = {
  idle: 'Not tried yet',
  loading: 'Loading',
  ok: 'OK',
  slow: 'Slow',
  degraded: 'Degraded',
  rejected: 'Rejected',
  failed: 'Failed',
  timeout: 'Timed out',
};

const state = (kind, extra = {}) => ({ kind, label: LABELS[kind], slow: false, notes: [], message: '', ...extra });

/**
 * @param {'browse'|'admin'|'add'|'checkout'} section
 * @param {object | null} outcome
 * @param {{ pending?: boolean, slowMs: number }} options
 */
export function viewState(section, outcome, { pending = false, slowMs }) {
  if (!Object.hasOwn(SHAPES, section)) throw new TypeError(`unknown section: ${section}`);
  if (!Number.isFinite(slowMs)) throw new TypeError('slowMs must be a finite number');
  if (!outcome) return state(pending ? 'loading' : 'idle');

  const { status, ms, code, message, body } = outcome;
  const slow = ms >= slowMs;
  const detail = { status, ms, slow, message: message ?? '' };

  if (TIMEOUT_CODES.has(code) || status === 504 || HOP_TIMEOUT.test(message ?? '')) return state('timeout', detail);
  if (status >= 400 && status < 500) return state('rejected', detail);
  if (status < 200 || status >= 300) return state('failed', detail);
  if (!SHAPES[section](body)) return state('failed', { ...detail, message: 'unexpected response from the store' });

  const notes = section === 'browse' ? missingParts(body) : [];
  if (notes.length > 0) return state('degraded', { ...detail, notes });
  return state(slow ? 'slow' : 'ok', detail);
}

export const isUsable = (view) => view.kind === 'ok' || view.kind === 'slow' || view.kind === 'degraded';

/**
 * Whole-page outage, judged from the most recently finished request of any kind:
 * 'gateway' (the store is down), 'server' (the BR server is gone) or null.
 */
export function outage(latest) {
  if (!latest) return null;
  if (latest.code === 'GATEWAY_UNREACHABLE' || latest.code === 'GATEWAY_TIMEOUT') return 'gateway';
  if (latest.status === 0) return 'server';
  return null;
}

export const LOG_LIMIT = 30;
export const appendLog = (log, entry) => [entry, ...log].slice(0, LOG_LIMIT);

export const formatPrice = (cents) => `$${(cents / 100).toFixed(2)}`;
