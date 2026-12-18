const UNVISITED = 0;
const IN_PROGRESS = 1;
const DONE = 2;

/**
 * Find cycles with a three-colour DFS.
 * In: graph {nodes, edges: [{from, to, type}], groups}. Edge direction: from = caller, to = dependency.
 * Out: [{path, severity}]. path is closed (first node repeated at the end, e.g. [a, b, a]);
 * a self-loop is [a, a]. severity is "error" if any hop on the path is a hard edge, else "warning".
 * Pure and deterministic: nodes and neighbours are visited in sorted order.
 * Reaching an in-progress node is a back edge; the stack from that node gives the exact path.
 * The DFS reports one cycle per back edge, which can skip a cycle through an already finished node.
 * So afterwards, every hard edge that is on a cycle but on no reported error cycle gets one: the
 * edge plus a shortest path back to its caller. Not every cycle of the graph is listed.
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
  const cycles = [];

  const isHard = (from, to) => adjacency.get(from).some((e) => e.to === to && e.type === 'hard');
  const toCycle = (path) => ({
    path,
    severity: path.slice(1).some((to, i) => isHard(path[i], to)) ? 'error' : 'warning',
  });

  // Breadth-first: a shortest path [start, ..., goal], or null if goal is unreachable.
  function shortestPath(start, goal) {
    const parent = new Map([[start, null]]);
    const queue = [start];
    for (const node of queue) {
      if (node === goal) {
        const path = [];
        for (let n = goal; n !== null; n = parent.get(n)) path.unshift(n);
        return path;
      }
      for (const { to } of adjacency.get(node)) {
        if (!parent.has(to)) {
          parent.set(to, node);
          queue.push(to);
        }
      }
    }
    return null;
  }

  function visit(node) {
    color.set(node, IN_PROGRESS);
    stack.push(node);
    for (const edge of adjacency.get(node)) {
      const state = color.get(edge.to);
      if (state === UNVISITED) {
        visit(edge.to);
      } else if (state === IN_PROGRESS) {
        const start = stack.indexOf(edge.to);
        cycles.push(toCycle([...stack.slice(start), edge.to]));
      }
    }
    stack.pop();
    color.set(node, DONE);
  }

  for (const node of nodes) {
    if (color.get(node) === UNVISITED) visit(node);
  }

  const onErrorCycle = (from, to) =>
    cycles.some((c) => c.severity === 'error' && c.path.some((n, i) => n === from && c.path[i + 1] === to));
  for (const from of nodes) {
    for (const { to, type } of adjacency.get(from)) {
      if (type !== 'hard' || onErrorCycle(from, to)) continue;
      const back = shortestPath(to, from);
      if (back) cycles.push(toCycle([from, ...back]));
    }
  }
  return cycles;
}
