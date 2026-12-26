import type { ParityCase } from '../../src/types.ts';
import { mainHookCase } from './main-hook-programs.ts';

/** Who the main is once a `-r` hook or the load cache gave it, and which state of the hook table decides. */
const WRAP =
  'const js = require.extensions[".js"]; require.extensions[".js"] = (m, f) => { console.log("hook"); js(m, f); };';
const NAME = 'process.argv[1].split("/").pop()';
const ESM_MAIN = `import m from "node:module";
const r = m.createRequire(import.meta.url);
console.log("esm", import.meta.main, r.main === undefined, ${NAME});`;
const files: Record<string, string> = {
  'project/none/package.json': '{}',
  'project/commonjs/package.json': '{"type":"commonjs"}',
  'project/none/esm.js': ESM_MAIN,
  'project/none/esm': ESM_MAIN,
  'project/commonjs/esm': ESM_MAIN,
  'project/commonjs/esm.foo': ESM_MAIN,
  'project/none/tla.js': 'await 0; console.log("tla");',
  'project/none/dep.js': 'import { v } from "./value.js"; console.log("dep", v);',
  'project/none/value.js': 'export const v = 5;',
  'project/none/fail.js':
    'import "node:fs"; process.on("exit", (c) => console.log("exit", c)); throw new TypeError("x");',
  'project/none/cjs.js': `console.log("cjs", require.main === module, module.parent && module.parent.id.split("/").pop(), module.id.split("/").pop(), module.loaded, ${NAME});`,
  'project/wrap.cjs': `globalThis.js = require.extensions[".js"]; ${WRAP}`,
  'project/second.cjs': WRAP.replace('"hook"', '"second"'),
  'project/restore.cjs': 'require.extensions[".js"] = globalThis.js;',
  'project/drop.cjs': 'delete require.extensions[".js"];',
  // @babel/register: the ES module text comes out as CommonJS.
  'project/compile.cjs': `require.extensions[".js"] = (m, f) => {
  console.log("hook");
  const text = require("node:fs").readFileSync(f, "utf8");
  m._compile(text.replace(/import (\\w+) from ("[\\w:]+");/, "const $1 = require($2);").replace("import.meta.url", "__filename").replace("import.meta.main", "[require.main === module, module.parent, module.id]"), f);
};`,
  'project/pre-esm.cjs': 'require("./none/esm.js"); console.log("preloaded");',
  'project/pre-cjs.cjs': 'require("./none/cjs.js"); console.log("preloaded");',
  // Neither stays in the load cache.
  'project/refused.cjs': 'try { require("./none/tla.js"); } catch (e) { console.log(e.code); }',
  'project/failed.cjs': 'try { require("./none/fail.js"); } catch (e) { console.log(e.name); }',
  'project/req-cjs.cjs': 'require("./commonjs/esm");',
  'project/req-foo.cjs': 'require("./commonjs/esm.foo");',
  'project/run-main.cjs': `const ns = require("./none/value.js");
require.extensions[".js"] = () => console.log("hook");
require("node:module").runMain(require.resolve("./none/value.js"));
console.log("ran", require.main === module, require("./none/value.js") === ns);`,
  'project/later.mjs': 'console.log("import");',
};
const wrap = ['-r', './wrap.cjs'];
const runs = [
  [...wrap, 'none/esm.js'],
  [...wrap, 'none/esm'],
  [...wrap, 'none/cjs.js'],
  ['-r', './compile.cjs', 'none/esm.js'],
  // A main of its own branch in Node: no `require` of an ES module, so its `await` is no refusal.
  [...wrap, 'none/tla.js'],
  [...wrap, 'none/dep.js'],
  [...wrap, 'none/fail.js'],
  // The load cache has it: it is no main there.
  ['-r', './pre-esm.cjs', 'none/esm.js'],
  ['-r', './pre-cjs.cjs', 'none/cjs.js'],
  [...wrap, '-r', './pre-esm.cjs', 'none/esm.js'],
  ['-r', './req-cjs.cjs', 'commonjs/esm'],
  ['-r', './req-foo.cjs', 'commonjs/esm.foo'],
  ['run-main.cjs'],
  ['-r', './refused.cjs', 'none/tla.js'],
  [...wrap, '-r', './refused.cjs', 'none/tla.js'],
  ['-r', './failed.cjs', 'none/fail.js'],
  [...wrap, '-r', './failed.cjs', 'none/fail.js'],
  // The table as it is when the main starts.
  [...wrap, '-r', './restore.cjs', 'none/esm.js'],
  [...wrap, '-r', './second.cjs', 'none/esm.js'],
  [...wrap, '-r', './drop.cjs', 'none/esm.js'],
  // After `--import` the ES module loader has every main.
  [...wrap, '--import', './later.mjs', 'none/esm.js'],
  [...wrap, '--import', './later.mjs', 'none/tla.js'],
  ['--import', './later.mjs', ...wrap, 'none/cjs.js'],
  ['-r', './pre-esm.cjs', '--import', './later.mjs', 'none/esm.js'],
  // No hook.
  ['none/esm.js'],
  ['none/esm'],
  ['commonjs/esm'],
  ['none/tla.js'],
  ['none/fail.js'],
  ['none/cjs.js'],
];

export default mainHookCase(runs, files) satisfies ParityCase;
