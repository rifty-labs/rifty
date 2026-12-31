import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/**
 * A file whose load ends the process behind its first `test()`, a test that writes: a sync throw,
 * CommonJS or a module, its absent or broken dependency, `process.exit()` — `before` runs, the body
 * and `after` never. A rejected top-level await ends no process: the test runs. The file itself is
 * the no-COI spec's (`no-coi-node-test-load-error.spec.ts`): a child here writes to no file its parent reads.
 */
const hooks = `test.before(() => console.log('before'));
test.after(() => console.log('after'));
test('writes', () => { console.log('body'); fs.writeFileSync('data.txt', 'changed'); });`;
const cjs = `const test = require('node:test');\nconst fs = require('node:fs');\n${hooks}`;
const esm = `import test from 'node:test';\nimport fs from 'node:fs';\n${hooks}`;
// No `after`: where its line falls among the report's is not the subject here.
const rejected = `import test from 'node:test';
import fs from 'node:fs';
test('writes', () => { console.log('body'); fs.writeFileSync('data.txt', 'changed'); });
await Promise.reject(new Error('rejected at load'));
`;

export default {
  setup: {
    files: {
      'project/throws.js': `${cjs}\nthrow new Error('at load');\n`,
      'project/absent.js': `${cjs}\nrequire('./absent-module');\n`,
      'project/broken.js': `${cjs}\nrequire('./broken-dep.js');\n`,
      'project/broken-dep.js': 'module.exports = ;\n',
      'project/exits.js': `${cjs}\nprocess.exit(3);\n`,
      'project/module.mjs': `${esm}\nthrow new Error('at load of a module');\n`,
      'project/rejected.mjs': rejected,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
// Not stderr: Node's source excerpt above a plain SyntaxError is not the subject here.
const load = (file) => new Promise((resolve) => {
  const child = cp.spawn('node', [file], { env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve('$ node ' + file + '\\n' + code + '\\n' + clean(out)));
});
const files = ['throws.js', 'absent.js', 'broken.js', 'exits.js', 'module.mjs', 'rejected.mjs'];
(async () => {
  for (const text of await Promise.all(files.map(load))) console.log(text);
})();`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 6,
} satisfies ParityCase;
