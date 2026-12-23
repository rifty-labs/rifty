import type { ParityCase } from '../../src/types.ts';

/** A Worker reads the `node` command line's options too: its `execArgv`, then `NODE_OPTIONS` of its
 * own env; the process-wide ones are its constructor's refusal. */
export default {
  setup: {
    files: {
      'project/show.cjs': `process.emitWarning('w', 'ExperimentalWarning');
        require('worker_threads').parentPort.postMessage([process.execArgv, globalThis.PRE,
          process.noDeprecation, process.listenerCount('warning')]);`,
      'project/pre.cjs': 'globalThis.PRE = (globalThis.PRE ?? 0) + 1;',
    },
  },
  cwd: '/project',
  code: `
    const { Worker } = require('node:worker_threads');
    const run = (options) => new Promise((resolve) => {
      try {
        const worker = new Worker('./show.cjs', { ...options, stderr: true });
        let message;
        let text = '';
        worker.stderr.on('data', (d) => { text += d; });
        worker.on('message', (m) => { message = m; });
        worker.on('error', (e) => { text += e; });
        worker.on('exit', () => resolve(JSON.stringify([message, /ExperimentalWarning: w/.test(text)])));
      } catch (e) { resolve(e.code + ' ' + e.message); }
    });
    (async () => {
      for (const execArgv of [[], ['--no-warnings', '--no-deprecation'],
        ['--disable-warning=ExperimentalWarning'], ['a', '--no-warnings'], [42],
        ['--max-old-space-size=100', '--title=x'], ['--bogus', '-e', '1'], ['--input-type=x']])
        console.log(JSON.stringify(execArgv), await run({ execArgv }));
      for (const NODE_OPTIONS of ['-r ./pre.cjs --no-warnings', '--max-old-space-size=100 --max_semi_space_size=8',
        '--stack-size=900', '--bogus', '--title=x', '"'])
        console.log(NODE_OPTIONS, await run({ env: { NODE_OPTIONS }, execArgv: [] }));
    })();
  `,
  kind: 'worker-env',
  expectedPhysicalWorkers: 7,
} satisfies ParityCase;
