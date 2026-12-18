// The storefront's only fetch. It never throws: every request ends as an "outcome"
//   {method, path, status, ms, at, body, code, message}
// where status 0 means the browser got no answer from the BR server at all.
export const SHOP_API = '/shop-api';
export const CLIENT_TIMEOUT_MS = 5000;

export async function shopRequest(method, path, body, {
  base = SHOP_API,
  fetchImpl = globalThis.fetch,
  now = () => performance.now(),
  timeoutMs = CLIENT_TIMEOUT_MS,
} = {}) {
  const startedAt = now();
  const outcome = (status, payload, code, message) => ({
    method,
    path,
    status,
    ms: Math.round(now() - startedAt),
    at: Date.now(),
    body: payload,
    code,
    message,
  });
  try {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      return outcome(res.status, null, 'BAD_RESPONSE', 'the response was not JSON');
    }
    return outcome(res.status, payload, payload?.error?.code, payload?.error?.message);
  } catch (err) {
    if (err?.name === 'TimeoutError') return outcome(0, null, 'CLIENT_TIMEOUT', `no answer within ${timeoutMs} ms`);
    return outcome(0, null, 'SERVER_UNREACHABLE', `cannot reach the server: ${err?.message ?? 'network error'}`);
  }
}
