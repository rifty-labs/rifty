import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** `node --help` and `node --v8-options`: Node's text on a pipe, exit 0, no program run. V8's first
 * line is the machine's processor, which rifty leaves out (compat process.md). */
export default {
  setup: { files: { 'project/show.js': 'console.log("ran");' } },
  cwd: '/project',
  code: `${RUN_NODE}
const { createHash } = require('node:crypto');
const texts = {};
const info = (args) => new Promise((resolve) => {
  cp.execFile(process.execPath, args, (error, stdout, stderr) => {
    const text = clean(stdout.replace(/^(?:\\w+=\\d ?)+\\n/, ''));
    texts[args.join(' ')] = text;
    console.log(JSON.stringify([args, error && error.code, clean(stderr), text.length, createHash('sha256').update(text).digest('hex')]));
    resolve(text);
  });
});
(async () => {
  console.log(await info(['--help']));
  console.log((await info(['--v8-options'])).slice(0, 2000));
  await info(['-h']);
  // Node's order, whatever the line's; the program and its options are not read.
  await info(['--help', '--v8-options', 'show.js']);
  await info(['--help', '--version']);
  await info(['--v8_options', '-e', 'console.log(1)', '--import', './nope.mjs']);
  // The options given are marked.
  await info(['--no-warnings', '--expose-gc', '--title=x', '--help']);
  await info(['--no-help', 'show.js']);
  await info(['--help', '--bogus']);
  await info(['--v8-options', '--check', '-e', '1']);
})();`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
} satisfies ParityCase;
