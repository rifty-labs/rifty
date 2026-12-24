import type { ParityCase } from '../../src/types.ts';

/**
 * jest gives each test file a copy of `process`: a new object on the same prototype with the own
 * string-keyed members (jest-util 29.7.0 `createProcessObject`). An error a tick of the copy throws
 * is the process's.
 */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  setup: {
    files: {
      'copy.cjs': `
const copy = Object.create(Object.getPrototypeOf(process));
for (const key of ['nextTick', '_exiting'])
  Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(process, key));
copy.on('uncaughtException', () => console.log('the copy heard it'));
if (process.argv[2] === 'listen') process.on('uncaughtException', (error) => console.log('heard', error.message));
process.on('exit', (code) => console.log('exit', code));
copy.nextTick((...args) => { console.log('tick', ...args); throw new Error('from a tick'); }, 1, 2);
copy.nextTick(() => console.log('next tick'));
`,
    },
  },
  code: `
const { spawn } = require('node:child_process');
const run = (how) => new Promise((resolve) => {
  spawn(process.execPath, ['copy.cjs', how], { stdio: ['ignore', 'inherit', 'ignore'] }).on('close', resolve);
});
(async () => { for (const how of ['listen', 'none']) console.log(how, await run(how)); })();
`,
} satisfies ParityCase;
