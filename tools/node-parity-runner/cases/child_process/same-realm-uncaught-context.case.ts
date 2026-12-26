/** A throwing timer of a same-realm child: its `'uncaughtException'` listener reads the timer's store. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  cwd: '/project',
  stdin: [],
  code: `
    const { fork } = require('node:child_process');
    const child = fork('./child.js', { silent: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code, signal) => console.log(code, signal, out));
  `,
  setup: {
    files: {
      'project/child.js': `
        const { AsyncLocalStorage } = require('node:async_hooks');
        const store = new AsyncLocalStorage();
        process.channel?.unref();
        const fail = (name) => () => { throw new Error(name); };
        // Each step arms the next: the order is the program's, never a gap between two clocks.
        const next = {
          timeout: () => store.run('interval store', () => {
            const timer = setInterval(() => { clearInterval(timer); fail('interval')(); }, 1);
          }),
          // Armed outside any store, as at the top level.
          interval: () => store.exit(() => setTimeout(fail('none'), 1)),
        };
        process.on('uncaughtException', (error) => {
          console.log(error.message, store.getStore());
          setTimeout(() => {
            console.log('after', error.message, store.getStore());
            next[error.message]?.();
          }, 1);
        });
        store.run('timeout store', () => setTimeout(fail('timeout'), 1));
      `,
    },
  },
};

export default c;
