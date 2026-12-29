import type { ParityCase } from '../../src/types.ts';

/** A Worker's own `--unhandled-rejections` (Yarn 4 starts its pool with `strict`), in its
 * `execArgv` or its `NODE_OPTIONS`. What it inherits: `exec-argv-startup`. */
export default {
  cwd: '/project',
  setup: {
    files: {
      'project/job.cjs': `const { parentPort, workerData } = require('node:worker_threads');
        if (workerData.hook) process.on('unhandledRejection', (reason) => parentPort.postMessage('hook ' + reason.message));
        process.on('warning', (warning) => parentPort.postMessage(warning.name));
        Promise.reject(new Error('lost'));
        setTimeout(() => parentPort.postMessage('end'), 20);`,
    },
  },
  code: `
    const { Worker } = require('node:worker_threads');
    const run = (label, options) => new Promise((done) => {
      const told = [];
      const worker = new Worker('./job.cjs', { stderr: true, ...options });
      worker.on('message', (message) => told.push(message));
      worker.on('error', (error) => told.push('error ' + error.message));
      worker.on('exit', (code) => { console.log(label, code, JSON.stringify(told)); done(); });
    });
    (async () => {
      for (const mode of ['strict', 'warn', 'none', 'warn-with-error-code', 'throw'])
        for (const hook of [false, true])
          await run(mode + ' ' + hook, { workerData: { hook }, execArgv: ['--unhandled-rejections=' + mode] });
      await run('env', { workerData: { hook: true }, env: { NODE_OPTIONS: '--unhandled-rejections=strict' } });
      try {
        new Worker('./job.cjs', { execArgv: ['--unhandled-rejections=no'] });
      } catch (error) {
        console.log(error.code, error.message);
      }
    })();
  `,
  kind: 'worker-env',
  expectedPhysicalWorkers: 11,
} satisfies ParityCase;
