import type { ParityCase } from '../../src/types.ts';

/**
 * A program's own TypeScript hook gets the file as written — ts-node, tsx, `@babel/register`,
 * jest: `require` hands a registered suffix its raw text; `import` never asks the hook.
 */
const c: ParityCase = {
  kind: 'cjs',
  setup: {
    files: {
      'a.ts': 'enum Color { Red = 7 }\nmodule.exports = Color.Red as number;\n',
      // The hook's own fs read: the case's files sit at the fs root.
      'work/a.ts': 'enum Color { Red = 7 }\nmodule.exports = Color.Red as number;\n',
      'b.ts': 'module.exports = 2 as number;\n',
      'c.cts': 'module.exports = 3 as number;\n',
      'm/package.json': '{ "type": "module" }',
      'm/a.ts': 'enum Color { Red = 7 }\nmodule.exports = Color.Red as number;\n',
      'm/b.ts': 'export const b: number = 2;\n',
    },
  },
  code: `
const fs = require('node:fs');
const seen = [];
const lower = (text) => text.replace(/enum Color [^\\n]*/, 'const Color = { Red: 7 };').replace(/ as number/g, '');
const default_js = require.extensions['.js'];
// ts-node: the default .js handler, with this module's _compile replaced.
require.extensions['.ts'] = function (module, filename) {
  const compile = module._compile;
  module._compile = function (code, name) {
    seen.push([filename.slice(__dirname.length), code.includes('as number')]);
    return compile.call(this, lower(code), name);
  };
  return default_js(module, filename);
};
const show = (label, run) => { try { console.log(label, run()); } catch (e) { console.log(label, e.name, e.code); } };
show('hooked', () => require('./a.ts'));
show('cts without a hook', () => require('./c.cts'));
show('module scope', () => require('./m/a.ts'));
// pirates (@babel/register, jest): reads the file itself.
require.extensions['.ts'] = (module, filename) => module._compile(lower(fs.readFileSync(filename, 'utf8')), filename);
delete require.cache[require.resolve('./a.ts')];
show('own read', () => require('./a.ts'));
const M = require('node:module');
for (const [text, format] of [
  ['exports.a = 1 as number;', 'commonjs-typescript'], ['export const a = 1 as number;', 'module-typescript'],
  ['exports.a = 1 as number;', 'typescript'], ['export const a = 1 as number;', 'typescript'],
  ['enum A {}', 'typescript'],
]) show('_compile ' + format, () => { const m = new M(__dirname + '/x.ts', null); m._compile(text, __dirname + '/x.ts', format); return m.exports.a; });
(async () => {
  for (const id of ['./b.ts', './m/b.ts', './c.cts']) console.log('import', id, Object.keys(await import(id)).join());
  delete require.extensions['.ts'];
  delete require.cache[require.resolve('./b.ts')];
  show('hook gone', () => require('./b.ts'));
  console.log(JSON.stringify(seen));
})();
`,
};

export default c;
