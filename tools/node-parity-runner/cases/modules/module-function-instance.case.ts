import type { ParityCase } from '../../src/types.ts';

// The members `npm init` reaches through promzard: `new Module(file, module)`,
// `_nodeModulePaths`, `prototype.require`, `_resolveFilename` (npm 11.21.3), called on a parent
// whose `paths` are its file's own node_modules chain.
const c: ParityCase = {
  setup: {
    files: {
      'package.json': '{"imports":{"#dep":"./lib/dep.js"}}',
      'dep.js': "module.exports = { v: 'root' };",
      'lib/dep.js': "module.exports = { v: 'dep' };",
      'lib/..x.js': "module.exports = { v: 'local' };",
      'lib/node_modules/..x.js': "module.exports = { v: 'other' };",
      'lib/throws.js': "throw new Error('expected');",
      'node_modules/node_modules/a.js':
        "module.exports = [module.paths.slice(0, 2).map((p) => require('path').relative(__dirname, p)), module.require('pkg2').v];",
      'node_modules/pkg2/index.js': "module.exports = { v: 'pkg2' };",
      'lib/null-parent.js': "module.exports = { v: 'null-parent' };",
      'lib/plain-parent.js': "module.exports = { v: 'plain-parent' };",
      'lib/after-proto.js': "module.exports = module instanceof require('module');",
      'lib/node_modules/pkg/package.json': '{"name":"pkg","main":"main.js"}',
      'lib/node_modules/pkg/main.js':
        "module.exports = { v: 'pkg', own: module.require('./other').v, viaRecord: module.require('dep2').v };",
      'lib/node_modules/pkg/other.js': "module.exports = { v: 'other' };",
      'lib/node_modules/dep2/index.js': "module.exports = { v: 'dep2' };",
    },
  },
  code: `
    const M = require('module');
    const path = require('path');
    const rel = (p) => path.relative(__dirname, p);
    const code = (fn) => { try { return fn(); } catch (e) { return e.code || e.message; } };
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
    mod.id = file;
    mod.paths = M._nodeModulePaths(path.dirname(file));
    out.paths = mod.paths.slice(0, 3).map(rel);
    const pkg = mod.require('pkg');
    out.required = [mod.require('./dep').v, pkg.v, pkg.own, pkg.viaRecord, mod.require('path') === path, mod.require('node:fs') === require('fs'), mod.require('#dep').v];
    out.children = mod.children.map((c) => path.basename(c.filename));
    out.resolved = [rel(M._resolveFilename('./dep', mod)), rel(M._resolveFilename('pkg', mod)), M._resolveFilename('fs', mod), M._resolveFilename('node:fs', mod), rel(M._resolveFilename('#dep', mod)), rel(M._resolveFilename(path.join(__dirname, 'lib', 'dep.js'), mod))];
    out.errors = [code(() => mod.require('./nope')), code(() => mod.require('')), code(() => mod.require(1)), code(() => M._resolveFilename('pkg', module)), code(() => M._load(123, module, false)), code(() => M._load('fs', module, true) && 'loaded')];
    const plain = { id: file, filename: file };
    out.loadParents = [M._load(path.join(__dirname, 'lib', 'null-parent.js'), null, false).v, M._load('./plain-parent', plain, false).v, M._load('./dep', plain, false).v, Object.keys(plain)];
    out.compiled = new M(file, null)._compile('return 42 + typeof require;', file);
    out.odd = [mod.require('..x').v, code(() => M._resolveFilename('node:nope')), code(() => M._resolveFilename('node:nope', mod))];
    // A filename naming a directory: Node searches from its parent directory.
    const dirParent = new M(path.join(__dirname, 'lib'), null);
    dirParent.filename = dirParent.id;
    dirParent.paths = M._nodeModulePaths(__dirname);
    out.dirParent = [dirParent.require('./dep').v, rel(M._resolveFilename('./dep', dirParent))];
    const kids = [];
    kids.push = () => { throw new Error('guest push'); };
    out.pushed = [new M('kid', { children: kids }) instanceof M, kids.length];
    module.children.includes = () => { throw new Error('includes called'); };
    out.failedChild = [code(() => require('./lib/throws')) || 'thrown', module.children.some((c) => String(c.id).endsWith('throws.js'))];
    delete module.children.includes;
    out.nested = require('./node_modules/node_modules/a.js');
    // A replaced Module.prototype: new modules, constructed or loaded, inherit it.
    const originalProto = M.prototype;
    M.prototype = { ...originalProto };
    out.replacedProto = [new M(file, null)._compile('return 123', file), require('./lib/after-proto')];
    M.prototype = originalProto;
    out.nodeModulePaths = [M._nodeModulePaths('/'), M._nodeModulePaths('/a/node_modules/b'), M._nodeModulePaths('/a/b/'), M._nodeModulePaths('/node_modules')];
    console.log(JSON.stringify(out));
  `,
};

export default c;
