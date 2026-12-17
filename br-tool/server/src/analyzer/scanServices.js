import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const CALLEE = 'callService';

function fail(message) {
  throw new Error(`scanServices: ${message}`);
}

// callService(...) or something.callService(...). Only the parsed AST is inspected, so text in
// comments and string literals can never match.
function isCallServiceCallee(callee) {
  if (callee.type === 'Identifier') return callee.name === CALLEE;
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    callee.property.name === CALLEE
  );
}

// A string literal, or a template literal with no substitutions, is a resolvable name.
function literalName(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

/**
 * Scan one source text.
 * In: source string, the owning service name, a label for warnings.
 * Out: {codeEdges: [{from, to, source:'code'}], warnings: [string]} (edges de-duplicated).
 * A syntax error throws: a file that cannot be parsed must not silently yield no edges.
 */
export function scanSource(source, from, file = from) {
  if (typeof source !== 'string') fail('source must be a string');
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  } catch (err) {
    fail(`cannot parse ${file}: ${err.message}`);
  }

  const targets = new Set();
  const warnings = [];
  walk.full(ast, (node) => {
    if (node.type !== 'CallExpression' || !isCallServiceCallee(node.callee)) return;
    const arg = node.arguments[0];
    const name = arg ? literalName(arg) : null;
    if (name === null || name === '') {
      const { line, column } = node.loc.start;
      warnings.push(`${file}:${line}:${column + 1}: callService first argument is not a string literal, cannot resolve the target`);
    } else {
      targets.add(name);
    }
  });

  const codeEdges = [...targets].sort().map((to) => ({ from, to, source: 'code' }));
  return { codeEdges, warnings };
}

/**
 * Scan every <servicesDir>/<name>/index.js for callService calls and read every manifest.json.
 * In: path to the services/ directory.
 * Out: {codeEdges: [{from, to, source:'code'}], manifestEdges: [{from, to, type, source:'manifest'}], warnings}
 * Output is sorted so it does not depend on directory order. A service folder without index.js or
 * manifest.json is skipped for that part; an unparsable file throws.
 */
export function scanServices(servicesDir) {
  if (typeof servicesDir !== 'string' || servicesDir === '') fail('servicesDir must be a non-empty string');
  const dirs = readdirSync(servicesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'node_modules')
    .map((d) => d.name)
    .sort();

  const codeEdges = [];
  const manifestEdges = [];
  const warnings = [];

  for (const name of dirs) {
    const indexPath = path.join(servicesDir, name, 'index.js');
    if (existsSync(indexPath)) {
      const scanned = scanSource(readFileSync(indexPath, 'utf8'), name, `${name}/index.js`);
      codeEdges.push(...scanned.codeEdges);
      warnings.push(...scanned.warnings);
    }

    const manifestPath = path.join(servicesDir, name, 'manifest.json');
    if (existsSync(manifestPath)) {
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      } catch (err) {
        fail(`cannot parse ${name}/manifest.json: ${err.message}`);
      }
      if (!Array.isArray(manifest.dependsOn)) fail(`${name}/manifest.json: dependsOn must be an array`);
      for (const dep of manifest.dependsOn) {
        manifestEdges.push({ from: name, to: dep.service, type: dep.type, source: 'manifest' });
      }
    }
  }

  return { codeEdges, manifestEdges, warnings };
}
