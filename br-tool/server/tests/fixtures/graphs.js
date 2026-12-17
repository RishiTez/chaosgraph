// Literal fixtures (deliberately not produced by buildGraph, so tests can compare against them).
// Edge direction: from = caller, to = dependency.

export const shopGraph = {
  nodes: ['admin', 'browse', 'cache', 'cart', 'db', 'gateway', 'payment', 'recommender'],
  edges: [
    { from: 'admin', to: 'db', type: 'hard' },
    { from: 'browse', to: 'cache', type: 'soft' },
    { from: 'browse', to: 'db', type: 'hard' },
    { from: 'browse', to: 'recommender', type: 'soft' },
    { from: 'cache', to: 'db', type: 'hard' },
    { from: 'cart', to: 'db', type: 'hard' },
    { from: 'cart', to: 'payment', type: 'hard' },
    { from: 'gateway', to: 'admin', type: 'soft' },
    { from: 'gateway', to: 'browse', type: 'soft' },
    { from: 'gateway', to: 'cart', type: 'soft' },
    { from: 'payment', to: 'db', type: 'hard' },
    { from: 'recommender', to: 'cache', type: 'hard' },
  ],
  groups: { gateway: [['admin', 'browse', 'cart']] },
};

// Shop plus one bad edge: cache -> recommender (hard) closes recommender -> cache -> recommender.
export const cyclicGraph = {
  nodes: [...shopGraph.nodes],
  edges: [
    ...shopGraph.edges.slice(0, 4),
    { from: 'cache', to: 'recommender', type: 'hard' },
    ...shopGraph.edges.slice(4),
  ].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
  groups: { gateway: [['admin', 'browse', 'cart']] },
};
