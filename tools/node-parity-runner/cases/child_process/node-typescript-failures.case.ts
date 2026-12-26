import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** What an `uncaughtException` listener reads of a `node -e` text that does not compile or strip,
 * and whose `process` warns of `--experimental-transform-types`. */
export default {
  setup: {
    files: {
      'project/caught.cjs': `process.on('uncaughtException', (e) => {
  console.log(JSON.stringify(e.stack.split('\\n    at ')[0].replace(/ \\[ERR_\\w+\\]/, '')), e.code);
});`,
      'project/sites.cjs': `Error.prepareStackTrace = (_, sites) => sites;
process.on('uncaughtException', (e) => console.log(e.name, e.message));`,
      'project/throwing-stack.cjs': `Error.prepareStackTrace = () => { throw new Error('from prepare'); };
process.on('uncaughtException', (e) => console.log(e.name, e.message));`,
      'project/warning-throws.mjs': `process.emitWarning = () => { throw new Error('from warning'); };
process.on('uncaughtException', (e, origin) => console.log(origin, e.message));`,
      'project/refused.mjs': `process.on('uncaughtException', (e, origin) => {
  console.log(origin, e.stack.match(/TypeScript enum.*/)?.[0]);
});`,
      'project/enum.ts': 'enum E { A = 2 }\nconsole.log("enum", E.A);',
      'project/other-process.cjs': `const own = process;
globalThis.process = { emitWarning() { throw new Error('not the process'); } };
require('./enum.ts');
globalThis.process = own;`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  const show = (err) => clean(err).match(/Transform Types.*$/mg);
  const caught = ['-r', './caught.cjs'];
  for (const source of ['let a = ;', 'const value /* hello */: number', 'const value /* hello */;', 'new.target',
    'let s = 1; await 1; enum', 'let a = 1;\\r\\n\\tlet b = ;\\r\\n', 'await (1', 'foo(1 2)', 'let a = ', 'let a = 1; let a: number = 2'])
    await run([...caught, '-e', source], { show });
  await run([...caught, '--input-type=commonjs', '-e', 'let a = ;'], { show });
  await run([...caught, '--no-strip-types', '-e', 'let a: number = 1'], { show });
  await run([...caught, '--input-type=commonjs-typescript', '-e', 'let a: = 1'], { show });
  for (const file of ['./sites.cjs', './throwing-stack.cjs'])
    for (const flags of [[], ['--input-type=commonjs']])
      await run(['-r', file, ...flags, '-e', 'let a = ;'], { show });
  await run(['--experimental-transform-types', '--import', './warning-throws.mjs', '-e', 'export const x: number = 3; console.log(x)'], { show });
  await run(['--import', './refused.mjs', '-e', 'import fs from "fs"; enum A { B }'], { show });
  await run(['--experimental-transform-types', 'other-process.cjs'], { show });
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 20,
} satisfies ParityCase;
