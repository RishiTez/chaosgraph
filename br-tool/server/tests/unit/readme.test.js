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
  for (const h of [
    'Features and functionality',
    'Technologies used',
    'Application architecture',
    'Setup and installation',
    'Running the application',
    'Screenshots and demonstration',
    'AI development experience',
    'Tasks where Code0 was used',
    'Known limits',
  ]) {
    assert.match(readme, new RegExp(`^## ${h}$`, 'm'), h);
  }
  for (const h of ['State rules', 'Tests']) assert.match(readme, new RegExp(`^### ${h}$`, 'm'), h);
});

test('the run commands in README exist', () => {
  const serverPkg = JSON.parse(readFileSync(`${ROOT}br-tool/server/package.json`, 'utf8'));
  assert.equal(serverPkg.name, '@chaosgraph/br-server');
  for (const [command, script] of [
    ['npm start', rootPkg.scripts.start],
    ['npm run shop', rootPkg.scripts.shop],
    ['npm test ', rootPkg.scripts.test],
    ['npm run test:shop', rootPkg.scripts['test:shop']],
    ['npm test --workspace @chaosgraph/br-server', serverPkg.scripts.test],
  ]) {
    assert.ok(readme.includes(command), command);
    assert.ok(script, `package.json script behind "${command}"`);
    const file = script.match(/scripts\/\S+\.js/)?.[0];
    if (file) assert.ok(existsSync(`${ROOT}${file}`), file);
  }
});

test('every screenshot README links exists', () => {
  const paths = [...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(paths.length >= 2);
  for (const p of paths) assert.ok(existsSync(`${ROOT}${p}`), p);
});

test('known limits from AGENTS.md section 10 are stated', () => {
  for (const s of ['Single host', 'HTTP layer', 'in-memory', 'depend on traffic']) assert.ok(readme.includes(s), s);
});

test('README describes 3 to 5 Code0 activities, each with a description', () => {
  const section = readme.split(/^## Tasks where Code0 was used$/m)[1].split(/^## /m)[0];
  const tasks = section.split(/^### /m).slice(1).filter((t) => t.startsWith('Task '));
  assert.ok(tasks.length >= 3 && tasks.length <= 5, `${tasks.length} tasks`);
  for (const task of tasks) {
    const [title, ...body] = task.split('\n');
    assert.ok(body.join('').trim(), title);
  }
});
