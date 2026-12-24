import type { ParityCase } from '../../src/types.ts';

/**
 * An error a tick throws is the process's, whatever object `nextTick` was called on. `jest`: the copy
 * jest gives each test file, on the same prototype with every own member, symbols too, and its own
 * listeners (jest-util 29.7.0 `createProcessObject`, `deepCyclicCopy`). `heir`: inherits from `process`.
 * A tick runs in the AsyncLocalStorage store it was queued in; what hears its error reads the store it threw in.
 */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
  setup: {
    files: {
      'copy.cjs': `
const { AsyncLocalStorage } = require('node:async_hooks');
const store = new AsyncLocalStorage();
const [, , kind, how] = process.argv;
const copy = kind === 'heir'
  ? Object.create(process)
  : Object.defineProperties(Object.create(Object.getPrototypeOf(process)), Object.getOwnPropertyDescriptors(process));
copy.removeAllListeners();
copy.on('uncaughtException', () => console.log('the copy heard it'));
if (how === 'listen') process.on('uncaughtException', (error) => console.log('heard', error.message, store.getStore()));
process.on('exit', (code) => console.log('exit', code));
store.run('quiet', () => copy.nextTick(() => {}));
store.run('first', () => {
  copy.nextTick((...args) => { console.log('tick', ...args, store.getStore()); throw new Error('from a tick'); }, 1, 2);
});
store.run('second', () => copy.nextTick(() => { store.enterWith('entered'); throw new Error('from the next'); }));
store.run('third', () => copy.nextTick(() => console.log('next tick', store.getStore())));
copy.nextTick(() => console.log('last tick', store.getStore()));
`,
    },
  },
  code: `
const { spawn } = require('node:child_process');
const run = (...args) => new Promise((resolve) => {
  spawn(process.execPath, ['copy.cjs', ...args], { stdio: ['ignore', 'inherit', 'ignore'] }).on('close', resolve);
});
(async () => {
  for (const kind of ['jest', 'heir'])
    for (const how of ['listen', 'none']) console.log(kind, how, await run(kind, how));
})();
`,
} satisfies ParityCase;
