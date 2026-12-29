import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** `node:test` first asked for by a program that has a fake `queueMicrotask` already: its tests run on. */
export default {
  setup: {
    files: {
      'project/queue.js': `
globalThis.queueMicrotask = () => {};
const { test, describe, it } = require('node:test');
test('one', { concurrency: 2 }, async (t) => {
  const seen = [];
  await Promise.all(['a', 'b', 'c'].map((name) => t.test(name, () => { seen.push(name); })));
  t.diagnostic(seen.join());
});
describe('suite', () => { it('in it', () => {}); });
`,
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  code: `${RUN_NODE_TEST}
run([['queue.js']], [['--test-name-pattern=in it', 'queue.js']]);`,
} satisfies ParityCase;
