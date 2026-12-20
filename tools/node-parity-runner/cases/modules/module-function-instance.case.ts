import type { ParityCase } from '../../src/types.ts';

// The members `npm init` reaches through promzard: `new Module(file, module)`,
// `_nodeModulePaths`, `prototype.require`, `_resolveFilename` (npm 11.21.3).
const c: ParityCase = {
  setup: {
    files: {
      'package.json': '{"imports":{"#dep":"./lib/dep.js"}}',
      'lib/dep.js': "module.exports = { v: 'dep' };",
      'lib/null-parent.js': "module.exports = { v: 'null-parent' };",
      'lib/plain-parent.js': "module.exports = { v: 'plain-parent' };",
      'lib/loaded.js': "module.exports = [require('pkg').v, module.filename === __filename];",
      'lib/broken/node_modules/pkg/package.json': '{"name":"pkg","exports":"./missing.js"}',
      'lib/node_modules/pkg/package.json': '{"name":"pkg","main":"main.js"}',
      'lib/node_modules/pkg/main.js': "module.exports = { v: 'pkg' };",
    },
  },
  code: `
    // Before any require('module'): Node's paths are read at startup.
    const early = [module.constructor.globalPaths.length > 0, (module.constructor._resolveLookupPaths('pkg', new module.constructor('x', null)) || []).length > 0];
    const M = require('module');
    const path = require('path');
    const rel = (p) => path.relative(__dirname, p);
    const code = (fn) => { try { return fn(); } catch (e) { return e.code; } };
    const blank = new M();
    const file = path.join(__dirname, 'lib', 'input.js');
    const mod = new M(file, module);
    const out = {
      blank: [Object.keys(blank), blank.id, blank.path, blank.filename, blank.loaded, blank.parent],
      keys: Object.keys(mod),
      fields: [mod.id === file, mod.path === path.dirname(file), mod.filename, mod.loaded, mod.children.length, mod.exports],
      linked: [mod.parent === module, module.children.includes(mod), mod instanceof M],
    };
    mod.loaded = true;
    mod.filename = file;
    mod.paths = M._nodeModulePaths(path.dirname(file));
    out.paths = mod.paths.slice(0, 3).map(rel);
    out.required = [mod.require('./dep').v, mod.require('pkg').v, mod.require('path') === path, mod.require('node:fs') === require('fs')];
    out.children = mod.children.map((c) => path.basename(c.filename));
    out.resolved = [rel(M._resolveFilename('./dep', mod)), rel(M._resolveFilename('pkg', mod)), M._resolveFilename('fs', mod), M._resolveFilename('node:fs', mod)];
    out.withPaths = [rel(M._resolveFilename('pkg', module, false, { paths: [path.join(__dirname, 'lib')] })), rel(require.resolve('pkg', { paths: [path.join(__dirname, 'lib')] })), rel(require.resolve('./dep.js', { paths: [path.join(__dirname, 'lib')] }))];
    out.errors = [code(() => mod.require('./nope')), code(() => mod.require('')), code(() => mod.require(1)), code(() => M._resolveFilename('pkg', module)), code(() => require.resolve('pkg', { paths: 'lib' }))];
    out.absolutePaths = [rel(require.resolve(path.join(__dirname, 'lib', 'dep.js'), { paths: [] })), rel(M._resolveFilename(path.join(__dirname, 'lib', 'dep.js'), module, false, { paths: [] }))];
    out.importsPaths = rel(require.resolve('#dep', { paths: [path.join(__dirname, 'lib', 'node_modules', 'pkg')] }));
    const plain = { id: file, filename: file };
    out.loadParents = [M._load(path.join(__dirname, 'lib', 'null-parent.js'), null, false).v, M._load(path.join(__dirname, 'lib', 'null-parent.js'), null, false).v, M._load('./plain-parent', plain, false).v, M._load('./dep', plain, false).v, Object.keys(plain)];
    out.compiled = new M(file, null)._compile('return 42 + typeof require;', file);
    out.early = early;
    const preset = new M('preset', null);
    preset.filename = path.join(__dirname, 'lib', 'preset.js');
    preset.paths = [path.join(__dirname, 'lib', 'node_modules')];
    preset.load(path.join(__dirname, 'lib', 'loaded.js'));
    out.preset = [rel(preset.filename), preset.paths.map(rel), preset.exports, preset.loaded];
    // require-from-string: \`require\` follows the module (its filename and paths), not the compiled name.
    const fromString = new M(file, module);
    fromString.filename = file;
    fromString.paths = M._nodeModulePaths(path.dirname(file));
    out.fromString = fromString._compile("return [require('./dep').v, require('pkg').v, require('path').relative(__dirname, require.resolve('./dep')), __dirname.endsWith('nested')];", path.join(__dirname, 'lib', 'nested', 'fake.js'));
    out.brokenFirst = [code(() => require.resolve('pkg', { paths: [path.join(__dirname, 'lib', 'broken'), path.join(__dirname, 'lib')] })), code(() => M._load(123, module, false))];
    out.nodeModulePaths = [M._nodeModulePaths('/'), M._nodeModulePaths('/a/node_modules/b'), M._nodeModulePaths('/a/b/'), M._nodeModulePaths('/node_modules')];
    out.lookup = [M._resolveLookupPaths('fs', mod), M._resolveLookupPaths('./x', mod).map(rel), M._resolveLookupPaths('./x', blank), M._resolveLookupPaths('pkg', mod).slice(0, 2).map(rel), M._resolveLookupPaths('pkg', blank).length === M.globalPaths.length];
    console.log(JSON.stringify(out));
  `,
};

export default c;
