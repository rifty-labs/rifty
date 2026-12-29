import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** `node file.js` with `node:test` in it: results, order, hooks, the reporters' text, exit codes. */
export default {
  setup: {
    files: {
      'project/tree.js': `
const { test, describe, it, before, after, beforeEach, afterEach, suite } = require('node:test');
const log = [];
before(() => log.push('before'));
after(() => log.push('after'));
// Printed last: how far the reporter is behind a hook depends on the tick order (compat).
process.on('exit', () => console.log(log.join()));
test('sync', () => {});
test('async', async (t) => { await new Promise((r) => setTimeout(r, 5)); t.diagnostic('said'); });
test('callback', (t, done) => setImmediate(done));
test('nested', async (t) => {
  t.beforeEach(() => log.push('be:' + t.name));
  await t.test('one', () => log.push('one'));
  await t.test('two', { skip: 'why' }, () => log.push('never'));
  await t.test('three', { todo: true }, () => { throw new Error('todo'); });
});
describe('suite', () => {
  beforeEach((t) => log.push('sbe'));
  afterEach(() => log.push('sae'));
  it('a', () => log.push('a'));
  it.skip('b', () => log.push('never'));
  it.todo('c');
  describe('inner', () => { it('d', (t) => log.push(t.fullName)); });
});
suite('empty');
test('plan', (t) => { t.plan(2); t.assert.ok(1); t.assert.strictEqual(1, 1); });
`,
      'project/fails.js': `
const test = require('node:test');
test('throws', () => { throw new Error('no'); });
test('rejects', async () => { await null; throw new TypeError('later'); });
test('timeout', { timeout: 10 }, () => new Promise((r) => setTimeout(r, 200)));
test('plan short', (t) => { t.plan(2); t.assert.ok(1); });
test('child', async (t) => { await t.test('deep', () => { throw new Error('deep'); }); });
test('cancelled child', (t) => { t.test('late', async () => { await new Promise((r) => setTimeout(r, 20)); }); });
test('ok');
`,
      'project/names.mjs': `
import test, { describe, it } from 'node:test';
test('alpha', () => {});
test('beta', () => {});
describe('group', () => { it('alpha two', () => {}); it('gamma', { only: true }, () => {}); });
`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
run(
  ...['spec', 'tap', 'dot', 'junit'].flatMap((reporter) =>
    ['tree.js', 'fails.js'].map((file) => [['--test-reporter=' + reporter, file]])),
  [['tree.js']],
  [['--test-name-pattern=alpha', 'names.mjs']],
  [['--test-name-pattern=/A/i', '--test-skip-pattern=two', 'names.mjs']],
  [['--test-only', 'names.mjs']],
  [['--test-reporter=tap', '--test-reporter-destination=stderr', 'names.mjs']],
);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 13,
} satisfies ParityCase;
