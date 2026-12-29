import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** The command line's test options, a reporter of the project's own, global setup, the module's names. */
export default {
  setup: {
    files: {
      'project/t.test.js': `
const { test } = require('node:test');
test('one', (t) => t.diagnostic('setup saw ' + globalThis.fromSetup));
test('two', async () => { await new Promise((r) => setTimeout(r, 1)); });
`,
      'project/slow.js': `
const { test } = require('node:test');
test('slow', () => new Promise((r) => setTimeout(r, 5000).unref()));
test('after it', () => {});
`,
      'project/late.js': `
const { test } = require('node:test');
test('late', () => new Promise((r) => setTimeout(r, 300)));
`,
      'project/pre.cjs': "console.log('preloaded');",
      'project/open.js': `
const { test } = require('node:test');
test('leaves a timer', () => { setInterval(() => {}, 1000); });
`,
      'project/reporter.mjs': `
export default async function* (source) { for await (const { type, data } of source) if (/pass|fail|plan|summary/.test(type)) yield type + ' ' + (data.name ?? data.count ?? '') + '\\n'; }
`,
      'project/transform.cjs': `
const { Transform } = require('node:stream');
module.exports = new Transform({ writableObjectMode: true, transform(e, _, cb) { cb(null, e.type === 'test:pass' ? 'P:' + e.data.name + '\\n' : ''); } });
`,
      'project/setup.cjs': `
module.exports = { globalSetup() { console.log('setup'); globalThis.fromSetup = 'it'; }, globalTeardown() { console.log('teardown'); } };
`,
      'project/names.js': `
const test = require('node:test');
console.log(Object.keys(test).sort().join(), test.default === test, test.test === test, typeof test.it, test.name, test.length);
console.log(Object.keys(require('node:test/reporters')).join());
const { isBuiltin, builtinModules } = require('node:module');
console.log(isBuiltin('test'), isBuiltin('node:test'), isBuiltin('test/reporters'), isBuiltin('node:test/reporters'), builtinModules.filter((n) => /test/.test(n)).join());
for (const id of ['test', 'test/reporters']) try { require(id); } catch (e) { console.log(e.code, e.message.split('\\n')[0]); }
import('node:test').then((m) => console.log(Object.keys(m).sort().join(), m.default === test));
`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
const none = '--test-isolation=none';
run(
  [['--test', none, '--test-reporter=./reporter.mjs']],
  [['--test', none, '--test-reporter=./transform.cjs']],
  [['--test', none, '--test-global-setup=./setup.cjs']],
  [['--test-timeout=20', 'slow.js']],
  // Node reads a number's leading digits.
  [['--test-timeout=20ms', 'late.js']],
  [['--test', none, '--test-timeout=5s', '--test-concurrency=1.5', '--test-randomize', '--test-random-seed=x', 'late.js']],
  [['--test', none, '--test-timeout=-5', 'late.js']],
  [['--test', none, '--test-force-exit', 'open.js']],
  [['names.js']],
  [['--test-concurrency=x', 't.test.js']],
  // Refused before --require runs.
  [['--test', '--test-shard=3', '--require', './pre.cjs', 't.test.js']],
  [['--test', '--test-shard=3/2', 't.test.js']],
  [['--test', none, '--require', './pre.cjs', '--help', 't.test.js']],
  [['--test-only', '--test-reporter=dot', 't.test.js']],
  [['--test', none, '--test-reporter=lcov', 't.test.js']],
);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 15,
} satisfies ParityCase;
