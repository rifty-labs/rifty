import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A preload writes `Module.wrapper` / `Module.wrap`: a typeless main is compiled by the wrapper
 * (Node `wrapSafe`, no syntax detection), so ES module text is refused, a top-level `const module`
 * in a wrapped block runs. Under `--import`, after the main started, or by name (`.mjs`), it is not.
 */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 20,
  cwd: '/project',
  setup: {
    files: {
      'project/arr.cjs':
        "const M = require('module'); M.wrapper[0] += 'var marker=1;{'; M.wrapper[1] = '}' + M.wrapper[1];",
      'project/fn.cjs':
        "const M = require('module'); const w = M.wrap; M.wrap = (s) => w('var marker=1;{' + s + '\\n}');",
      'project/tail.cjs':
        "const M = require('module'); M.wrapper[1] = '\\nconsole.log(\"tail\");' + M.wrapper[1];",
      // Written back before the main: Node's `patched` stays.
      'project/back.cjs':
        "const M = require('module'); const w = M.wrap; M.wrap = (s) => w(s); M.wrap = w;",
      'project/back0.cjs':
        "const M = require('module'); const h = M.wrapper[0]; M.wrapper[0] += 'var marker=1;'; M.wrapper[0] = h;",
      'project/late.cjs':
        "const M = require('module'); setTimeout(() => { M.wrapper[0] += 'var marker=1;{'; M.wrapper[1] = '}' + M.wrapper[1]; });",
      'project/plain.js': 'console.log("plain.js", typeof marker, typeof module, typeof require);',
      'project/plain.cjs': 'console.log("plain.cjs", typeof marker, typeof module);',
      'project/shadow.js': 'const module = 123; console.log("shadow.js", typeof marker, module);',
      'project/exp.js': 'export const x = 3; console.log("exp.js ran", typeof marker);',
      'project/meta.js': 'console.log("meta.js ran", typeof import.meta);',
      'project/esm.mjs': 'export const x = 3; console.log("esm.mjs", typeof marker);',
      'project/bare': 'const require = 1; console.log("bare", typeof marker, require);',
      'project/pkg/package.json': '{"name":"app","version":"1.0.0"}',
      'project/pkg/main.js': 'console.log("pkg/main.js", typeof marker, typeof module);',
      'project/pkg/exp.js': 'export default 1; console.log("pkg/exp.js ran");',
    },
  },
  code: `${RUN_NODE}
// A refusal: its error classes; else the whole stderr.
const show = (text) => {
  const errors = clean(text).split('\\n').filter((line) => /^\\w*Error/.test(line));
  return errors.length ? errors.map((line) => line.split(':')[0]) : clean(text);
};
(async () => {
  for (const pre of ['./arr.cjs', './fn.cjs'])
    for (const main of ['plain.js', 'plain.cjs', 'pkg/main.js', 'shadow.js', 'exp.js']) await run(['-r', pre, main], { show });
  for (const main of ['meta.js', 'bare', 'pkg/exp.js', 'esm.mjs']) await run(['-r', './arr.cjs', main], { show });
  await run(['-r', './tail.cjs', 'exp.js'], { show });
  await run(['-r', './back.cjs', 'exp.js'], { show });
  await run(['-r', './back0.cjs', 'shadow.js'], { show });
  await run(['-r', './late.cjs', 'shadow.js'], { show });
  await run(['shadow.js'], { show, env: { NODE_OPTIONS: '--require ./arr.cjs' } });
  await run(['--import', './arr.cjs', 'shadow.js'], { show });
})();
`,
  // Declared: a CommonJS compile error is the loader's `ModuleLoadError` SYNTAX_ERROR
  // (backlog runtime-js/module-compile-error-node-syntax-error).
  nodeDeclared: (stdout) => stdout.replace(/"SyntaxError"/g, '"ModuleLoadError"'),
} satisfies ParityCase;
