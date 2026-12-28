import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** A preload wraps `Module.runMain` and calls Node's in it, at once or later: the main program is the same. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 12,
  cwd: '/project',
  setup: {
    files: {
      'project/wrap.cjs':
        "const M = require('module'); const { runMain } = M; M.runMain = function () { console.log('wrapped'); return runMain.apply(this, arguments); };",
      'project/late.cjs':
        "const M = require('module'); const { runMain } = M; M.runMain = function () { setImmediate(() => { console.log('later'); runMain.apply(this, arguments); }); };",
      // Behind the main program's start: Node has taken `runMain` already.
      'project/none-runs.cjs': "require('module').runMain = () => console.log('not run');",
      'project/ok.cjs':
        'console.log(require.main === module, process.mainModule === module, module.id, process.argv.length); process.exitCode = 3;',
      'project/throws.cjs': "console.log(require.main === module); throw new RangeError('cjs');",
      'project/pending.mjs':
        "console.log(import.meta.main, process.mainModule === undefined); process.on('exit', (code) => console.log('exit', code)); await new Promise(() => {});",
      'project/rejects.mjs':
        "console.log(import.meta.main); await Promise.reject(new RangeError('esm'));",
      'project/syntax.js': 'export const a = 1; console.log(import.meta.main, typeof require);',
      'project/typed.ts': 'const a: number = 1; console.log(a, require.main === module);',
    },
  },
  code: `${RUN_NODE}
const show = (text) => clean(text).split('\\n').filter((line) => /^\\w*Error|Warning/.test(line));
(async () => {
  for (const main of ['ok.cjs', 'throws.cjs', 'pending.mjs', 'rejects.mjs', 'syntax.js', 'typed.ts', 'none.cjs'])
    await run(['-r', './wrap.cjs', main], { show });
  for (const main of ['ok.cjs', 'pending.mjs']) await run(['-r', './late.cjs', main], { show });
  for (const main of ['ok.cjs', 'syntax.js']) await run(['--import', './none-runs.cjs', main], { show });
  await run(['-r', './wrap.cjs', '--import', './none-runs.cjs', 'ok.cjs'], { show });
})();
`,
} satisfies ParityCase;
