/** A same-realm child ends when its immediates are disposed or unref'd; an unref'd one has its turn while it lives. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  cwd: '/project',
  stdin: [],
  code: `
    const { fork } = require('node:child_process');
    const run = (name) => new Promise((resolve) => {
      const child = fork('./child.js', [name], { silent: true });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', (chunk) => { out += chunk; });
      const stuck = setTimeout(() => child.kill(), 3000);
      child.on('close', (code, signal) => {
        clearTimeout(stuck);
        console.log(name, code, signal, JSON.stringify(out));
        resolve();
      });
    });
    (async () => { for (const name of ['dispose', 'late-dispose', 'receiver', 'alive', 'promises']) await run(name); })();
  `,
  setup: {
    files: {
      'project/child.js': `
        const name = process.argv[2];
        process.channel?.unref();
        if (name === 'dispose') {
          const i = setImmediate(() => console.log('ran'));
          i[Symbol.dispose]();
          console.log(i.hasRef());
        }
        if (name === 'late-dispose') {
          // From a promise's turn, while the child already waits for this one alone.
          let i;
          setTimeout(() => {
            require('timers').promises.setImmediate().then(() => {
              i[Symbol.dispose]();
              console.log('disposed');
            });
            i = setImmediate(() => console.log('ran'));
          }, 0);
        }
        if (name === 'receiver') {
          const i = setImmediate(function () { console.log(this === i, this.hasRef()); });
        }
        if (name === 'alive') {
          setTimeout(() => console.log('timer'), 30);
          const i = setImmediate(() => console.log('ran', i.hasRef())).unref();
        }
        if (name === 'promises') {
          setTimeout(() => {}, 30);
          require('timers').promises.setImmediate('value', { ref: false }).then(console.log);
        }
      `,
    },
  },
};

export default c;
