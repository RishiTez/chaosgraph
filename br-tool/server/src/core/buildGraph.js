const EDGE_TYPES = new Set(['hard', 'soft']);

function fail(message) {
  throw new Error(`buildGraph: ${message}`);
}

/**
 * Build the graph shape used by every core function.
 * In: array of already-parsed manifest objects (no I/O here).
 * Out: {nodes: [name], edges: [{from, to, type}], groups: {service: [[member, ...]]}}
 * Edge direction: from = caller, to = dependency.
 * Output is sorted so it does not depend on manifest order.
 * Invalid input throws; nothing is silently dropped.
 */
export function buildGraph(manifests) {
  if (!Array.isArray(manifests)) fail('manifests must be an array');

  const names = new Set();
  for (const m of manifests) {
    if (m === null || typeof m !== 'object') fail('each manifest must be an object');
    if (typeof m.name !== 'string' || m.name === '') fail('manifest name must be a non-empty string');
    if (names.has(m.name)) fail(`duplicate manifest for service "${m.name}"`);
    names.add(m.name);
  }

  const edges = [];
  const groups = {};
  for (const m of manifests) {
    const dependsOn = m.dependsOn ?? [];
    if (!Array.isArray(dependsOn)) fail(`"${m.name}".dependsOn must be an array`);
    const seen = new Set();
    for (const dep of dependsOn) {
      if (dep === null || typeof dep !== 'object') fail(`"${m.name}" has a non-object dependency`);
      if (!names.has(dep.service)) fail(`"${m.name}" depends on unknown service "${dep.service}"`);
      if (!EDGE_TYPES.has(dep.type)) fail(`"${m.name}" -> "${dep.service}" has invalid type "${dep.type}"`);
      if (seen.has(dep.service)) fail(`"${m.name}" declares "${dep.service}" more than once`);
      seen.add(dep.service);
      edges.push({ from: m.name, to: dep.service, type: dep.type });
    }

    const manifestGroups = m.groups ?? [];
    if (!Array.isArray(manifestGroups)) fail(`"${m.name}".groups must be an array`);
    const built = [];
    for (const g of manifestGroups) {
      const members = g?.requireAtLeastOne;
      if (!Array.isArray(members) || members.length === 0) {
        fail(`"${m.name}" has a group without a non-empty requireAtLeastOne list`);
      }
      for (const member of members) {
        if (!seen.has(member)) fail(`"${m.name}" group member "${member}" is not one of its dependencies`);
      }
      built.push([...members].sort());
    }
    if (built.length > 0) groups[m.name] = built;
  }

  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { nodes: [...names].sort(), edges, groups };
}
