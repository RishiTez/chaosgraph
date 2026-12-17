const STATES = new Set(['HEALTHY', 'DEGRADED', 'DOWN']);

function fail(message) {
  throw new TypeError(`inferEdgeType: ${message}`);
}

/**
 * AGENTS.md 4.6: infer hard/soft per edge from kill observations.
 * In: [{from, to, calleeKilled, callerState}] where from depends on to.
 * Out: [{from, to, type: 'hard'|'soft'|'unknown'}], one entry per distinct edge, in first-seen order.
 * Rules: callee killed and caller DOWN -> hard; callee killed and caller DEGRADED or HEALTHY -> soft;
 * no kill observation for the edge -> unknown. If several kill observations disagree, hard wins
 * (one run where the caller went DOWN proves the caller can fail on this edge).
 * Redundancy groups are out of scope. Pure; invalid input throws.
 */
export function inferEdgeType(observations) {
  if (!Array.isArray(observations)) fail('observations must be an array');
  const edges = new Map();
  for (const [i, o] of observations.entries()) {
    if (typeof o !== 'object' || o === null) fail(`observation ${i} must be an object`);
    if (typeof o.from !== 'string' || o.from === '') fail(`observation ${i}: from must be a non-empty string`);
    if (typeof o.to !== 'string' || o.to === '') fail(`observation ${i}: to must be a non-empty string`);
    if (typeof o.calleeKilled !== 'boolean') fail(`observation ${i}: calleeKilled must be a boolean`);
    if (!STATES.has(o.callerState)) fail(`observation ${i}: callerState must be HEALTHY, DEGRADED or DOWN`);

    const key = JSON.stringify([o.from, o.to]);
    if (!edges.has(key)) edges.set(key, { from: o.from, to: o.to, type: 'unknown' });
    if (!o.calleeKilled) continue;
    const edge = edges.get(key);
    if (o.callerState === 'DOWN') edge.type = 'hard';
    else if (edge.type === 'unknown') edge.type = 'soft';
  }
  return [...edges.values()];
}
