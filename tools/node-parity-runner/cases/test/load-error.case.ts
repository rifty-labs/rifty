import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/**
 * A file that throws as it loads, behind its first `test()`: the error with its place, no report, exit code 7.
 * The entry's error has to be told before the runner's own promise jobs.
 */
export default {
  setup: {
    files: {
      'project/throws.js': `
const { describe, test } = require('node:test');
test('never', () => {});
describe('suite', () => {});
throw new Error('at load');
`,
      'project/absent.js': `
require('node:test')('never', () => {});
require('./absent-module');
`,
      'project/module.mjs': `
import test from 'node:test';
test('never', () => {});
throw new Error('at load of a module');
`,
      'project/setup.mjs': 'globalThis.ready = 1;',
      'project/origin.mjs': `
process.on('uncaughtException', (error, origin) => console.log(error.message, origin));
queueMicrotask(() => console.log('microtask'));
setImmediate(() => console.log('immediate'));
await 1;
throw new Error('told');
`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
run([['throws.js']], [['absent.js']], [['module.mjs']],
  [['--import', './setup.mjs', 'module.mjs']], [['--import', './setup.mjs', 'throws.js']], [['origin.mjs']], [['--import', './setup.mjs', 'origin.mjs']]);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
} satisfies ParityCase;
