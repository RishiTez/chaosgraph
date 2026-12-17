import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const readme = readFileSync(`${ROOT}README.md`, 'utf8');
const rootPkg = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8'));

test('README says what the project does', () => {
  assert.match(readme, /what else breaks, and was our prediction right/);
  for (const view of ['Code', 'Intent', 'Behavior']) assert.ok(readme.includes(`**${view}**`), view);
});

test('README has every required section', () => {
  for (const h of ['Architecture', 'Run it', 'State rules', 'Tests', 'Known limits', 'How Code0 was used', 'Screenshots']) {
    assert.match(readme, new RegExp(`^## ${h}$`, 'm'), h);
  }
});

test('the run commands in README exist', () => {
  assert.ok(readme.includes('npm run shop'));
  assert.ok(rootPkg.scripts.shop, 'root package.json has a shop script');
  assert.ok(readme.includes('npm start --workspace @chaosgraph/br-server'));
  const serverPkg = JSON.parse(readFileSync(`${ROOT}br-tool/server/package.json`, 'utf8'));
  assert.equal(serverPkg.name, '@chaosgraph/br-server');
  assert.ok(serverPkg.scripts.start);
});

test('every screenshot README links exists', () => {
  const paths = [...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(paths.length >= 2);
  for (const p of paths) assert.ok(existsSync(`${ROOT}${p}`), p);
});

test('known limits from AGENTS.md section 10 are stated', () => {
  for (const s of ['Single host', 'HTTP layer', 'in-memory', 'depend on traffic']) assert.ok(readme.includes(s), s);
});

test('Code0 section is headings only, no invented activities', () => {
  const section = readme.split('## How Code0 was used')[1];
  const body = section.replace(/<!--[\s\S]*?-->/g, '').split('\n').filter((l) => l.trim() && !l.startsWith('###'));
  assert.deepEqual(body, []);
});
