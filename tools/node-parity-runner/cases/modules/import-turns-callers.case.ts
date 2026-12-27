import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** An ES module's `import()` answers in the turn a CommonJS one does; a refused argument, at once. */
const files: Record<string, string> = {
  'project/package.json': '{}',
  'project/hooks.cjs':
    "require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c), load: (u, c, next) => next(u, c) });",
  'project/m.mjs': '',
  'project/c.cjs': '',
  'project/api.mjs': 'export const load = (a, b) => import(a, b);',
  'project/callers.cjs': `const esm = require('./api.mjs').load, cjs = (a, b) => import(a, b);
const ask = (tag, load, file) => load(file).then(() => console.log(tag, 'loaded'), (e) => console.log(tag, e.code));
(async () => {
  for (const file of ['./m.mjs', './m.mjs?v=1', './c.cjs', 'node:fs', './none.mjs']) {
    await Promise.all([ask('cjs ' + file, cjs, file), ask('esm ' + file, esm, file)]);
    await Promise.all([ask('esm ' + file, esm, file), ask('cjs ' + file, cjs, file)]);
  }
})();`,
  'project/first-exits.cjs': `const { load } = require('./api.mjs');
process.on('exit', (c) => console.log('exit', c));
import('./m.mjs?v=1').then(() => process.exit(3));
load('./m.mjs?v=1').then(() => console.log('esm'));`,
};
const refused = {
  symbol: 'Symbol()',
  text: '{ toString() { throw new RangeError("text"); } }',
  options: '"./m.mjs", 1',
  attributes: '"./m.mjs", { with: 1 }',
};
for (const [name, args] of Object.entries(refused))
  for (const [kind, load] of [
    ['cjs', '(a, b) => import(a, b)'],
    ['esm', 'require("./api.mjs").load'],
  ])
    files[`project/${name}-${kind}.cjs`] =
      `(${load})(${args}).catch((e) => console.log(e.name)); Promise.resolve().then(() => process.exit(3));`;
const programs = Object.keys(files).filter((f) => /(callers|exits|-cjs|-esm)\.cjs$/.test(f));
const runs = programs
  .map((f) => f.slice('project/'.length))
  .flatMap((f) => [[f], ['-r', './hooks.cjs', f]]);

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `${RUN_NODE}
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args); })();`,
} satisfies ParityCase;
