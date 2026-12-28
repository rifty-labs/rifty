/** `promisify(exec)`: `{ stdout, stderr }`, the child on the promise, both outputs on the error. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  setup: {
    files: {
      'ok.js': 'console.log(1); console.error(2);',
      'env.js': 'console.log(process.env.V);',
      'fail.js': 'console.log(4); console.error(5); process.exit(3);',
    },
  },
  code: `
    const { promisify } = require('node:util');
    const { exec, execFile } = require('node:child_process');
    const { Buffer } = require('node:buffer');
    const run = promisify(exec);
    const d = Object.getOwnPropertyDescriptor(exec, promisify.custom);
    console.log(run === d?.value, run.name, run.length, d?.enumerable, d?.writable, d?.configurable);
    console.log(promisify(execFile).name, promisify(execFile).length);
    (async () => {
      const pending = run('node ok.js');
      console.log(typeof pending.child?.pid, Object.keys(pending));
      const done = await pending;
      console.log(done, Object.hasOwn(run, 'prototype'), (await new run('node ok.js')).stdout);
      const { stdout } = await run('node env.js', { env: { ...process.env, V: 'env' } });
      console.log(JSON.stringify(stdout));
      const raw = await run('node ok.js', { encoding: 'buffer' });
      console.log(Buffer.isBuffer(raw.stdout), Buffer.isBuffer(raw.stderr));
      await run('node fail.js').catch((e) =>
        console.log(e.name, e.code, JSON.stringify([e.stdout, e.stderr])));
    })();
  `,
};

export default c;
