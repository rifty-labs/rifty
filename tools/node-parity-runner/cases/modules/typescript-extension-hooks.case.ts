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
      'es.ts': 'export const es: number = 4;\n',
      'mixed.ts': 'export type T = number;\nexports.n = 4 as T;\n',
      'mixed.mjs': "import d, { n } from './mixed.ts'; export { d, n };\n",
      'no-default.ts': "export const q: number = 4;\nthrow new Error('body');\n",
      'no-default.mjs': "import d from './no-default.ts'; console.log('ran', d);\n",
      'twice.ts': 'exports.t = 1 as number;\n',
      'late.ts': 'export const l: number = 1;\n',
      'com.ts': 'exports.c = 1 as number;\n',
      'typed.ts': 'export type T = number;\nexports.n = 4 as T;\n',
      'of-mixed.cjs': "module.exports = require('./mixed.ts');\n",
      'of-typed.cjs': "module.exports = require('./typed.ts');\n",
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
// What the default handler names to \`_compile\`, also when it is registered for the suffix.
const real = M.prototype._compile;
delete require.extensions['.ts'];
for (const registered of [undefined, default_js]) {
  if (registered) require.extensions['.ts'] = registered;
  M.prototype._compile = function (code, name, format) {
    seen.push([name.slice(__dirname.length), format]);
    return real.call(this, code, name, format);
  };
  for (const id of registered ? ['./b.ts', './es.ts', './c.cts'] : ['./b.ts', './c.cts']) {
    delete require.cache[require.resolve(id)];
    show('default ' + id, () => JSON.stringify(require(id)));
  }
  M.prototype._compile = real;
}
for (const [text, format] of [
  ['exports.a = 1 as number;', 'commonjs-typescript'], ['export const a = 1 as number;', 'module-typescript'],
  ['exports.a = 1 as number;', 'typescript'], ['export const a = 1 as number;', 'typescript'],
  ['enum A {}', 'typescript'],
]) show('_compile ' + format, () => { const m = new M(__dirname + '/x.ts', null); m._compile(text, __dirname + '/x.ts', format); return m.exports.a; });
(async () => {
  for (const id of ['./b.ts', './m/b.ts', './c.cts']) console.log('import', id, Object.keys(await import(id)).join());
  // An \`export type\` is a type: the rest is CommonJS. A missing name is known before any body runs.
  console.log('mixed', JSON.stringify({ ...(await import('./mixed.mjs')) }));
  await import('./no-default.mjs').catch((e) => console.log('no default', e.name));
  delete require.extensions['.ts'];
  // The names of a CommonJS file are read once: from its raw text by \`require\` in another's
  // re-export, where \`export type\` hides them, or from the stripped one by its own \`import\`.
  for (const id of ['./of-mixed.cjs', './of-typed.cjs', './typed.ts'])
    console.log('names', id, Object.keys(await import(id)).join());
  delete require.cache[require.resolve('./b.ts')];
  show('hook gone', () => require('./b.ts'));
  // A hook registered after the file was loaded: \`import\` takes the module \`require.cache\` has now.
  show('before the hook', () => require('./twice.ts').t + require('./late.ts').l);
  delete require.cache[require.resolve('./twice.ts')];
  require.extensions['.ts'] = (module) => { module.exports = { t: 2 }; };
  show('after it', () => require('./twice.ts').t);
  await import('./twice.ts').then((m) => console.log('import after it', m.t, m.default === require('./twice.ts')));
  // An ES module that \`require\` loaded before the hook stays the module both have.
  show('late', () => require('./late.ts').l);
  await import('./late.ts').then((m) => console.log('import late', m.l, m === require('./late.ts')));
  // \`import\` compiles CommonJS TypeScript itself: neither the hook nor a replaced \`_compile\` sees it.
  M.prototype._compile = function (code, name) { return real.call(this, 'exports.c = 3', name); };
  await import('./com.ts').then((m) => console.log('import past hooks', m.c, require('./com.ts').c));
  M.prototype._compile = real;
  console.log(JSON.stringify(seen));
})();
`,
};

export default c;
