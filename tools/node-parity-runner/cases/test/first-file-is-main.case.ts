import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** `--test-isolation=none`: Node imports the first file with no parent, as the program's main; the others as any import. */
const COMMON = `
const test = require('node:test');
const { basename } = require('node:path');
console.log(basename(__filename), require.main === module, basename(module.id), module.parent, process.mainModule === module, basename(require.main?.filename ?? 'none'));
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
);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 6,
} satisfies ParityCase;
