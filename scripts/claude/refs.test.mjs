// Self-test for refs.mjs: node --test scripts/claude/refs.test.mjs
// A small repository with the shapes a text search gets wrong: the same method name on two
// classes, a call through a port, a call through Pick<>, and a function passed by reference.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'refs.mjs');
const REPO = resolve(HERE, '../..');
const M = 'apps/api/src/modules';
let dir;

const FILES = {
  'package.json': '{"type":"module"}',
  'packages/contracts/src/index.ts': 'export interface Sender { send(to: string): void }\n',
  [`${M}/a/domain/pick.ts`]:
    'export function choose(n: number): number {\n  return n;\n}\nexport const twice = [1].map(choose);\n',
  [`${M}/a/domain/review.ts`]:
    'function validateChange(n: number): number { return n; }\nexport { validateChange as reviewChange };\n',
  [`${M}/a/domain/index.ts`]: "export { reviewChange as approveChange } from './review.js';\n",
  'apps/web/src/alias-consumer.ts':
    "import { approveChange as approve } from '../../api/src/modules/a/domain/index.js';\napprove(1);\n",
  'apps/web/src/unrelated.ts':
    'function approveChange(n: number) { return n; }\napproveChange(1);\n',
  [`${M}/a/application/ports.ts`]: 'export interface Store {\n  save(id: string): void;\n}\n',
  [`${M}/a/infrastructure/sql.store.ts`]:
    "import type { Store } from '../application/ports.js';\nexport class SqlStore implements Store {\n  save(id: string): void {\n    void id;\n  }\n}\n",
  [`${M}/a/application/a.service.ts`]:
    "import type { Sender } from '@nexa/contracts';\nimport type { Store } from './ports.js';\nimport { choose } from '../domain/pick.js';\nexport class AService {\n  constructor(private readonly deps: { store: Store; sender: Sender }) {}\n  run(): void {\n    // save( in a comment is not a call\n    this.deps.store.save(String(choose(1)));\n    this.deps.sender.send('x');\n  }\n}\n",
  [`${M}/b/application/b.service.ts`]:
    "import type { AService } from '../../a/application/a.service.js';\nexport class BService {\n  constructor(private readonly a: Pick<AService, 'run'>) {}\n  save(): void {}\n  go(): void {\n    this.a.run();\n    this.save();\n  }\n}\n",
  'tests/unit/a.test.ts':
    "import { choose } from '../../apps/api/src/modules/a/domain/pick.js';\nchoose(3);\n",
};

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'refs-'));
  for (const [rel, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
});
after(() => rmSync(dir, { recursive: true, force: true }));

function run(...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('a function: calls and uses by reference, no imports, no definition', () => {
  const r = run('choose');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^choose: 2 references\n {2}defined .*pick\.ts:1\n/);
  assert.match(r.out, /pick\.ts:4 {2}in twice/);
  assert.match(r.out, /a\.service\.ts:8 {2}in AService\.run/);
  assert.doesNotMatch(r.out, /tests\//);
});

test('--tests adds the test files', () => {
  assert.match(run('choose', '--tests').out, /tests\/unit\/a\.test\.ts:2/);
});

test('consumers of chained named aliases are found without matching unrelated symbols', () => {
  const r = run('validateChange');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^validateChange: 1 references\n/);
  assert.match(r.out, /apps\/web\/src\/alias-consumer\.ts:2/);
  assert.doesNotMatch(r.out, /unrelated\.ts|domain\/index\.ts/);
});

test('an implementation is found through its port, and not confused with a namesake', () => {
  const r = run('SqlStore.save');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /SqlStore\.save: 1 references/);
  assert.match(r.out, /same member declared at .*ports\.ts:2/);
  assert.match(r.out, /a\.service\.ts:8/);
  assert.doesNotMatch(r.out, /b\.service/);
});

test('a call through Pick<> counts', () => {
  assert.match(run('AService.run').out, /b\.service\.ts:6 {2}in BService\.go/);
});

test('a contracts port is read from source, without a build', () => {
  assert.match(run('Sender.send').out, /a\.service\.ts:9/);
});

test('a name with unrelated definitions is refused, and --in settles it', () => {
  const r = run('save');
  assert.equal(r.code, 3);
  assert.match(r.out, /save: 3 definitions/);
  assert.match(run('save', '--in', 'modules/b/').out, /b\.service\.ts:7/);
});

test('the cut is reported', () => {
  assert.match(run('choose', '--max', '1').out, /\.\.\. 1 more/);
});

test('unknown names and bad usage are errors, not empty answers', () => {
  assert.equal(run('nothingHere').code, 4);
  assert.equal(run().code, 2);
  assert.equal(run('a b').code, 2);
  assert.equal(run('choose', '--max', '0').code, 2);
  assert.equal(run('choose', '--wat').code, 2);
});
