import type { ParityCase } from '../../src/types.ts';

// `import.meta.main` of an `eval: true` Worker's ES module: true where its type is stated
// (`--input-type=module[-typescript]`) or detected without the stripper (`--no-strip-types`),
// false where detected beside it (Node v24.16.0 `evalTypeScriptModuleEntryPoint`).
const c: ParityCase = {
  code: `
    const { Worker } = require('node:worker_threads');
    const src = "import { parentPort } from 'node:worker_threads'; parentPort.postMessage(['main', import.meta.main]); if (import.meta.main) parentPort.postMessage('started');";
    const typed = 'const n: number = 1; ' + src;
    const run = (label, source, execArgv) => new Promise((done) => {
      const rows = [];
      const w = new Worker(source, { eval: true, ...(execArgv && { execArgv }) });
      w.on('message', (m) => rows.push(JSON.stringify(m)));
      w.on('error', (e) => rows.push('error:' + e.name));
      w.on('exit', (code) => done(label + ' ' + rows.join(' ') + ' exit:' + code));
    });
    (async () => {
      console.log(await run('detected', src, []));
      console.log(await run('detected inherited', src));
      console.log(await run('detected typed', typed, []));
      console.log(await run('input-type=module', src, ['--input-type=module']));
      console.log(await run('input-type=module-typescript', typed, ['--input-type=module-typescript']));
      console.log(await run('no-strip-types', src, ['--no-strip-types']));
      console.log(await run('no-strip-types module', src, ['--no-strip-types', '--input-type=module']));
    })();
  `,
  kind: 'worker-env',
  expectedPhysicalWorkers: 7,
};

export default c;
