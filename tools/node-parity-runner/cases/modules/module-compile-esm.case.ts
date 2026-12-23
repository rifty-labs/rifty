import type { ParityCase } from '../../src/types.ts';

// `Module.prototype._compile` with ES module text, as Next.js compiles `next.config.ts`:
// Node detects the syntax without a format and loads the module as `require(esm)` does.
const c: ParityCase = {
  setup: {
    files: {
      'package.json': '{}',
      'dep.mjs': "export const dep = 'dep'; export default 'default';",
      'dep.cjs': "exports.named = 'cjs';",
      'typed/package.json': '{"type":"commonjs"}',
      'typed/a.js': 'export const a = 1;',
      'plain/a.js': "module.exports = 'plain';",
      'plain/b.cjs': "module.exports = 'cjs';",
      'plain/loaded.js': "module.exports = 'loaded';",
      'plain/esm.js': "export default 'esm';",
      'module/package.json': '{"type":"module"}',
      'module/a.js': "export default 'typed';",
      'typescript.ts': 'export const v: number = 1;',
      'plain/hooked.js': '1;',
      'plain/hooked.data': '1;',
    },
  },
  code: `
    const Module = require('module');
    const path = require('path');
    const at = (...p) => path.join(__dirname, ...p);
    const text = (e) => [e.name, e.code, String(e.message).split('\\n')[0].split(__dirname).join('.')];
    const compile = (name, source, ...format) => {
      const m = new Module(at(name), module);
      m.filename = at(name);
      m.paths = Module._nodeModulePaths(__dirname);
      try {
        const returned = m._compile(source, at(name), ...format);
        return { returned, tag: Object.prototype.toString.call(m.exports), exports: { ...m.exports }, loaded: m.loaded };
      } catch (e) { return text(e); }
    };
    const row = (label, value) => console.log(label, JSON.stringify(value));

    row('config', compile('next.config.compiled.js', "import { dep } from './dep.mjs';\\nconst config = { dep };\\nexport default config;"));
    row('imports', compile('i.js', "import d, * as ns from './dep.mjs'; import { named } from './dep.cjs'; export { d, named }; export const keys = Object.keys(ns);"));
    row('meta', compile('meta.js', "export const same = [import.meta.filename, import.meta.dirname].map((p) => p.length); export const url = import.meta.url.startsWith('file:///');").exports.url);
    row('format module', compile('m.js', 'export const value = 123;', 'module'));
    row('format module, no syntax', compile('n.js', 'globalThis.seen = typeof module;', 'module').exports);
    row('seen', globalThis.seen);
    row('format commonjs', compile('c.js', 'exports.v = typeof module;', 'commonjs'));
    row('format commonjs, esm text', Array.isArray(compile('ce.js', 'export const v = 1;', 'commonjs')));
    row('no known format', [compile('fn.js', 'exports.v = 1;', null), compile('fj.js', 'exports.v = 1;', 'json')]);
    row('commonjs', compile('cc.js', "exports.v = typeof module; return 'returned';"));
    row('module.exports name', compile('me.js', "const f = { own: true }; export { f as 'module.exports' }; export default 1;").exports);
    row('top-level await', compile('tla.js', 'export const v = await 1;')[1]);
    row('throws', compile('t.js', "export const v = 1; throw new RangeError('from the module');"));
    row('syntax error', Array.isArray(compile('s.js', 'export const = 1;')));
    row('missing import', Array.isArray(compile('x.js', "import './missing.mjs'; export {};")));

    // The same name again: Node's ES module cache answers.
    row('again', compile('m.js', 'export const value = 456;', 'module').exports);

    // A file \`require\` loaded as CommonJS: \`require.cache\` keeps it, the text is its ES module.
    require('./plain/loaded.js');
    row('over a loaded file', [compile('plain/loaded.js', 'export const v = 11;').exports, require('./plain/loaded.js')]);

    // The text is JavaScript already, whatever the file's suffix (ts-node with "module": "ESNext").
    Module._extensions['.ts'] = (m, filename) => m._compile('export const v = 1;', filename);
    row('typescript suffix', [require('./typescript'), compile('t.tsx', 'export const v = 2;', 'module').exports]);

    // A package that says commonjs is not detected.
    try { require('./typed/a.js'); } catch { row('typed', 'refused'); }

    // A hook that hands Node ES module text.
    const formats = [];
    const own = Module.prototype._compile;
    Module.prototype._compile = function (content, filename, format) {
      formats.push([path.relative(__dirname, filename), format]);
      return own.call(this, content, filename, format);
    };
    require('./plain/a.js');
    require('./plain/b.cjs');
    try { require('./typed/a.js'); } catch {}
    Module.prototype._compile = own;
    row('formats', formats);

    // A hook that hands the file to Node's handler with its own \`_compile\` (pirates, Next.js).
    const js = Module._extensions['.js'];
    Module._extensions['.js'] = (m, filename) => {
      const compile = m._compile;
      m._compile = function (content, name, format) {
        return compile.call(this, content.replace("default '", "default '" + format + ' '), name, format);
      };
      js(m, filename);
    };
    for (const name of ['./plain/esm.js', './module/a.js']) row(name, [require(name).default, require(name) === require(name)]);

    // Hooks as pirates installs them: the text they compile is ES module text.
    const hook = (m, filename) => m._compile("export const from = '" + path.basename(filename) + "'; export default typeof module;", filename);
    Module._extensions['.js'] = Module._extensions['.data'] = hook;
    for (const name of ['./plain/hooked.js', './plain/hooked.data']) {
      try {
        const value = require(name);
        row(name, [value, value === require(name), Object.keys(require.cache[require.resolve(name)].exports)]);
      } catch (e) { row(name, text(e)); }
    }
    Module._extensions['.js'] = js;
  `,
};

export default c;
