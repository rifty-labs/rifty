import type { ParityCase } from '../../src/types.ts';

// Declared gaps (compat modules.md "node:module"): a patched `Module._nodeModulePaths` and a
// replaced `Module.prototype.load` throw `NotImplementedError` at the first load or resolve that
// would honour them; restored, the same requests work. `nodeDeclared` pins Node's reading and
// maps exactly it to rifty's gap.
const NODE_READING = {
  nodeModulePaths: ['extra', 'extra/node_modules/pkg/index.js', 'preloaded extra'],
  load: ['replaced', 'wrapped c2.js'],
};

const c: ParityCase = {
  setup: {
    files: {
      'lib/node_modules/pkg/index.js': "module.exports = 'app';",
      'extra/node_modules/pkg/index.js': "module.exports = 'extra';",
      'lib/a.js': "module.exports = require('pkg');",
      'lib/b.js': "globalThis.preloaded = 'preloaded ' + require('pkg');",
      'lib/sub/a2.js': "module.exports = require('pkg');",
      'lib/c.js': "module.exports = 'c';",
      'lib/c2.js': "module.exports = 'c2';",
      'lib/c3.js': "module.exports = 'c3';",
    },
  },
  code: `
    const M = require('module');
    const path = require('path');
    const gap = (fn) => { try { return fn(); } catch (e) { return e.name === 'NotImplementedError' ? e.message.split(' (')[0] : e.code || e.message; } };
    const out = {};
    const originalPaths = M._nodeModulePaths;
    M._nodeModulePaths = function (from) { return [path.join(__dirname, 'extra', 'node_modules'), ...originalPaths.call(this, from)]; };
    out.nodeModulePaths = [
      gap(() => require('./lib/a')),
      gap(() => path.relative(__dirname, require.resolve('pkg', { paths: [path.join(__dirname, 'lib')] }))),
      gap(() => { M._preloadModules([path.join(__dirname, 'lib', 'b.js')]); return globalThis.preloaded; }),
    ];
    M._nodeModulePaths = originalPaths;
    const originalLoad = M.prototype.load;
    M.prototype.load = function () { this.exports = 'replaced'; this.loaded = true; };
    const replaced = gap(() => require('./lib/c'));
    M.prototype.load = function (filename) { originalLoad.call(this, filename); this.exports = 'wrapped ' + path.basename(filename); };
    out.load = [replaced, gap(() => require('./lib/c2'))];
    M.prototype.load = originalLoad;
    out.restored = [require('./lib/sub/a2'), require('./lib/c3')];
    console.log(JSON.stringify(out));
  `,
  nodeDeclared: (stdout) => {
    const out = JSON.parse(stdout);
    if (
      JSON.stringify({ nodeModulePaths: out.nodeModulePaths, load: out.load }) !==
      JSON.stringify(NODE_READING)
    ) {
      throw new Error(`Node's reading changed: ${stdout}`);
    }
    out.nodeModulePaths = out.nodeModulePaths.map(() => 'Not implemented: module._nodeModulePaths');
    out.load = out.load.map(() => 'Not implemented: module.prototype.load');
    return `${JSON.stringify(out)}\n`;
  },
};

export default c;
