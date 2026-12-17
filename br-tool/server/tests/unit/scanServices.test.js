import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { scanServices, scanSource } from '../../src/analyzer/scanServices.js';

const servicesDir = fileURLToPath(new URL('../../../../services/', import.meta.url));
const key = (e) => `${e.from}->${e.to}`;

test('scanning the shop finds the same 12 edges as the manifests', () => {
  const { codeEdges, manifestEdges, warnings } = scanServices(servicesDir);
  assert.equal(codeEdges.length, 12);
  assert.deepEqual(codeEdges.map(key).sort(), manifestEdges.map(key).sort());
  assert.ok(codeEdges.every((e) => e.source === 'code'));
  assert.ok(manifestEdges.every((e) => e.source === 'manifest' && ['hard', 'soft'].includes(e.type)));
  assert.deepEqual(warnings, []);
});

test('callService(someVar) gives one warning and no edge', () => {
  const { codeEdges, warnings } = scanSource('const t = "db"; callService(t, "/x");', 'svc');
  assert.deepEqual(codeEdges, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /svc:1:/);
});

test('a comment or string mentioning callService("x") gives no edge', () => {
  const src = [
    '// callService("x", "/a")',
    '/* callService("y", "/b") */',
    'const s = \'callService("z", "/c")\';',
    'callService("real", "/d");',
  ].join('\n');
  const { codeEdges, warnings } = scanSource(src, 'svc');
  assert.deepEqual(codeEdges, [{ from: 'svc', to: 'real', source: 'code' }]);
  assert.deepEqual(warnings, []);
});

test('duplicate calls collapse to one edge; member calls are found', () => {
  const { codeEdges } = scanSource('callService("db","/a"); client.callService("db","/b");', 'svc');
  assert.equal(codeEdges.length, 1);
});

test('an unparsable file throws instead of yielding no edges', () => {
  assert.throws(() => scanSource('callService(', 'svc'), /cannot parse/);
});

test('scanServices reads a services directory and warns on unresolved calls', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'scan-'));
  try {
    mkdirSync(path.join(dir, 'a'));
    writeFileSync(path.join(dir, 'a', 'index.js'), 'callService(someVar, "/x");');
    writeFileSync(path.join(dir, 'a', 'manifest.json'), JSON.stringify({ name: 'a', dependsOn: [{ service: 'b', type: 'soft' }] }));
    const out = scanServices(dir);
    assert.deepEqual(out.codeEdges, []);
    assert.equal(out.warnings.length, 1);
    assert.deepEqual(out.manifestEdges, [{ from: 'a', to: 'b', type: 'soft', source: 'manifest' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
