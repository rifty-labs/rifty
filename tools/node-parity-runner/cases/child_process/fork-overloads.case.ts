import type { ParityCase } from '../../src/types.ts';

/** `fork(modulePath[, args][, options])`: options stand where the arguments would. */
export default {
  setup: {
    files: {
      'project/argv.cjs': 'console.log(JSON.stringify(process.argv.slice(2)), process.env.MARK);',
    },
  },
  cwd: '/project',
  code: `
const { fork } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const options = { silent: true, env: { ...process.env, MARK: 'set' } };
const run = (name, ...args) => new Promise((resolve) => {
  let child;
  try { child = fork(...args); } catch (e) { console.log(name, e.name, e.code, e.message); return resolve(); }
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (code) => { console.log(name, code, out.trim(), JSON.stringify(child.spawnargs.slice(2))); resolve(); });
});
(async () => {
  await run('options', 'argv.cjs', options);
  await run('null', 'argv.cjs', null, options);
  await run('undefined', 'argv.cjs', undefined, options);
  await run('arguments', 'argv.cjs', ['a', 1], options);
  await run('execArgv', 'argv.cjs', ['a'], { ...options, execArgv: ['--no-warnings'] });
  await run('url', pathToFileURL(process.cwd() + '/argv.cjs'), options);
  await run('string', 'argv.cjs', 'abc', options);
  await run('number', 'argv.cjs', 5);
  await run('options string', 'argv.cjs', [], 'x');
  await run('options array', 'argv.cjs', [], []);
  await run('shell', 'argv.cjs', { ...options, shell: true });
  await run('no path', 5);
  await run('NUL', 'a\\0b');
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
} satisfies ParityCase;
