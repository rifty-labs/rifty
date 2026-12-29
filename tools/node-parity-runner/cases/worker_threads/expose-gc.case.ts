import type { ParityCase } from '../../src/types.ts';

/** V8's flags are the process's: a thread made under `--expose-gc` has `gc`, whatever its `execArgv` and `NODE_OPTIONS` say. */
const c: ParityCase = {
  kind: 'worker-env',
  expectedPhysicalWorkers: 6,
  code: `
    const { Worker } = require('node:worker_threads');
    const v8 = require('node:v8');
    const PROGRAM = \`
      const box = [{}], ref = new WeakRef(box[0]);
      setTimeout(() => {
        box.length = 0;
        globalThis.gc?.();
        require('node:worker_threads').parentPort.postMessage([typeof gc, ref.deref() === undefined, process.execArgv, typeof require('node:vm').runInNewContext('typeof gc === "function" ? gc : undefined')]);
      }, 5);\`;
    const run = (label, options) => new Promise((done) => {
      new Worker(PROGRAM, { eval: true, ...options }).on('message', (told) => console.log(label, JSON.stringify(told))).on('exit', done);
    });
    (async () => {
      await run('before');
      v8.setFlagsFromString('--expose-gc');
      await run('inherits');
      await run('own', { execArgv: [] });
      await run('other', { execArgv: ['--no-warnings'] });
      v8.setFlagsFromString('--no-expose-gc');
      await run('after');
      process.env.NODE_OPTIONS = '--expose-gc';
      await run('told too late');
      console.log(typeof gc);
    })();
  `,
};

export default c;
