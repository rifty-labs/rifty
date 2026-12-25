// Under a hook that passes on: what a program patched or imported before it stays.
const Module = require('node:module');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const file = (name, text) => writeFileSync(join(__dirname, name), text);
file('patched-a.cjs', "module.exports = 'file';");
file('patched-b.cjs', "module.exports = 'file';");
file('plain.cts', 'module.exports = 7;');
file('plain.mts', 'export const v = 8;');
file('kept.cjs', 'module.exports = {};');
file('other.cjs', 'module.exports = null;');
file('leaf-1.mjs', '');
file('leaf-2.mjs', '');
file('branch.mjs', "import './leaf-1.mjs';");
file('graph.mjs', "import './branch.mjs'; import './leaf-2.mjs';");
const kept = require('./kept.cjs');
const log = [];
Module.registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('./patched'))
      log.push(Object.isFrozen(context.conditions), Object.isFrozen(context.importAttributes));
    if (/leaf|branch|graph/.test(specifier)) log.push(specifier.split('/').pop());
    return next(specifier === './kept.cjs' ? './other.cjs' : specifier, context);
  },
});
console.log(
  'asked once',
  kept === require('./kept.cjs'),
  Module._load(join(__dirname, 'graph.mjs'), module, false)[Symbol.toStringTag],
);
require('./graph.mjs');
require.extensions['.cjs'] = (module) => {
  module.exports = 'handler';
};
(async () => {
  console.log((await import('./patched-a.cjs')).default, require('./patched-b.cjs'));
  console.log(require('./plain.cts'), require('./plain.mts').v);
  await import('./d.json', { with: { type: 'json' } });
  console.log(log.join());
})();
