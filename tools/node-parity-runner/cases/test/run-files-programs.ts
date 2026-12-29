import { RUN_NODE_TEST } from './run-node-test.ts';

/** `node --test`: which files run, in what process, and what of each reaches the report. */
export const RUN_FILES: Readonly<Record<string, string>> = {
  'package.json': '{"name":"p"}',
  'a.test.js': `
const { test } = require('node:test');
test('a one', () => {});
test('a two', (t) => { console.log('printed by a'); t.diagnostic(typeof process.env.NODE_TEST_CONTEXT); });
`,
  'test/b.js': `
const { describe, it } = require('node:test');
describe('b', () => {
  it('passes', () => {});
  it('fails', () => { throw new Error('b failed'); });
  it('skipped', { skip: 'later' }, () => {});
  it('todo', { todo: true }, () => { throw new Error('not yet'); });
});
`,
  'test/m.mjs': `
import test, { suite } from 'node:test';
suite('m', () => {
  test('of a module', async () => { await null; });
  test('fails behind await', async () => { await null; throw new Error('m failed'); });
});
`,
  'setup/import.mjs': "import { before } from 'node:test'; before(() => setups.push('hook'));",
  'setup/require.cjs': "globalThis.setups = ['required'];",
  'setup/both.js':
    "require('node:test')('sees ' + setups, () => { throw new Error(String(setups)); });",
  'helper.js': 'throw new Error("not a test file");',
  'node_modules/x/x.test.js': 'throw new Error("never read");',
  'no/plain.js': 'console.log("no tests in here");',
  'no/crash.js':
    'require("node:test").test("before", () => {}); setTimeout(() => { throw new Error("crashed"); }, 20);',
  'no/exits.js': 'process.exit(3);',
};

/** Every file in one process: the parity bench's children start no `node` of their own. */
export const RUN_FILES_IN_ONE_PROCESS = `${RUN_NODE_TEST}
const none = '--test-isolation=none';
run(
  [['--test', none]],
  [['--test', none, '--test-reporter=tap', 'test/*.{js,mjs}']],
  [['--test', none, '--test-shard=2/2']],
  [['--test', none, '--test-name-pattern=passes', 'test/b.js']],
  [['--test', none, 'no/plain.js']],
  [['--test', none, 'no/crash.js']],
  [['--test', none, 'no/exits.js']],
  [['--test', none, 'absent.js']],
  [['--test', none, '--require', './absent.cjs', 'a.test.js']],
  [['--test', none, '--import', './setup/import.mjs', '--require', './setup/require.cjs', 'setup/both.js']],
);`;

/** A process per file (Node's default): run where a child starts its own (`tests/browser-unit`). */
export const RUN_FILES_IN_PROCESSES = `${RUN_NODE_TEST}
run(
  [['--test', '--test-concurrency=1']],
  [['--test', '--test-concurrency=1', '--test-reporter=tap', 'a.test.js', 'test/*.{js,mjs}']],
  [['--test', '--test-shard=2/2']],
  [['--test', '--test-name-pattern=passes', 'test/b.js']],
  [['--test', 'no/plain.js']],
  [['--test', 'no/crash.js']],
  [['--test', 'no/exits.js']],
  [['--test', 'absent.js']],
  [['--test', '--require', './absent.cjs', 'a.test.js']],
  [['--test', '--import', './setup/import.mjs', '--require', './setup/require.cjs', 'setup/both.js']],
);`;

/** A reporter without times: what every host prints, to the byte. */
const REPORTER = `module.exports = async function* (source) {
  for await (const { type, data } of source)
    if (/pass|fail|plan|diagnostic/.test(type) && !/duration_ms/.test(data.message ?? ''))
      yield [type, data.nesting, data.name ?? data.count ?? data.message, data.skip ?? data.todo ?? '',
        data.details?.error?.cause?.message ?? ''].join(' ').trimEnd() + '\\n';
};
`;
const FILES = {
  'reporter.cjs': REPORTER,
  'a.test.js': `const { test, describe, it, mock } = require('node:test');
test('sync', () => {});
test('async', async (t) => { await new Promise((r) => setTimeout(r, 1)); await t.test('inner', () => {}); });
test('fails', () => { throw new Error('no'); });
describe('suite', () => { it('one', () => {}); it('two', { skip: 'later' }, () => {}); });
test('mock', (t) => { const f = t.mock.fn(() => 1); t.assert.strictEqual(f() + f.mock.callCount(), 2); });
`,
};
/** The error fails the test whose timer threw it. */
const TIMER_FILES = {
  'reporter.cjs': REPORTER,
  'timer.js': `const { test } = require('node:test');
test('from a timer', async () => {
  setTimeout(() => { throw new Error('thrown in a timer'); }, 1);
  await new Promise((r) => setTimeout(r, 20));
});
test('the next one', () => {});
`,
};
/**
 * An assertion that fails where no one awaits its promise: its test fails, or is named if it has ended.
 */
