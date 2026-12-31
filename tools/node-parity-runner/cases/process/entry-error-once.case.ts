import type { ParityCase } from '../../src/types.ts';

const TELL = (load: string) => `
let told = 0;
const tell = (kind) => (error, origin) =>
  console.log(kind, ++told, error.message, typeof origin === 'string' ? origin : '');
process.on('unhandledRejection', tell('unhandledRejection'));
process.on('uncaughtException', tell('uncaughtException'));
process.on('exit', (code) => console.log('exit', code, told));
queueMicrotask(() => console.log('microtask'));
setTimeout(() => console.log('timer'), 5);
${load}`;

/** The program's own error reaches its listeners once, after `--import` and under a replaced `_load` too. */
export default {
  setup: {
    files: {
      'project/setup.mjs': 'globalThis.ready = 1;',
      'project/load.cjs':
        "const M = require('module'); const load = M._load; M._load = function () { return load.apply(this, arguments); };",
      'project/hooks.cjs':
        "require('module').registerHooks({ load: (url, context, next) => next(url, context) });",
      'project/throws.cjs': TELL("throw new Error('cjs');"),
      'project/absent.cjs': TELL("require('./absent-module');").replace(
        'error.message',
        'error.code',
      ),
      'project/throws.mjs': TELL("throw new Error('esm');"),
      'project/later.mjs': TELL("await 1;\nthrow new Error('later');"),
    },
  },
  cwd: '/project',
  code: `
const { spawn } = require('node:child_process');
const one = (args) => new Promise((resolve) => {
  const child = spawn('node', args);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve('$ ' + args.join(' ') + '\\n' + out + code));
});
const runs = [];
for (const flags of [[], ['--import', './setup.mjs'], ['-r', './load.cjs'], ['--import', './load.cjs'], ['--import', './hooks.cjs']])
  for (const file of ['throws.cjs', 'absent.cjs', 'throws.mjs', 'later.mjs']) runs.push([...flags, file]);
(async () => { for (const run of runs) console.log(await one(run)); })();`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 20,
} satisfies ParityCase;
