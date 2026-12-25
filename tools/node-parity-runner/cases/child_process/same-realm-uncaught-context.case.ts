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
        process.on('uncaughtException', (error) => {
          console.log(error.message, store.getStore());
          setTimeout(() => console.log('after', error.message, store.getStore()), 1);
        });
        const fail = (name) => () => { throw new Error(name); };
        store.run('timeout store', () => setTimeout(fail('timeout'), 1));
        store.run('interval store', () => {
          const timer = setInterval(() => { clearInterval(timer); fail('interval')(); }, 30);
        });
        setTimeout(fail('none'), 60);
      `,
    },
  },
};

export default c;
