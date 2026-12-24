import type { ParityCase } from '../../src/types.ts';

// What a worker thread tells its parent runs in the store it was made in; each message it gets, in none,
// those sent before it listened too.
const c: ParityCase = {
  patchesSharedRealm: true,
  setup: {
    files: {
      'echo.mjs':
        "import { parentPort } from 'node:worker_threads';\nparentPort.on('message', (m) => { parentPort.postMessage(m); parentPort.close(); });\n",
      'early.mjs':
        "import { AsyncLocalStorage } from 'node:async_hooks';\nimport { parentPort } from 'node:worker_threads';\nconst S = new AsyncLocalStorage();\nconst got = [];\nparentPort.on('message', (m) => { got.push(m + ' in ' + S.getStore()); S.enterWith(m); if (got.length === 3) { parentPort.postMessage(got.join()); parentPort.close(); } });\n",
      'throw.mjs': "throw new Error('x');\n",
    },
  },
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const { resolve } = require('node:path');
    const { Worker } = require('node:worker_threads');
    const S = new AsyncLocalStorage();
    console.warn = () => {}; // rifty's, without cross-origin isolation
    const alive = setInterval(() => {}, 10);
    const run = (file) => new Promise((done) => {
      const seen = {};
      const worker = S.run('own', () => new Worker(resolve(file)));
      for (const e of ['online', 'message', 'error', 'exit']) worker.on(e, () => {
        (seen[e] ??= new Set()).add(S.getStore());
        if (e === 'exit') done(Object.keys(seen).sort().map((k) => k + '=' + [...seen[k]]).join(' '));
      });
      S.run('writer', () => worker.postMessage('x'));
    });
    (async () => {
      console.log(await run('echo.mjs'));
      console.log(await run('throw.mjs'));
      const early = new Worker(resolve('early.mjs'));
      for (const m of ['a', 'b', 'c']) early.postMessage(m);
      early.on('message', console.log);
      await new Promise((done) => early.on('exit', done));
      clearInterval(alive);
    })();
  `,
};

export default c;
