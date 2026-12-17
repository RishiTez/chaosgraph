const key = (e) => `${e.from}->${e.to}`;

function fail(message) {
  throw new TypeError(`computeDrift: ${message}`);
}

function indexEdges(name, edges) {
  if (!Array.isArray(edges)) fail(`${name} must be an array`);
  const map = new Map();
  for (const e of edges) {
    if (typeof e !== 'object' || e === null || typeof e.from !== 'string' || typeof e.to !== 'string') {
      fail(`${name} edges must be {from, to, type?} with string from and to`);
    }
    map.set(key(e), e);
  }
  return map;
}

/**
 * The three-way comparison of AGENTS.md 4.5.
 * In: code, manifest, observed: arrays of {from, to, type?}.
 * Out: [{kind, from, to, declared?, observed?}] sorted by edge key then kind, where kind is
 *   'undeclared'    edge in code, not in manifest
 *   'stale'         edge in manifest, not in code
 *   'type-mismatch' edge in manifest and observed with different types (declared vs observed)
 * Observed edges with no type, or not in the manifest, produce no type drift. Pure.
 */
export function computeDrift(code, manifest, observed = []) {
  const codeMap = indexEdges('code', code);
  const manifestMap = indexEdges('manifest', manifest);
  const observedMap = indexEdges('observed', observed);
  const items = [];

  for (const [k, e] of codeMap) {
    if (!manifestMap.has(k)) items.push({ kind: 'undeclared', from: e.from, to: e.to });
  }
  for (const [k, e] of manifestMap) {
    if (!codeMap.has(k)) items.push({ kind: 'stale', from: e.from, to: e.to });
    const obs = observedMap.get(k);
    if (obs && obs.type !== undefined && e.type !== undefined && obs.type !== e.type) {
      items.push({ kind: 'type-mismatch', from: e.from, to: e.to, declared: e.type, observed: obs.type });
    }
  }

  const sortKey = (i) => `${i.from}->${i.to}|${i.kind}`;
  return items.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
}
