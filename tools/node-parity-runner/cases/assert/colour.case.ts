import type { ParityCase } from '../../src/types.ts';

/** A diff is coloured where Node's `shouldColorize(process.stderr)` says so. */
const c: ParityCase = {
  kind: 'child-worker',
  cwd: '/project',
  expectedPhysicalWorkers: 3,
  setup: {
    files: {
      'project/main.cjs': `const assert = require('assert');
for (const fn of [
  () => assert.deepStrictEqual({ a: 1, b: [1, 2] }, { a: 2, b: [1, 2] }),
  () => assert.strictEqual('a\\nb', 'a\\nc'),
  () => assert.notDeepStrictEqual([1], [1]),
]) try { fn(); } catch (e) { console.log(JSON.stringify(e.message)); }
`,
    },
  },
  code: `const { execFile } = require('node:child_process');
const run = (env) => new Promise((done) => execFile('node', ['main.cjs'], { env: { PATH: process.env.PATH, ...env } },
  (e, out) => done(JSON.stringify(env) + '\\n' + out)));
Promise.all([{}, { FORCE_COLOR: '1' }, { FORCE_COLOR: '1', NO_COLOR: '1' }].map(run))
  .then((all) => console.log(all.join('\\n')));
`,
};
export default c;
