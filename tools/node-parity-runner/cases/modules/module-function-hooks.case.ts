import type { ParityCase } from '../../src/types.ts';

// The hook points are callable defaults (compat modules.md "node:module"): an explicit call
// honours a patched peer as Node does, but a file's own `require` never reads `_load` or
// `_resolveFilename`, and a bare request from another search list is a named gap. A patched
// `prototype._compile` is what the default `.js` handler calls (records inherit it), as Node. `nodeDeclared` pins Node's reading of each
// declared difference and maps exactly it to rifty's.
const NODE_READING = {
  fileRequire: ['dep', 'dep', 'virtual'],
  gaps: ['extra', 'lib/node_modules/pkg/index.js'],
};

const c: ParityCase = {
  setup: {
    files: {
      'lib/dep.js': "module.exports = { v: 'dep' };",
      'lib/third.js': "module.exports = 'third';",
      'lib/node_modules/pkg/index.js': "module.exports = 'app';",
      'extra/node_modules/pkg/index.js': "module.exports = 'extra';",
    },
  },
  code: `
    const M = require('module');
    const path = require('path');
    const gap = (fn) => { try { return fn(); } catch (e) { return e.name === 'NotImplementedError' ? e.message.split(' (')[0] : e.code || e.message; } };
    const out = {};
    const originalResolve = M._resolveFilename;
    const originalLoad = M._load;
    const originalCompile = M.prototype._compile;
    const arity = [];
    M._resolveFilename = function (request, parent, isMain, options) {
      arity.push(arguments.length);
      return originalResolve.call(this, request === 'alias' ? './lib/dep' : request, parent, isMain, options);
    };
    // Explicit calls go through the patched peer, as Node's do.
    out.explicit = [module.require('alias').v, M._load('alias', module, false).v, path.relative(__dirname, M._resolveFilename('alias', module))];
    // \`module.require\`'s call (Node's \`_load\` resolve cache skips the next).
    out.arity = arity[0];
    out.fileRequire = [gap(() => require('alias').v), gap(() => path.relative(__dirname, require.resolve('alias')) && 'dep')];
    M._resolveFilename = originalResolve;
    M._load = function (request, parent, isMain) { return request === 'virtual' ? 'virtual' : originalLoad.apply(this, arguments); };
    out.explicit.push(module.require('virtual'));
    out.fileRequire.push(gap(() => require('virtual')));
    M._load = originalLoad;
    M.prototype._compile = function (content, filename) { return originalCompile.call(this, content.replace('third', 'third-compiled'), filename); };
    out.compiled = require('./lib/third');
    M.prototype._compile = originalCompile;
    const file = path.join(__dirname, 'lib', 'input.js');
    const mod = new M(file, null);
    mod.filename = file;
    mod.paths = [path.join(__dirname, 'extra', 'node_modules'), ...M._nodeModulePaths(path.dirname(file))];
    out.gaps = [gap(() => mod.require('pkg')), gap(() => path.relative(__dirname, M._resolveFilename('pkg', module, false, { paths: [path.join(__dirname, 'lib')] })))];
    const fresh = new M(path.join(__dirname, 'lib', 'sub', 'fresh.js'), null);
    fresh.filename = fresh.id;
    fresh.paths = M._nodeModulePaths(path.dirname(fresh.id));
    out.restored = fresh.require('pkg');
    console.log(JSON.stringify(out));
  `,
  nodeDeclared: (stdout) => {
    const out = JSON.parse(stdout);
    const reading = { fileRequire: out.fileRequire, gaps: out.gaps };
    if (JSON.stringify(reading) !== JSON.stringify(NODE_READING)) {
      throw new Error(`Node's reading changed: ${stdout}`);
    }
    out.fileRequire = ['MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'];
    out.gaps = [
      'Not implemented: module._resolveFilename',
      'Not implemented: module._resolveFilename.options',
    ];
    return `${JSON.stringify(out)}\n`;
  },
};

export default c;
