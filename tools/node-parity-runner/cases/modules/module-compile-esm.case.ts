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
      'plain/as-is.ts': 'export const v = 1;',
      'plain/imported.js': "module.exports = 'imported';",
      'plain/late.js': "module.exports = 'late';",
      'module/cjs.js': "module.exports = 'cjs text';",
      'plain/throws.ts': '1;',
      'plain/cycle.js': '1;',
      'plain/back.cjs':
        "try { require('./cycle.js'); exports.code = 'none'; } catch (e) { exports.code = e.code; }",
      'plain/twice.js': "import './twice.cjs'; export const c = 1;",
      'plain/twice.cjs': "const c = require('./twice.js'); exports.late = () => c.c;",
      'plain/dynamic.ts': 'export const q: number = 4; export default 5;',
      'plain/static.ts': 'export const q: number = 4; export default 5;',
      'plain/typed.mjs': "import * as ns from './static.ts'; export { ns };",
      'plain/emitted.ts': 'export const q: number = 4; export default 5;',
      'plain/emitted-static.ts': 'export const q: number = 4; export default 5;',
      'plain/emitted.mjs':
        "import d, * as ns from './emitted-static.ts'; export { d, ns }; export { default as again } from './emitted-static.ts';",
      'plain/emitted-required.ts': 'export const q: number = 4; export default 5;',
      'plain/emitted-required.mjs':
        "import d, * as ns from './emitted-required.ts'; export { d, ns };",
      'plain/unmarked.ts': 'export const q: number = 4;',
      'plain/no-default.ts': 'export const q: number = 4;',
      'plain/no-default-cjs.ts': 'export const q: number = 4;',
      'plain/no-default.mjs': "import d from './no-default.ts'; console.log('ran', d);",
      'plain/no-default-cjs.mjs':
        "export { default } from './no-default-cjs.ts'; console.log('ran');",
      'plain/required.ts': 'export const q: number = 4;',
      'plain/import-first.js': 'exports.q = 4;',
      'plain/renamed.ts': '1;',
      'plain/renamed.cjs':
        "try { require('./renamed.ts'); exports.code = 'none'; } catch (e) { exports.code = e.code; }",
      'plain/again.js': 'exports.a = 1;',
      'plain/again-back.cjs': "exports.seen = require('./again.js').a;",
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
    row('hashbang', [compile('h.js', '#!/usr/bin/env node\\nexports.v = 1;').exports, compile('hc.js', '#!x', 'commonjs').exports, Array.isArray(compile('hb.js', '\uFEFF#!x\\nexports.v = 1;'))]);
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

    // Node's own handler over a text that is JavaScript as it stands.
    Module._extensions['.ts'] = Module._extensions['.js'];
    row('typescript suffix as is', require('./plain/as-is'));

    // ES module syntax that is only a clash with the CommonJS wrapper's names.
    row('wrapper names', ['module', 'exports', 'require', '__filename', '__dirname'].map((name) =>
      compile('w-' + name + '.js', 'globalThis.w = 1; const ' + name + ' = 1;').tag));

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

    // Its \`_compile\` drops the format: the text alone tells, whatever the package says.
    Module._extensions['.js'] = (m, filename) => {
      const compile = m._compile;
      m._compile = function (content, name) { return compile.call(this, content, name); };
      js(m, filename);
    };
    row('no format passed on', [require('./module/cjs.js'), require('./typed/a.js')]);

    // The text runs once: its error is kept, and a \`require\` back into it is a cycle.
    Module._extensions['.ts'] = (m, filename) => m._compile("globalThis.runs = (globalThis.runs || 0) + 1; export {}; throw new Error('run ' + runs);", filename);
    row('throws once', [0, 0].map(() => { try { require('./plain/throws'); } catch (e) { return e.message; } }));
    Module._extensions['.js'] = (m, filename) => m._compile("import back from './back.cjs'; export const code = back.code;", filename);
    Module._extensions['.cjs'] = js;
    row('cycle', require('./plain/cycle.js'));

    // Its hook names the text otherwise: still a cycle.
    Module._extensions['.ts'] = (m, filename) => m._compile("import back from './renamed.cjs'; export const code = back.code;", filename + '.js');
    row('cycle under another name', require('./plain/renamed.ts'));

    // By hand over a module that has loaded: no cycle, its exports are there.
    Module._extensions['.js'] = js;
    require('./plain/again.js');
    const again = require.cache[at('plain/again.js')];
    again._compile("import back from './again-back.cjs'; export const seen = back.seen;", again.filename);
    row('compiled again', again.exports.seen);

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

    // One ES module cache: an earlier \`import\` of the file answers, a later one gets the text's.
    (async () => {
      // Its CommonJS text in a cycle while an \`import\` runs the file's own ES module text: no ES module cycle.
      Module._extensions['.js'] = (m, filename) => filename.endsWith('twice.js')
        ? m._compile("const d = require('./twice.cjs'); const c = exports.c = 1;", filename)
        : js(m, filename);
      const pending = import('./plain/twice.js');
      row('hook beside an import', [require('./plain/twice.js'), Object.keys(await pending)]);
      Module._extensions['.js'] = js;
      Module._extensions['.ts'] = (m, filename) => m._compile('export const q = 4; export default 5;', filename);
      const { ns } = await import('./plain/typed.mjs');
      row('import of what a hook compiled', [(await import('./plain/dynamic.ts')).q, { ...ns }]);

      const outcome = (request) => import(request).then((loaded) => ({ ...loaded }), (e) => [e.name, e.code]);
      Module._extensions['.ts'] = (m, filename) => m._compile('export const q = 4;', filename);
      row('no default', await outcome('./plain/no-default.mjs'));
      // ts-node's default output.
      Module._extensions['.ts'] = (m, filename) => m._compile("Object.defineProperty(exports, '__esModule', { value: true }); exports.q = 4; exports.default = 5;", filename);
      row('import of CommonJS output', [await outcome('./plain/emitted.ts'), await outcome('./plain/emitted.mjs')]);
      require('./plain/emitted-required.ts');
      row('import of required CommonJS output', [await outcome('./plain/emitted-required.mjs'), await outcome('./plain/emitted-required.ts')]);
      Module._extensions['.ts'] = (m, filename) => m._compile('exports.q = 4;', filename);
      row('unmarked CommonJS output', (await outcome('./plain/unmarked.ts')).q);
      Module._extensions['.ts'] = (m, filename) => m._compile("Object.defineProperty(exports, '__esModule', { value: true }); exports.q = 4;", filename);
      row('CommonJS output, no default', await outcome('./plain/no-default-cjs.mjs'));
      // The hook's module once \`require\` has loaded it.
      Module._extensions['.ts'] = (m, filename) => m._compile("export const q = 'hook';", filename);
      row('import after require', [require('./plain/required.ts').q, await outcome('./plain/required.ts')]);
      Module._extensions['.js'] = (m, filename) => m._compile('export const q = 4;', filename);
      row('import before require', await outcome('./plain/import-first.js'));
      Module._extensions['.js'] = js;

      await import('./plain/imported.js');
      const over = (name) => {
        const m = new Module(at(name), module);
        m._compile("export const v = 'text'; console.log('ran');", at(name));
        return m.exports;
      };
      row('over an imported file', over('plain/imported.js'));
      row('before its import', [over('plain/late.js'), require('./plain/late.js'), await import('./plain/late.js')]);
    })();
  `,
};

export default c;
