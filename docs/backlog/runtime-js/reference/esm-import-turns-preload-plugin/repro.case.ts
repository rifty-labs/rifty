// pnpm -s test:parity repro docs/backlog/runtime-js/reference/esm-import-turns-preload-plugin
import { mainHookCase } from '../../../../../tools/node-parity-runner/cases/modules/main-hook-programs.ts';

const JS = 'const js = require.extensions[".js"];';
const files: Record<string, string> = {
  'project/package.json': '{}',
  'project/plugin.mjs': 'console.log("plugin"); globalThis.flag = true;',
  // the hook starts the plugin's import() and does not wait for it
  'project/hook.cjs': `${JS} require.extensions[".js"] = (m, f) => { console.log("hook"); js(m, f); import("./plugin.mjs"); };`,
  // the same with a plugin that has a static import itself
  'project/hook1.cjs': `${JS} require.extensions[".js"] = (m, f) => { console.log("hook"); js(m, f); import("./plugin1.mjs"); };`,
  // the import() started before the default handler
  'project/first.cjs': `${JS} require.extensions[".js"] = (m, f) => { console.log("hook"); import("./plugin.mjs"); js(m, f); };`,
  'project/first1.cjs': `${JS} require.extensions[".js"] = (m, f) => { console.log("hook"); import("./plugin1.mjs"); js(m, f); };`,
  'project/plugin1.mjs':
    'import "./plugin-dep.mjs"; console.log("plugin"); globalThis.flag = true;',
  'project/plugin-dep.mjs': 'console.log("plugin-dep");',
  'project/dep.mjs': 'console.log("dep");',
  'project/deep.mjs': 'import "./dep.mjs"; console.log("deep");',
  'project/with-dep.js': 'import "./dep.mjs"; console.log("consumer", globalThis.flag === true);',
  'project/with-deep.js': 'import "./deep.mjs"; console.log("consumer", globalThis.flag === true);',
  'project/leaf.js': 'export {}; console.log("consumer", globalThis.flag === true);',
  'project/cjs-main.js':
    'require("./plain.cjs"); console.log("consumer", globalThis.flag === true);',
  'project/plain.cjs': 'console.log("dep");',
  // mirror: the preload's import() of a builtin sets the flag; Node and rifty agree today
  'project/flag.cjs':
    'import("node:fs").then(() => { globalThis.flag = true; console.log("fs ns"); });',
  'project/main.mjs': 'import "./dep.mjs"; console.log("consumer", globalThis.flag === true);',
};
export default mainHookCase(
  [
    ['-r', './hook.cjs', 'with-dep.js'],
    ['-r', './hook.cjs', 'with-deep.js'],
    ['-r', './hook1.cjs', 'with-deep.js'],
    ['-r', './hook1.cjs', 'with-dep.js'],
    ['-r', './first1.cjs', 'leaf.js'],
    ['-r', './first.cjs', 'with-dep.js'],
    ['-r', './hook.cjs', 'leaf.js'],
    ['-r', './hook.cjs', 'cjs-main.js'],
    ['-r', './flag.cjs', 'main.mjs'],
  ],
  files,
);
