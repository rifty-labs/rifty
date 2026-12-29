import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** The report of a program that imports a name nobody exports: the place, the words. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 6,
  cwd: '/project',
  setup: {
    files: {
      'project/m.mjs': 'export const a = 1;',
      'project/c.cjs': 'exports.a = 1;',
      'project/esm.mjs': "import { a } from './m.mjs';\nimport { b } from './m.mjs';\n",
      'project/cjs.mjs': "import { a, b as c } from './c.cjs';\n",
      'project/imports.cjs': "import('./esm.mjs');",
      'project/requires.cjs': "require('./esm.mjs');",
      'project/caught.cjs':
        "try { require('./cjs.mjs'); } catch (error) { console.log(error.message, error.stack.startsWith('SyntaxError: The')); }",
      'project/requires-cjs.cjs': "require('./cjs.mjs');",
    },
  },
  code: `${RUN_NODE}
const show = (text) => clean(text).split('\\n').filter((line) => !line.startsWith('    at ')).join('\\n');
(async () => {
  for (const file of ['esm.mjs', 'cjs.mjs', 'imports.cjs', 'requires.cjs', 'requires-cjs.cjs', 'caught.cjs']) await run([file], { show });
})();
`,
} satisfies ParityCase;
