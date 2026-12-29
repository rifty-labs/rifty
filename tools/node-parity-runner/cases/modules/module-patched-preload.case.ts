import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A preload patches `Module` for the program (`node -r dd-trace/init app.js`): the main module and
 * every later preload go through the patched members; a child process starts with Node's.
 */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 9,
  cwd: '/project',
  setup: {
    files: {
      'project/trace.cjs': `
const M = require('module');
const path = require('path');
const name = (x) => typeof x === 'string' ? path.basename(x) : x === undefined ? '-' : x === null ? 'null' : x.id;
const { _load } = M;
console.log('preload', module.parent?.id, module.isPreloading, require.main === undefined);
M._load = function (request, parent, isMain) {
  // Node's own -e asks for it.
  if (request !== 'module') console.log('_load', name(request), path.basename(name(parent)), isMain);
  return request === 'virtual' ? 'virtual' : _load.apply(this, arguments);
};`,
      'project/second.cjs': "console.log('second', module.parent?.id);",
      'project/run-main.cjs': `
const M = require('module');
const { runMain } = M;
M.runMain = function () { console.log('runMain', arguments.length, require('path').basename(arguments[0])); return runMain.apply(this, arguments); };`,
      'project/no-main.cjs': "require('module').runMain = () => console.log('no main');",
      'project/main.cjs':
        "console.log('main', require('virtual'), require.main === module, module.id, module.isPreloading, process.mainModule === module);",
      'project/main.mjs':
        "import v from './dep.cjs'; console.log('esm main', v, process.mainModule === undefined);",
      'project/dep.cjs': "module.exports = 'dep';",
      'project/child.cjs':
        "try { console.log(require('virtual')); } catch (e) { console.log('clean', e.code); }",
    },
  },
  code: `${RUN_NODE}
(async () => {
  await run(['-r', './trace.cjs', 'main.cjs']);
  await run(['-r', './trace.cjs', '-r', './second.cjs', 'main.mjs']);
  await run(['--import', './trace.cjs', 'main.cjs']);
  await run(['-r', './run-main.cjs', '-r', './trace.cjs', 'main.cjs']);
  await run(['-r', './run-main.cjs', 'main.mjs']);
  await run(['-r', './no-main.cjs', 'main.cjs']);
  await run(['-r', './trace.cjs', '-e', 'console.log(require("virtual"))']);
  await run(['-r', './trace.cjs', 'none.cjs'], { show: (text) => /Cannot find module/.test(text) });
  const M = require('module');
  const { _load } = M;
  M._load = (request) => request === 'virtual' ? 'virtual' : _load(request, module, false);
  console.log('parent', require('virtual'));
  await run(['child.cjs']);
})();
`,
} satisfies ParityCase;
