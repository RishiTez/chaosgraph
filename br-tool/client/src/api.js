// All knowledge of the server's HTTP API lives here. Components never call fetch.
export const API_BASE = '/api';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request(method, path, body, { base = API_BASE, fetchImpl = globalThis.fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw new ApiError(`Cannot reach the server: ${err.message}`, 0);
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    // non-JSON body; handled below
  }
  if (!res.ok) {
    throw new ApiError(payload?.error?.message ?? `Request failed with status ${res.status}`, res.status);
  }
  return payload;
}

export const getGraph = (opts) => request('GET', '/graph', undefined, opts);
export const analyze = (opts) => request('POST', '/analyze', undefined, opts);
export const listExperiments = (opts) => request('GET', '/experiments', undefined, opts);
export const getExperimentDefaults = (opts) => request('GET', '/experiment-defaults', undefined, opts);
export const startExperiment = ({ target, faultType, intensity, baselineSec, holdSec, recoveryMaxSec }, opts) =>
  request('POST', '/experiments', { target, faultType, intensity, baselineSec, holdSec, recoveryMaxSec }, opts);
export const getExperiment = (id, opts) => request('GET', `/experiments/${encodeURIComponent(id)}`, undefined, opts);
export const abort = (id, opts) => request('POST', `/experiments/${encodeURIComponent(id)}/abort`, undefined, opts);
