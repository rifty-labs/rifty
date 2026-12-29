import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** An error thrown in a timer fails the test that set the timer, in Node by the async context. */
export default {
  setup: {
    files: {
      'project/timer.js': `
const test = require('node:test');
test('timer throws', async () => { setTimeout(() => { throw new Error('from timer'); }, 1); await new Promise((r) => setTimeout(r, 20)); });
test('ok');
`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
run([['timer.js']]);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
} satisfies ParityCase;
