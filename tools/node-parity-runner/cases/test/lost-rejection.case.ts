import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** A rejection nobody handles fails the test that lost it, or names it if it has ended. */
export default {
  setup: {
    files: {
      'project/passed.js': `
const test = require('node:test');
test('forgot await', async () => { (async () => { await null; throw new Error('lost'); })(); });`,
      'project/running.js': `
const test = require('node:test');
test('a', (t, done) => { Promise.reject(new Error('lost')); setTimeout(done, 20); });
test('waits for the callback that threw', (t, done) => {
  setTimeout(async () => { await null; require('node:assert').strictEqual(1, 2); done(); }, 5);
});
test('goes on', () => {});`,
      'project/later.js': `
const test = require('node:test');
test('a', { todo: true }, () => { setTimeout(() => Promise.reject(new Error('late')), 20); });
test('b', async () => { await new Promise((r) => setTimeout(r, 60)); });`,
      'project/todo.js': `
const test = require('node:test');
const lose = () => new Promise((r) => setTimeout(async () => { setTimeout(r, 20); await null; throw new Error('its own'); }, 5));
test('a', { todo: true }, lose);
test('b', { expectFailure: true }, lose);`,
      'project/module.mjs': `
import { describe, it } from 'node:test';
describe('two at once', { concurrency: 2 }, () => {
  it('passes', async () => { await new Promise((r) => setTimeout(r, 60)); });
  it('loses', async () => { setTimeout(async () => { await null; throw new TypeError('of the second'); }, 5); await new Promise((r) => setTimeout(r, 40)); });
});`,
      'project/ok.js': "require('node:test')('ok', () => {});",
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
const none = ['--test', '--test-isolation=none'];
run([['passed.js']], [['running.js']], [['later.js']], [['todo.js']], [['module.mjs']], [['ok.js']],
  [[...none, 'ok.js', 'passed.js']], [[...none, '--test-force-exit', 'running.js']]);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 8,
} satisfies ParityCase;
