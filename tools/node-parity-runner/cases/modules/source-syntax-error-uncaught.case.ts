import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** The report of a program with a slip in it, or in a file it loads: a module's place is told here alone. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 14,
  cwd: '/project',
  setup: {
    files: {
      'project/slip.cjs': 'const a = 1;\nlet x = ;\n',
      'project/slip.mjs': 'const a = 1;\nlet x = ;\n',
      'project/good.cjs': 'const a = 1;',
      'project/good.mjs': 'export const a = 1;',
      'project/names.js': 'const require = 2; export const foo = ;',
      'project/untyped.js': 'export const a = 1;',
      'project/asks.cjs': "require('./slip.cjs');",
      'project/imports.mjs': "import './slip.mjs';",
      'project/both.cjs': "require('./slip.mjs');",
      'project/later.mjs': "await import('./slip.mjs?later');",
    },
  },
  code: `${RUN_NODE}
const show = (text) => clean(text).split('\\n').filter((line) => !line.startsWith('    at ')).join('\\n');
(async () => {
  for (const file of ['slip.cjs', 'slip.mjs', 'asks.cjs', 'imports.mjs', 'both.cjs', 'later.mjs']) await run([file], { show });
  for (const file of ['slip.cjs', 'slip.mjs', 'good.cjs', 'good.mjs', 'names.js', 'untyped.js']) await run(['--check', file], { show });
  await run(['-e', 'export const x: number = 42; console.log(x)'], { show });
  await run([], { input: 'export const x: number = 43; console.log(x)', show });
})();
`,
} satisfies ParityCase;