const LOST_FILES = {
  'reporter.cjs': REPORTER,
  'listen.js': `const assert = require('node:assert');
const http = require('node:http');
const { test } = require('node:test');
test('GET /', (t, done) => {
  const server = http.createServer((req, res) => res.end('x'));
  server.listen(0, async () => {
    const res = await fetch('http://localhost:' + server.address().port + '/');
    await res.text();
    server.close();
    assert.strictEqual(res.status, 404);
    done();
  });
});
test('the next one', () => {});
`,
  'two.js': `const assert = require('node:assert');
const { describe, it } = require('node:test');
let end; const over = new Promise((r) => { end = r; });
describe('two at once', { concurrency: 2 }, () => {
  it('passes', async () => { await over; });
  it('never calls done', (t, done) => {
    setTimeout(async () => { setTimeout(end, 40); await null; assert.strictEqual(1, 2); done(); }, 5);
  });
});
`,
  'stranger.js': `const { test } = require('node:test');
let end; const over = new Promise((r) => { end = r; });
setTimeout(async () => { setTimeout(end, 40); await null; throw new Error('of no test'); }, 20);
test('not its error', async () => { await over; });
`,
  'ended.js': `const { test } = require('node:test');
let end; const over = new Promise((r) => { end = r; });
test('ends first', () => { setTimeout(async () => { setTimeout(end, 40); await null; throw new Error('late'); }, 5); });
test('the next one', async () => { await over; });
`,
};
// Who runs when an error comes is by order, not by a margin: `end` is due after the error only.
/**
 * A rejection by the `reject` of the program's own `new Promise`: whose it is only Node knows. `one`: the test
 * that runs. Pinned: of `several` none is named, and the one that waits is ended with the program; `ended` made
 * the promise and is over, so the next one has its error; a `parent`'s goes to the subtest that runs.
 */
const HELD_FILES = {
  'reporter.cjs': REPORTER,
  'one.js': `const { test } = require('node:test');
test('waits', (t, done) => { new Promise((_, reject) => setTimeout(reject, 5, new Error('held'))); });
test('the next one', () => {});
`,
  'several.js': `const { describe, it, test } = require('node:test');
for (const n of [1, 2]) describe('at once ' + n, { concurrency: 2 }, () => {
  let end; const over = new Promise((r) => { end = r; });
  it('waits', (t, done) => { new Promise((_, reject) => setTimeout(() => { setTimeout(end, 40); reject(new Error('held')); }, 5)); });
  it('passes', async () => { await over; });
});
test('the next one', () => {});
`,
  'ended.js': `const { test } = require('node:test');
let end; const over = new Promise((r) => { end = r; });
test('ends first', () => { new Promise((_, reject) => setTimeout(() => { setTimeout(end, 40); reject(new Error('late')); }, 20)); });
test('the next one', async () => { await over; });
`,
  'parent.js': `const { test } = require('node:test');
let end; const over = new Promise((r) => { end = r; });
test('parent', async (t) => {
  new Promise((_, reject) => setTimeout(() => { setTimeout(end, 40); reject(new Error('of the parent')); }, 10));
  await t.test('child', async () => { await over; });
});
`,
};
/** Prints what it wrote when it ends; read back, one of the two is another. */
const SNAPSHOT = {
  'reporter.cjs': REPORTER,
  'snap.js': `const { test } = require('node:test');
test('kept', (t) => { t.assert.snapshot({ a: '\`\${1}' }); t.assert.fileSnapshot([1], 'made/list.json'); });
test('another', (t) => t.assert.snapshot('new'));
process.on('exit', () => { for (const path of ['snap.js.snapshot', 'made/list.json']) console.log(require('node:fs').readFileSync(path, 'utf8')); });
`,
  'snap.js.snapshot':
    'exports[`another 1`] = `\n"old"\n`;\n\nexports[`kept 1`] = `\n{\n  "a": "\\`\\${1}"\n}\n`;\n',
  'made/list.json': '[\n  1\n]',
};
const REPORTED = '--test-reporter=./reporter.cjs';

/** One command each, on every browser host. */
export const commandPrograms = [
  { name: 'node-test-in-file', files: FILES, argv: [REPORTED, 'a.test.js'] },
  {
    name: 'node-test-one-process',
    files: FILES,
    argv: ['--test', '--test-isolation=none', REPORTED],
  },
  { name: 'node-test-timer-error', files: TIMER_FILES, argv: [REPORTED, 'timer.js'] },
  ...['listen', 'two', 'stranger', 'ended'].map((name) => ({
    name: `node-test-lost-${name}`,
    files: LOST_FILES,
    argv: [REPORTED, '--test-timeout=3000', `${name}.js`],
  })),
  ...['one', 'several', 'ended', 'parent'].map((name) => ({
    name: `node-test-held-${name}`,
    files: HELD_FILES,
    argv: [REPORTED, `${name}.js`],
  })),
  {
    name: 'node-test-snapshots-updated',
    files: SNAPSHOT,
    argv: [REPORTED, '--test-update-snapshots', 'snap.js'],
  },
  { name: 'node-test-snapshots-read', files: SNAPSHOT, argv: [REPORTED, 'snap.js'] },
  // Pinned on no-COI: this page has no rifty Service Worker, so no child process.
  { name: 'node-test-process-per-file', files: FILES, argv: ['--test', REPORTED] },
];
