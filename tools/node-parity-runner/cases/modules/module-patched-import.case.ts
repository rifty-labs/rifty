import type { ParityCase } from '../../src/types.ts';

/** `import` of a CommonJS file calls the `Module._load` of the moment and reads the module, not its answer. */
export default {
  kind: 'esm',
  setup: {
    files: {
      'a.cjs': "exports.a = 'a'; exports.b = require('./b.cjs');",
      'b.cjs': "module.exports = 'b';",
      'c.cjs': "exports.c = 'c';",
      'd.cjs': "exports.d = 'd';",
      'e.cjs': "exports.e = 'e';",
      'null.cjs': 'module.exports = null;',
      'undefined.cjs': 'module.exports = undefined;',
      'leaves.cjs': 'delete require.cache[__filename]; exports.left = 1;',
      'static.mjs': "import c from './c.cjs'; import { d } from './d.cjs'; export { c, d };",
      'node_modules/pk/index.js': "module.exports = 'pk';",
    },
  },
  code: `
import M, { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
const load = M._load;
const resolve = M._resolveFilename;
let seen = [];
M._load = function (request, parent, isMain) {
  seen.push([path.basename(request), typeof parent, isMain]);
  if (request === './b.cjs') return 'mocked b';
  if (request.endsWith('e.cjs')) return 'not read';
  return load.apply(this, arguments);
};
M._resolveFilename = function (request) { seen.push(['resolve ' + path.basename(request)]); return resolve.apply(this, arguments); };
const show = (label, value) => { console.log(label, JSON.stringify([value, seen])); seen = []; };
show('import()', (await import('./a.cjs')).default);
show('again', (await import('./a.cjs')).default);
show('required', require('./a.cjs'));
show('static', { ...(await import('./static.mjs')) });
show('package', (await import('pk')).default);
show('no module of its own', (await import('./e.cjs')).default);
for (const file of ['null', 'undefined', 'leaves']) {
  const { default: value } = await import(\`./\${file}.cjs\`);
  show(file, [value, value === undefined]);
}
show('builtin', typeof (await import('node:os')).default);
M._load = load;
M._resolveFilename = resolve;
show('put back', require('./b.cjs'));
`,
} satisfies ParityCase;
