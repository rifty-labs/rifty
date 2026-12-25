import type { ParityCase } from '../../src/types.ts';

/** `--input-type` with a main guest code starts: the ES module loader refuses it, a CommonJS main runs. */
export default {
  setup: {
    files: {
      'project/esm.mjs': "console.log('esm ran');",
      'project/main.cjs': "console.log('cjs ran', require.main === module);",
      'project/main.ts': 'not read by Node here',
      'project/listen.cjs':
        "process.on('uncaughtException', (error, origin) => console.log('heard', error.code, error.message, origin));",
      'project/to-esm.cjs':
        "require.extensions['.ts'] = (module, file) => module._compile('export const a = 1; console.log(1)', file);",
      'project/to-cjs.cjs':
        "require.extensions['.ts'] = (module, file) => module._compile('console.log(\\'ts ran\\')', file);",
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 8,
  code: `
const { spawn } = require('node:child_process');
const run = (label, args) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--input-type=commonjs', ...args]);
  let out = '', err = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { err += chunk; });
  child.on('close', (code) => {
    console.log(label, code, JSON.stringify(out), /ERR_\\w+/.exec(err)?.[0]);
    resolve();
  });
});
const runMain = (file) =>
  "process.argv[1] = require('path').resolve('" + file + "'); require('module').runMain(); console.log('sync');";
(async () => {
  await run('runMain esm', ['-e', runMain('esm.mjs')]);
  await run('runMain cjs', ['-e', runMain('main.cjs')]);
  await run('listener', ['-r', './listen.cjs', '-e', runMain('esm.mjs')]);
  await run('hook to esm', ['-r', './to-esm.cjs', '-e', runMain('main.ts')]);
  await run('hook to cjs', ['-r', './to-cjs.cjs', '-e', runMain('main.ts')]);
  await run('entry, hook to esm', ['-r', './to-esm.cjs', 'main.ts']);
  await run('_load', ['-e', "require('module')._load(require('path').resolve('esm.mjs'), null, true); console.log('sync');"]);
  await run('import()', ['-e', "import('./esm.mjs').then(() => console.log('then'));"]);
})();
`,
} satisfies ParityCase;
