import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** `Require stack` of a missing module: every file on the way, the nearest first. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 10,
  cwd: '/project',
  setup: {
    files: {
      'project/main.js': `
const show = (label, fn) => { try { fn(); } catch (e) { console.log(label, e.code, JSON.stringify([e.message, e.requireStack]).split(__dirname).join('.')); } };
show('deep', () => require('./a'));
show('package', () => require('./lib/uses'));
show('resolve', () => require('./b-late').find());
show('resolve paths', () => require('./b-late').findIn());
show('module.require', () => require('./b-late').byModule());
show('createRequire', () => require('module').createRequire(__dirname + '/lib/x.js')('./nope'));
show('createRequire itself', () => require('module').createRequire(__dirname + '/ghost.js')(__dirname + '/ghost.js'));
show('no module', () => require('module')._resolveFilename('nope', { id: 'x', parent: module }));
show('again', () => require('./a'));
show('own', () => require('./nope'));
import('./dep.cjs').catch((e) => console.log('import', e.code, JSON.stringify(e.requireStack).split(__dirname).join('.')));`,
      'project/a.js': "require('./b');",
      'project/b.js': "require('./nope');",
      'project/b-late.js':
        "exports.find = () => require.resolve('./nope'); exports.findIn = () => require.resolve('nope', { paths: [__dirname] }); exports.byModule = () => module.require('nope');",
      'project/dep.cjs': "require('./b');",
      'project/lib/uses.js': "require('pkg');",
      'project/node_modules/pkg/index.js': "require('missing-peer');",
      'project/uncaught.js': "require('./a');",
      'project/esm.mjs': "import './dep.cjs';",
      // A file whose names `import` read before it ran has no parent, though a `require` runs it.
      'project/reexport.mjs': "import 'reexport';",
      'project/node_modules/reexport/index.js':
        "module.exports = require('./lib/main'); console.log(module.children.length);",
      'project/node_modules/reexport/lib/main.js':
        "console.log(module.parent?.id); try { require('./deep'); } catch (e) { console.log(e.requireStack.length); }",
      'project/node_modules/reexport/lib/deep.js':
        "console.log(module.parent === require.cache[require.resolve('./main')]); require('nope');",
      'project/two.mjs': "import './first.cjs'; import './second.cjs';",
      'project/first.cjs':
        "const show = () => { try { require('./second.cjs'); } catch (e) { console.log(e.requireStack.length, module.children.length); } }; show(); show(); process.exit();",
      'project/second.cjs': "console.log(module.parent?.id === undefined); require('./nope');",
      'project/hooks.cjs':
        "require('module').registerHooks({ resolve: (s, c, next) => next(s, c) });",
    },
  },
  code: `${RUN_NODE}
const show = (text) => clean(text).split('\\n').filter((line) => /^\\w*Error|^Require|^- /.test(line));
(async () => {
  await run(['main.js']);
  await run(['uncaught.js'], { show });
  await run(['esm.mjs'], { show });
  await run(['reexport.mjs']);
  await run(['node_modules/reexport/index.js'], { show });
  await run(['two.mjs'], { show });
  await run(['-r', './hooks.cjs', 'main.js']);
  await run(['-r', './hooks.cjs', 'reexport.mjs']);
  await run(['-r', './hooks.cjs', 'two.mjs'], { show });
  await run(['-e', "require('./a')"], { show });
})();
`,
} satisfies ParityCase;
