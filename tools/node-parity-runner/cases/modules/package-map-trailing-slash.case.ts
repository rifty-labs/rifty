import type { ParityCase } from '../../src/types.ts';

/** A request ending in `/` never takes an exact `exports` key, and `*` stands for at least one character. Apart from `package-self-import`: Node warns DEP0155 on stderr. */
export default {
  code: String.raw`const { createRequire } = require('node:module');
const load = (dir, id) => { try { return createRequire(__dirname + dir)(id); } catch (e) { return e.code; } };
(async () => {
  for (const id of ['pkg/feature/', 'pkg/feature/x', 'pkg/']) {
    console.log(id, load('/x.js', id), await import(id).then((m) => m.default, (e) => e.code));
  }
})();
`,
  setup: {
    files: {
      'node_modules/pkg/package.json': JSON.stringify({
        name: 'pkg',
        exports: { './feature/': null, './*': './ok.cjs' },
      }),
      'node_modules/pkg/ok.cjs': "module.exports = 'ok';",
    },
  },
} satisfies ParityCase;
