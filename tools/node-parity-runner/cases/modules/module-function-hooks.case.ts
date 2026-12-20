import type { ParityCase } from '../../src/types.ts';

// Patching `Module.prototype.require`, `_load`, `_resolveFilename`, `prototype.load` or
// `prototype._compile` changes what \`require\` does (require-in-the-middle, coffeescript, pirates).
const c: ParityCase = {
  setup: {
    files: {
      'lib/dep.js': "module.exports = { v: 'dep' };",
      'lib/fresh.js': "module.exports = require('./dep').v + '-fresh';",
      'lib/second.js': "module.exports = 'second';",
      'lib/third.js': "module.exports = 'third';",
      'lib/fourth.js': "module.exports = 'fourth';",
      'lib/fifth.js':
        "module.exports = [require('path').relative(__dirname, module.paths[module.paths.length - 1]), require('pkg')];",
      'lib/node_modules/pkg/index.js': "module.exports = 'pkg';",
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

    const originalModuleLoad = M.prototype.load;
    M.prototype.load = function (filename) { log.push('module.load ' + path.basename(filename) + ' ' + this.loaded); return originalModuleLoad.call(this, filename); };
    out.second = require('./lib/second');
    M.prototype.load = originalModuleLoad;

    const originalCompile = M.prototype._compile;
    M.prototype._compile = function (content, filename) { log.push('compile ' + path.basename(filename)); return originalCompile.call(this, content.replace('third', 'third-compiled'), filename); };
    out.third = require('./lib/third');
    M.prototype._compile = originalCompile;

    const originalLoadMethod = M.prototype.load;
    M.prototype.load = function () { log.push('replaced load'); this.exports = 'replaced'; };
    out.replaced = [require('./lib/fourth'), require.cache[require.resolve('./lib/fourth')].loaded, require('./lib/fourth')];
    M.prototype.load = originalLoadMethod;

    const originalPaths = M._nodeModulePaths;
    M._nodeModulePaths = function (from) { return originalPaths.call(this, from).concat(path.join(__dirname, 'absent', 'node_modules')); };
    out.fifth = require('./lib/fifth');
    M._nodeModulePaths = originalPaths;

    M.prototype.require = function (id) { log.push('preload ' + this.id + ' ' + this.isPreloading + ' ' + id); return originalRequire.apply(this, arguments); };
    M._preloadModules(['path']);
    M.prototype.require = originalRequire;

    require('./lib/dep');
    out.log = log;
    console.log(JSON.stringify(out));
  `,
};

export default c;
