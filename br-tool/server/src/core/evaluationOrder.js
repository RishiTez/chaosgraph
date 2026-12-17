/**
 * Order nodes so every dependency comes before its dependents (Kahn's algorithm on out-degree).
 * In: graph {nodes, edges: [{from, to, type}], groups}. Edge direction: from = caller, to = dependency.
 * Out: {order, stuck}. order lists every placeable node, dependencies first.
 * stuck lists nodes never placed: those on a cycle or depending (transitively) on one.
 * Pure and deterministic: ties are broken alphabetically. Does not throw on cycles.
 */
export function evaluationOrder(graph) {
  const nodes = [...graph.nodes].sort();
  const known = new Set(nodes);
  const pending = new Map(nodes.map((n) => [n, new Set()])); // node -> unplaced dependencies
  const dependents = new Map(nodes.map((n) => [n, new Set()])); // node -> callers
  for (const { from, to } of graph.edges) {
    if (!known.has(from) || !known.has(to)) {
      throw new Error(`evaluationOrder: edge ${from} -> ${to} references an unknown node`);
    }
    pending.get(from).add(to);
    dependents.get(to).add(from);
  }

  const ready = nodes.filter((n) => pending.get(n).size === 0);
  const order = [];
  while (ready.length > 0) {
    ready.sort();
    const node = ready.shift();
    order.push(node);
    for (const caller of dependents.get(node)) {
      const deps = pending.get(caller);
      deps.delete(node);
      if (deps.size === 0) ready.push(caller);
    }
  }

  const placed = new Set(order);
  return { order, stuck: nodes.filter((n) => !placed.has(n)) };
}
