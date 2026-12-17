const UNVISITED = 0;
const IN_PROGRESS = 1;
const DONE = 2;

/**
 * Find cycles with a three-colour DFS.
 * In: graph {nodes, edges: [{from, to, type}], groups}. Edge direction: from = caller, to = dependency.
 * Out: [{path, severity}]. path is closed (first node repeated at the end, e.g. [a, b, a]);
 * a self-loop is [a, a]. severity is "error" if any edge on the path is hard, else "warning".
 * Pure and deterministic: nodes and neighbours are visited in sorted order.
 * Reaching an in-progress node is a back edge; the stack from that node gives the exact path.
 * One cycle is reported per back edge found.
 */
export function findCycles(graph) {
  const nodes = [...graph.nodes].sort();
  const known = new Set(nodes);
  const adjacency = new Map(nodes.map((n) => [n, []]));
  for (const edge of graph.edges) {
    if (!known.has(edge.from) || !known.has(edge.to)) {
      throw new Error(`findCycles: edge ${edge.from} -> ${edge.to} references an unknown node`);
    }
    adjacency.get(edge.from).push(edge);
  }
  for (const list of adjacency.values()) list.sort((a, b) => a.to.localeCompare(b.to));

  const color = new Map(nodes.map((n) => [n, UNVISITED]));
  const stack = []; // nodes on the current DFS path
  const stackEdges = []; // stackEdges[i] is the edge stack[i] -> stack[i + 1]
  const cycles = [];

  function visit(node) {
    color.set(node, IN_PROGRESS);
    stack.push(node);
    for (const edge of adjacency.get(node)) {
      const state = color.get(edge.to);
      if (state === UNVISITED) {
        stackEdges.push(edge);
        visit(edge.to);
        stackEdges.pop();
      } else if (state === IN_PROGRESS) {
        const start = stack.indexOf(edge.to);
        const cycleEdges = [...stackEdges.slice(start), edge];
        cycles.push({
          path: [...stack.slice(start), edge.to],
          severity: cycleEdges.some((e) => e.type === 'hard') ? 'error' : 'warning',
        });
      }
    }
    stack.pop();
    color.set(node, DONE);
  }

  for (const node of nodes) {
    if (color.get(node) === UNVISITED) visit(node);
  }
  return cycles;
}
