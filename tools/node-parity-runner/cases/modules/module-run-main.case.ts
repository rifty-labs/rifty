import type { ParityCase } from '../../src/types.ts';

/**
 * A runner that starts the user's script in its own process: `Module.runMain()` over a replaced
 * `process.argv[1]` (ts-node, spawn-wrap), `Module._load(file, null, true)` (pm2, nodemon's fork).
 */
export default {
  setup: {
    files: {
      'project/app/main.cjs': `
console.log(require.main === module, process.mainModule === module, module.id, module.parent, __filename === process.argv[1]);
console.log(require('./inner.cjs'), process.argv.slice(2), this === exports);
`,
      'project/app/inner.cjs':
        'module.exports = [require.main.filename === process.argv[1], module.id === __filename];',
      'project/app/entry.mjs':
        "import { inner } from './named.mjs'; console.log('esm', inner, import.meta.main); await 1; console.log('after');",
      'project/app/named.mjs': "export const inner = 'inner';",
      'project/app/syntax.js':
        "import { inner } from './named.mjs'; console.log('detected', inner, typeof module);",
      'project/app/throws.cjs': "throw new RangeError('from main');",
      'project/runner.cjs': `
const Module = require('module');
const path = require('path');
const [how, file, ...rest] = process.argv.slice(2);
process.argv = [process.argv[0], path.resolve(file), ...rest];
console.log(how, file);
try {
  const value = how === 'runMain' ? Module.runMain() : Module._load(process.argv[1], null, true);
  console.log('returned', typeof value, require.main === module);
} catch (e) { console.log(e.name, e.code, e.message.split('\\n')[0].split(__dirname).join('.')); }
`,
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
  code: `
const { spawn } = require('node:child_process');
const run = (how, file) => new Promise((resolve) => {
  spawn(process.execPath, ['runner.cjs', how, file, 'arg'], { stdio: 'inherit' }).on('close', resolve);
});
(async () => {
  for (const [how, file] of [
    ['runMain', 'app/main.cjs'],
    ['load', 'app/main.cjs'],
    ['runMain', 'app/entry.mjs'],
    ['runMain', 'app/syntax.js'],
    ['runMain', 'app/throws.cjs'],
    ['runMain', 'app/missing.cjs'],
    ['load', 'app/throws.cjs'],
  ]) console.log(await run(how, file));
})();
`,
} satisfies ParityCase;
