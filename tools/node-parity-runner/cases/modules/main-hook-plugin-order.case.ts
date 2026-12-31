import type { ParityCase } from '../../src/types.ts';
import { mainHookCase } from './main-hook-programs.ts';

/**
 * A preload starts `import()` of a plugin that sets a flag; the main reads it. Node instantiates an
 * import two turns later per level of its static imports: the plugin runs first under a deeper main.
 */
const JS = 'const js = require.extensions[".js"];';
const hook = (plugin: string) =>
  `${JS} require.extensions[".js"] = (m, f) => { console.log("hook"); js(m, f); import("./${plugin}"); };`;
const consumer = 'console.log("consumer", globalThis.flag === true);';
const files: Record<string, string> = {
  'project/none/package.json': '{}',
  'project/plugin.mjs': 'console.log("plugin"); globalThis.flag = true;',
  'project/plugin-deep.mjs':
    'import "./plugin-dep.mjs"; console.log("plugin"); globalThis.flag = true;',
  'project/plugin-dep.mjs': 'console.log("plugin-dep");',
  'project/plugin-tla.mjs': 'await 0; console.log("plugin"); globalThis.flag = true;',
  'project/hook.cjs': hook('plugin.mjs'),
  'project/hook-deep.cjs': hook('plugin-deep.mjs'),
  'project/hook-tla.cjs': hook('plugin-tla.mjs'),
  'project/sync-hook.cjs': `${JS} globalThis.flag = true; require.extensions[".js"] = (m, f) => { console.log("hook"); js(m, f); };`,
  'project/top-import.cjs': 'import("./plugin.mjs");',
  'project/load-after.cjs':
    'const M = require("module"); const load = M._load; M._load = function (r, p, isMain) { const x = load.apply(this, arguments); if (isMain) { console.log("hook"); import("./plugin.mjs"); } return x; };',
  'project/none/dep.mjs': 'console.log("dep");',
  'project/none/dep2.mjs': 'console.log("dep2");',
  'project/none/deep.mjs': 'import "./dep.mjs"; console.log("deep");',
  'project/none/da.mjs': 'import "./dep.mjs"; console.log("da");',
  'project/none/db.mjs': 'import "./dep.mjs"; console.log("db");',
  'project/none/tla-dep.mjs': 'await 0; console.log("dep");',
  'project/none/plain.cjs': 'console.log("dep");',
  'project/none/leaf.js': `export {}; ${consumer}`,
  'project/none/with-dep.js': `import "./dep.mjs"; ${consumer}`,
  'project/none/with-deep.js': `import "./deep.mjs"; ${consumer}`,
  'project/none/with-two.js': `import "./dep.mjs"; import "./dep2.mjs"; ${consumer}`,
  // The second path to `dep.mjs` adds no level.
  'project/none/with-diamond.js': `import "./da.mjs"; import "./db.mjs"; ${consumer}`,
  // A CommonJS or builtin import is a level too.
  'project/none/with-cjs.js': `import "./plain.cjs"; ${consumer}`,
  'project/none/with-builtin.js': `import "node:fs"; ${consumer}`,
  'project/none/tla-leaf.js': `await 0; ${consumer}`,
  'project/none/tla-main.js': `import "./dep.mjs"; await 0; ${consumer}`,
  'project/none/with-tla-dep.js': `import "./tla-dep.mjs"; ${consumer}`,
  'project/none/cjs-main.js': `require("./plain.cjs"); ${consumer}`,
};
const main = (preload: string, name: string) => ['-r', `./${preload}.cjs`, `none/${name}.js`];
const runs = [
  ...[
    'leaf',
    'with-dep',
    'with-deep',
    'with-two',
    'with-diamond',
    'with-cjs',
    'with-builtin',
    'tla-leaf',
    'tla-main',
    'with-tla-dep',
    'cjs-main',
  ].map((name) => main('hook', name)),
  // A plugin with its own level ties with a main of one: the main was asked first.
  ...['with-dep', 'with-deep', 'with-diamond', 'tla-leaf'].map((name) => main('hook-deep', name)),
  ...['with-dep', 'with-tla-dep'].map((name) => main('hook-tla', name)),
  main('load-after', 'with-dep'),
  main('load-after', 'cjs-main'),
  // The usual ways: a synchronous preload, an import at its top level, `--import`.
  main('sync-hook', 'with-dep'),
  main('top-import', 'with-dep'),
  ['--import', './plugin.mjs', 'none/with-dep.js'],
];

export default mainHookCase(runs, files) satisfies ParityCase;
