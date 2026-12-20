import type { ParityCase } from '../../src/types.ts';

// Patching `Module.prototype.require`, `_load`, `_resolveFilename` or `prototype._compile` changes
// what \`require\` does (require-in-the-middle, module-alias, pirates). A replaced
// `prototype.load` or `_nodeModulePaths` is a named gap: `module-function-gaps`.
const c: ParityCase = {
  setup: {
    files: {
      'lib/dep.js': "module.exports = { v: 'dep' };",
      'lib/fresh.js': "module.exports = require('./dep').v + '-fresh';",
      'lib/third.js': "module.exports = 'third';",
    },
  },
  code: `
    const M = require('module');
    const path = require('path');
    const log = [];
    const out = {};
    const originalRequire = M.prototype.require;
    M.prototype.require = function (id) { log.push('require ' + id); return originalRequire.apply(this, arguments); };
    out.viaRequire = require('./lib/dep').v;
    M.prototype.require = originalRequire;

    const originalLoad = M._load;
    M._load = function (request, parent, isMain) {
      log.push('load ' + request + ' ' + (parent === module) + ' ' + isMain);
      return request === 'virtual' ? { virtual: true } : originalLoad.apply(this, arguments);
    };
    out.virtual = require('virtual');
    out.fs = require('fs') === require('node:fs');
    out.fresh = require('./lib/fresh');
    M._load = originalLoad;

    const originalResolve = M._resolveFilename;
    M._resolveFilename = function (request, parent, isMain, options) {
      log.push('resolve ' + request + ' ' + isMain);
      const target = request === 'alias' ? './lib/dep' : request;
      return originalResolve.call(this, target, parent, isMain, options);
    };
    out.alias = [require('alias').v, path.relative(__dirname, require.resolve('alias')), require('node:fs') === require('fs')];
    M._resolveFilename = originalResolve;

    module.require = function (id) { log.push('own ' + id); return M.prototype.require.call(this, id); };
    out.own = require('./lib/dep').v;
    delete module.require;

    const originalCompile = M.prototype._compile;
    M.prototype._compile = function (content, filename) { log.push('compile ' + path.basename(filename)); return originalCompile.call(this, content.replace('third', 'third-compiled'), filename); };
    out.third = require('./lib/third');
    M.prototype._compile = originalCompile;

    M.prototype.require = function (id) { log.push('preload ' + this.id + ' ' + this.isPreloading + ' ' + id); return originalRequire.apply(this, arguments); };
    M._preloadModules(['path']);
    M.prototype.require = originalRequire;

    require('./lib/dep');
    out.log = log;
    console.log(JSON.stringify(out));
  `,
};

export default c;
