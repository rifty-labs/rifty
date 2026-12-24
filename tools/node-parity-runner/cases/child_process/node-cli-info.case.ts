import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** `node --help` and `node --v8-options`: Node's text on a pipe, no program run. V8's first line is
 * the machine's processor, which rifty leaves out (compat process.md). */
export default {
  setup: {
    files: {
      'project/show.js': 'console.log("ran");',
      'project/pre.js':
        'console.log("preload", process.execArgv.join()); process.on("exit", (code) => console.log("exit", code));',
      'project/exits.js': 'process.nextTick(() => { console.log("tick"); process.exit(4); });',
      'project/a.env': 'NODE_OPTIONS=--no-deprecation',
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
const { createHash } = require('node:crypto');
const info = (args, NODE_OPTIONS) => new Promise((resolve) => {
  const env = { ...process.env, ...(NODE_OPTIONS && { NODE_OPTIONS }) };
  cp.execFile(process.execPath, args, { env }, (error, stdout, stderr) => {
    const text = clean(stdout.replace(/^(?:\\w+=\\d ?)+\\n/, ''));
    console.log(JSON.stringify([args, NODE_OPTIONS, error && error.code, clean(stderr), text.length, createHash('sha256').update(text).digest('hex')]));
    resolve(text);
  });
});
(async () => {
  console.log(await info(['--help']));
  console.log((await info(['--v8-options'])).slice(0, 2000));
  await info(['-h']);
  await info(['--help', '--v8-options', 'show.js']);
  await info(['--help', '--version']);
  await info(['--v8_options', '-e', 'console.log(1)', '-r', './nope.js']);
  // The options given are marked, of \`NODE_OPTIONS\` too.
  await info(['--no-warnings', '--throw-deprecation', '--title=x', '--help']);
  await info(['--help'], '--no-deprecation');
  await info(['--help', '--env-file=a.env']);
  // Printed by a started process: preloads run first, a failure to start wins.
  await info(['--help', '-r', './pre.js', 'show.js']);
  await info(['--help'], '-r ./pre.js');
  await info(['-r', './exits.js', '--help']);
  await info(['--input-type=module-typescript', '--help']);
  await info(['--help', '-e', 'console.log(1)', '-p']);
  await run(['-h', '-r', './nope.js'], { show: (text) => /MODULE_NOT_FOUND/.test(text) });
  await info(['--help'], '--bogus');
  await info(['--help', '--env-file=nope']);
  await info(['--help', '--no-help', 'show.js']);
  await info(['--v8-options', '--no-v8-options', '-p', '42']);
  await info(['--help', '--bogus']);
  await info(['--v8-options', '--check', '-e', '1']);
})();`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 15,
} satisfies ParityCase;
