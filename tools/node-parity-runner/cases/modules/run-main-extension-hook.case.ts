import type { ParityCase } from '../../src/types.ts';

/**
 * Node's `shouldUseESMLoader`: only `.mjs` or a `type: module` package sends a main to the ES
 * loader; any other main goes through `_load`, so a registered `.js` hook (@babel/register,
 * ts-node with `allowJs`) compiles a main written as an ES module.
 */
export default {
  setup: {
    files: {
      'project/syntax.js': "import 'node:fs';\nexport const jsx = <a/>;\n",
      'project/typed/package.json': '{"type":"module"}',
      'project/typed/main.js':
        "console.log('esm', import.meta.main, process.mainModule === undefined);\n",
      'project/runner.cjs': `
const M = require('module');
require.extensions['.js'] = (m) => { m.exports = 'hooked'; console.log('hook', m.id, m.filename.slice(__dirname.length)); };
const show = (n, f) => { let r; try { r = f(); } catch (e) { r = [e.name, e.code]; } console.log(n, JSON.stringify(r)); };
if (process.argv[2] === 'load') show('load', () => M._load(__dirname + '/syntax.js', null, true));
else show('runMain', () => M.runMain(process.argv[3]));
console.log('sync end');
`,
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  code: `
const { spawn } = require('node:child_process');
const run = (...args) => new Promise((resolve) => {
  spawn(process.execPath, ['runner.cjs', ...args], { stdio: 'inherit' }).on('close', resolve);
});
(async () => {
  for (const args of [['load'], ['runMain', './syntax.js'], ['runMain', './typed/main.js']]) console.log(await run(...args));
})();
`,
} satisfies ParityCase;
