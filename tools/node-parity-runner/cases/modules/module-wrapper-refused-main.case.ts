import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

const PARAMS = 'exports, require, module, __filename, __dirname';
const REFUSED = 'only text added after Module.wrapper[0] and before Module.wrapper[1]';

/**
 * A preload writes a wrapper that is not Node's own with an addition inside it. Declared (compat modules.md,
 * `node:module`): Node compiles any, rifty refuses by name, a plain CommonJS main and a typeless one that
 * reads as an ES module alike.
 */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 8,
  cwd: '/project',
  setup: {
    files: {
      'project/spaces.cjs': `require('module').wrap = (s) => '(function(${PARAMS}){{' + s + '\\n}})';`,
      'project/arrow.cjs': `require('module').wrap = (s) => '((${PARAMS}) => {{' + s + '\\n}})';`,
      'project/before.cjs':
        "const { wrapper } = require('module'); wrapper[0] = 'globalThis.marker = 1;' + wrapper[0] + '{'; wrapper[1] = '}' + wrapper[1];",
      'project/behind.cjs':
        "const { wrapper } = require('module'); wrapper[0] += '{'; wrapper[1] = '}\\n})// behind';",
      'project/plain.js': 'console.log("ran", typeof marker);',
      'project/shadow.js': 'const module = 1; console.log("ran", typeof marker);',
    },
  },
  code: `${RUN_NODE}
(async () => {
  for (const pre of ['spaces', 'arrow', 'before', 'behind'])
    for (const main of ['plain.js', 'shadow.js'])
      await run(['-r', './' + pre + '.cjs', main], { show: report });
})();
`,
  nodeDeclared: (stdout) =>
    stdout.replace(
      /^(\["-r","[^"]*","([^"]*)"\] undefined )\[0,null,"ran (?:number|undefined)\\n",\[\]\]$/gm,
      (_, run, main) =>
        `${run}${JSON.stringify([1, null, '', [`NotImplementedError: Not implemented: module.wrapper (<cwd>/${main}: ${REFUSED})`, "  feature: 'module.wrapper'", '}']])}`,
    ),
} satisfies ParityCase;
