import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** The report of a program with a slip in it, or in a file it loads: a module's place is told here alone. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 6,
  cwd: '/project',
  setup: {
    files: {
      'project/slip.cjs': 'const a = 1;\nlet x = ;\n',
      'project/slip.mjs': 'const a = 1;\nlet x = ;\n',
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
})();
`,
} satisfies ParityCase;
