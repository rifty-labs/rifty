import type { ParityCase } from '../../src/types.ts';

/** What an async listener of `parentPort` rejects with is thrown as an uncaught exception, whatever
 * `--unhandled-rejections` says and whoever listens for rejections: a pool hears of the failed job. */
export default {
  cwd: '/project',
  setup: {
    files: {
      'project/job.cjs': `const { parentPort, workerData: { form, hook } } = require('node:worker_threads');
        // Takes the next listener off while the message is told: Node does not call that one.
        if (form === 'removed') {
          process.on('unhandledRejection', () => {});
          parentPort.on('message', (message) => { if (message === 'bad') parentPort.off('message', job); });
        }
        const seen = [];
        const job = async (message) => {
          if ((message.data ?? message) === 'bad') throw new Error('the job');
          parentPort.postMessage('done');
          parentPort.close();
        };
        if (hook) process.on(hook, (error, origin) => parentPort.postMessage([hook, error.message, typeof origin === 'string' ? origin : null]));
        if (form === 'onmessage') parentPort.onmessage = job;
        else parentPort[form === 'once' ? 'once' : 'on']('message', job);
        if (form === 'removed') parentPort.on('message', (message) => { seen.push(message); if (message === 'good') { parentPort.postMessage(seen); parentPort.close(); } });
        if (form === 'once') parentPort.on('message', () => parentPort.close());`,
    },
  },
  code: `
    const { Worker } = require('node:worker_threads');
    const run = (mode, workerData) => new Promise((done) => {
      const told = [];
      const worker = new Worker('./job.cjs', { workerData, execArgv: ['--unhandled-rejections=' + mode] });
      worker.on('message', (message) => told.push(message));
      worker.on('error', (error) => told.push('error ' + error.message));
      worker.on('exit', (code) => { console.log(mode, JSON.stringify(workerData), code, JSON.stringify(told)); done(); });
      worker.postMessage('bad');
      worker.postMessage('good');
    });
    (async () => {
      for (const form of ['on', 'once', 'onmessage']) {
        await run('none', { form });
        // Its second message closes the port, before or after the hook answers.
        if (form !== 'once') await run('none', { form, hook: 'uncaughtException' });
        await run('throw', { form, hook: 'unhandledRejection' });
      }
      await run('throw', { form: 'removed' });
      // A port closed, or emptied, while a message is told: every listener it had still hears it.
      for (const end of ['parentPort.close()', "parentPort.removeAllListeners('message'); parentPort.close()"])
        await new Promise((done) => {
          const worker = new Worker(\`const { parentPort } = require('node:worker_threads'); const log = [];
            parentPort.on('message', (message) => { log.push('first ' + message); if (message === 'good') { \${end}; } });
            parentPort.on('message', (message) => log.push('second ' + message));
            parentPort.once('message', (message) => log.push('once ' + message));
            process.on('exit', () => { process.exitCode = log.join() === 'first bad,second bad,once bad,first good,second good' ? 5 : 6; });\`, { eval: true });
          worker.on('exit', (code) => { console.log(end, code); done(); });
          worker.postMessage('bad');
          worker.postMessage('good');
        });
    })();
  `,
  kind: 'worker-env',
  expectedPhysicalWorkers: 11,
} satisfies ParityCase;
