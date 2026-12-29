import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** `--test-isolation=none`: Node imports the first file with no parent, as the program's main; the others as any import. */
const COMMON = `
const test = require('node:test');
const { basename } = require('node:path');
console.log(basename(__filename), require.main === module, basename(module.id), module.parent?.id, process.mainModule === module, basename(require.main?.filename ?? 'none'));
if (require.main === module) test('guarded', () => { throw new Error('regression'); });
`;
const MODULE = `
import test from 'node:test';
import { basename } from 'node:path';
console.log(basename(import.meta.filename), import.meta.main, process.mainModule === undefined);
if (import.meta.main) test('guarded', () => { throw new Error('regression'); });
`;

export default {
  setup: {
    files: {
      'project/a.cjs': COMMON,
      'project/b.cjs': COMMON,
      'project/a.mjs': MODULE,
      'project/b.mjs': MODULE,
      'project/then.mjs': "export function then() { throw new Error('called'); }",
      'project/then.cjs': "exports.then = () => { throw new Error('called'); };",
      'project/seen.cjs': `
const first = require.cache[require.resolve('./a.cjs')];
console.log('the main is the preloaded file', require.main === first, process.mainModule === first);`,
      'project/nested.cjs': `
try { require('node:module').runMain('./extra.cjs'); } catch (error) { console.log('caught', error.message); }`,
      'project/extra.cjs': "console.log(module.id, module.parent); throw new Error('nested');",
      'project/runs-nested.cjs': `
require('node:test').run({ files: ['./nested.cjs'], isolation: 'none' }).on('test:fail', (t) => console.log('fail', t.name)).resume();`,
      'project/redirect.cjs': `
require('node:module').registerHooks({
  resolve: (specifier, context, next) => next(context.parentURL === undefined ? specifier.replace('a.mjs', 'b.mjs') : specifier, context),
});`,
      'project/run.cjs': `
console.log('the program', require.main === module);
require('node:test').run({ files: ['./a.cjs', './b.cjs'], isolation: 'none' })
  .on('test:pass', (t) => console.log('pass', t.name)).on('test:fail', (t) => console.log('fail', t.name)).resume();`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
const none = '--test-isolation=none';
run(
  [['--test', none, 'a.cjs', 'b.cjs']],
  [['--test', none, 'a.mjs', 'b.mjs']],
  [['--test', none, 'a.cjs', 'b.mjs']],
  [['--test', none, 'a.mjs', 'b.cjs']],
  [['-r', './redirect.cjs', '--test', none, 'a.mjs']],
  [['run.cjs']],
  [['--test', none, 'then.mjs']],
  [['--test', none, 'then.cjs']],
  [['-r', './a.cjs', '--test', none, 'a.cjs', 'seen.cjs']],
  [['runs-nested.cjs']],
);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 10,
} satisfies ParityCase;
