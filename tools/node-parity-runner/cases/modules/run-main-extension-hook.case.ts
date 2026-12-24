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
      'project/plain.js':
        "export const x = 1;\nconsole.log('raw', import.meta.main, process.mainModule === undefined);\n",
      'project/entry.mjs': "console.log('mjs', import.meta.main);\n",
      'project/typed/package.json': '{"type":"module"}',
      'project/typed/main.js':
        "console.log('esm', import.meta.main, process.mainModule === undefined);\n",
      'project/commonjs.js': "module.exports = 'raw';\n",
      'project/view.tsx': 'raw;\n',
      'project/brew.coffee': "console.log('raw');\n",
      'project/typed/main.foo': "console.log('never');\n",
      'project/typed/dep.cjs':
        "console.log('dep', require.main === undefined, process.mainModule === undefined);\n",
      'project/imports.js': "import './typed/dep.cjs';\n",
      'project/runner.cjs': `
const M = require('module');
const own = require.extensions['.js'];
require.extensions['.js'] = (m) => { m.exports = 'hooked'; console.log('hook', m.id, m.filename.slice(__dirname.length)); };
const show = (n, f) => { let r; try { r = f(); } catch (e) { r = [e.name, e.code]; } console.log(n, JSON.stringify(r)); };
const [, , how, file] = process.argv;
const f = require('path').resolve(file);
if (how === 'default') require.extensions['.js'] = own;
// pirates: the default handler over a patched \`_compile\`; Node imports the main's own text.
if (how === 'pirates') require.extensions['.js'] = (m, name) => {
  const compile = m._compile;
  m._compile = function (text, name) { console.log('patched', m.id); return compile.call(this, text.replace('raw', 'compiled'), name); };
  own(m, name);
};
// The hook's text is an ES module: Node reads the main's file anew.
if (how === 'compiled') {
  require.extensions['.js'] = require.extensions['.tsx'] = require.extensions['.coffee'] = (m, name) => {
    console.log('compiled', m.id);
    m._compile("console.log('ran'); export {};", name);
  };
  process.on('uncaughtExceptionMonitor', (e) => console.log(e.name, e.code));
}
if (how === 'load' || how === 'default') show('load', () => {
  const value = M._load(f, null, true);
  return [value, value === require(f), f in require.cache, process.mainModule === undefined];
});
else show('runMain', () => M.runMain(file));
if (how === 'default') console.log(M.createRequire(__filename).main === undefined, require.main === module);
console.log('sync end');
`,
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 14,
  code: `
const { spawn } = require('node:child_process');
const run = (...args) => new Promise((resolve) => {
  spawn(process.execPath, ['runner.cjs', ...args], { stdio: 'inherit' }).on('close', resolve);
});
(async () => {
  for (const args of [
    ['load', './syntax.js'],
    ['runMain', './syntax.js'],
    ['runMain', './typed/main.js'],
    ['load', './plain.js'],
    ['runMain', './plain.js'],
    ['pirates', './plain.js'],
    ['default', './plain.js'],
    ['default', './entry.mjs'],
    ['runMain', 'plain.js'],
    ['compiled', './commonjs.js'],
    ['compiled', './view.tsx'],
    ['compiled', './brew.coffee'],
    ['compiled', './typed/main.foo'],
    ['default', './imports.js'],
  ]) console.log(await run(...args));
})();
`,
} satisfies ParityCase;
