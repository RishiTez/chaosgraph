/**
 * Blast radius: every service that can reach the target, directly or transitively.
 * In: graph {nodes, edges: [{from, to, type}], groups} and a target service name.
 * Edge direction: from = caller, to = dependency, so callers are found by walking edges backwards.
 * Out: sorted array of service names (the target itself is never included).
 * Pure and deterministic. A visited set guarantees termination on cycles.
 * Throws if the target is not a node of the graph or an edge references an unknown node.
 */
export function blastRadius(graph, target) {
  const known = new Set(graph.nodes);
  if (!known.has(target)) {
    throw new Error(`blastRadius: unknown target "${target}"`);
  }
  const callers = new Map(graph.nodes.map((n) => [n, []]));
  for (const { from, to } of graph.edges) {
    if (!known.has(from) || !known.has(to)) {
      throw new Error(`blastRadius: edge ${from} -> ${to} references an unknown node`);
    }
    callers.get(to).push(from);
  }

  const visited = new Set([target]);
  const queue = [target];
  while (queue.length > 0) {
    const node = queue.shift();
    for (const caller of callers.get(node)) {
      if (!visited.has(caller)) {
        visited.add(caller);
        queue.push(caller);
      }
    }
  }
  visited.delete(target);
  return [...visited].sort();
}
