import type { ParityCase } from '../../src/types.ts';
import { mainHookCase } from './main-hook-programs.ts';

/** When a main its hook made an ES module runs, and what the hook and the preloads see around that. */
const JS = 'const js = require.extensions[".js"];';
const files: Record<string, string> = {
  'project/none/package.json': '{}',
  'project/commonjs/package.json': '{"type":"commonjs"}',
  'project/module/package.json': '{"type":"module"}',
  'project/none/esm.js': 'export const v = 1; console.log("body", import.meta.main);',
  'project/none/esm.ts': 'export const v: number = 1; console.log("body");',
  'project/none/tla.ts':
    'console.log("t0"); await 0; console.log("t1"); export const v: number = 1;',
  'project/none/typed.foo': 'export const v: number = 1; console.log("body");',
  'project/none/miss.js': 'import "./nope.js";',
  'project/none/reexport.js': 'module.exports = require("./nope.js");',
  'project/none/data.json': 'export const v = 1; console.log("body");',
  'project/none/text.txt': 'export const v = 1; console.log("body");',
  'project/module/text.txt': 'export const v = 1; console.log("body");',
  'project/commonjs/tla': 'console.log("body"); await 0; export {};',
  'project/commonjs/tla.foo': 'console.log("body"); await 0; export {};',
  'project/commonjs/fail': 'export {}; console.log("body"); throw new TypeError("x");',
  'project/jobs.cjs': `${JS} require.extensions[".js"] = (m, f) => {
  js(m, f);
  let turn = Promise.resolve();
  for (const n of [1, 2, 3]) turn = turn.then(() => console.log("job", n));
};`,
  'project/run-main.cjs': `require("node:module").runMain(require.resolve(process.argv[2]));
let turn = Promise.resolve();
for (const n of [1, 2, 3]) turn = turn.then(() => console.log("job", n));`,
  'project/imports.cjs': `import("./none/esm.js");
let turn = Promise.resolve();
for (const n of [1, 2, 3]) turn = turn.then(() => console.log("job", n));`,
  // A failed link is reported once the hook has returned.
  'project/told.cjs': `${JS} process.on("uncaughtException", (e, origin) => console.log(e.code, origin));
require.extensions[".js"] = (m, f) => { js(m, f); console.log("returned"); };`,
  'project/twice.cjs': `${JS} require.extensions[".js"] = (m, f) => { js(m, f); js(m, f); console.log("returned"); };`,
  'project/typed.cjs':
    'require.extensions[".foo"] = (m, f) => m._compile(require("node:fs").readFileSync(f, "utf8"), f);',
  'project/given.cjs':
    'require.extensions[".js"] = (m) => { m.exports = 1; console.log("given"); };',
  'project/first.cjs': `${JS} require.extensions[".js"] = require.extensions[".ts"] = (m, f) => {
  import(f).then((ns) => console.log("ns", ns.v));
  js(m, f);
};`,
  'project/helper.cjs':
    'module.exports = (f) => { require(f); import(f).then((ns) => console.log("ns", ns.v)); };',
  'project/read-first.cjs': `${JS} let busy = false;
require.extensions[".ts"] = (m, f) => {
  if (!busy) { busy = true; require("./helper.cjs")(f); }
  js(m, f);
};`,
  'project/quiet.cjs': `${JS} require.extensions[".js"] = require.extensions[".foo"] = (m, f) => { console.log("hook"); js(m, f); };`,
  'project/caught.cjs':
    'try { require(process.argv[1]); } catch (e) { console.log(e.code || e.name); }',
  'project/any.cjs': `for (const x of [".json", ".txt"]) require.extensions[x] = (m, f) => {
  console.log("hook");
  m._compile(require("node:fs").readFileSync(f, "utf8"), f);
};`,
  // `registerHooks` beside `require.extensions`.
  'project/format.cjs': `require("node:module").registerHooks({ load(url, context, next) {
  return url.endsWith(".txt") ? { format: "module", source: "console.log('given text')", shortCircuit: true } : next(url, context);
} });
require.extensions[".txt"] = (m, f) => m._compile("export {};", f);`,
  'project/seen.cjs': `require("node:module").registerHooks({ resolve(specifier, context, next) {
  console.log("resolve", specifier.split("/").pop(), process.mainModule === undefined);
  return next(specifier, context);
} });`,
  'project/reads.cjs': `const m = require("node:module"); m.registerHooks({ load: (url, context, next) => next(url, context) });
let reads = 0; ${JS}
Object.defineProperty(require.extensions, ".js", { get() { reads++; return js; } });
require("./none/plain.js"); console.log(reads);
require("./none/esm.js"); console.log(reads);`,
  'project/none/plain.js': 'exports.v = 1;',
  'project/inherited.cjs': `let reads = 0; ${JS}
Object.setPrototypeOf(require.extensions, Object.defineProperty({}, ".foo", { get() {
  reads++;
  return (m, f) => { console.log("foo", require.resolve(f) in require.cache, reads); };
} }));
require("./none/typed.foo"); console.log(reads);`,
};
const runs = [
  ['-r', './jobs.cjs', 'none/esm.js'],
  ['run-main.cjs', './none/esm.js'],
  ['imports.cjs'],
  ['-r', './told.cjs', 'none/miss.js'],
  ['-r', './twice.cjs', 'none/esm.js'],
  ['-r', './typed.cjs', 'none/typed.foo'],
  ['-r', './given.cjs', 'none/reexport.js'],
  ['-r', './first.cjs', 'none/esm.js'],
  ['-r', './first.cjs', 'none/esm.ts'],
  ['-r', './first.cjs', 'none/tla.ts'],
  ['-r', './read-first.cjs', 'none/esm.ts'],
  ['-r', './caught.cjs', 'commonjs/tla'],
  ['-r', './quiet.cjs', '-r', './caught.cjs', 'commonjs/tla'],
  ['-r', './quiet.cjs', '-r', './caught.cjs', 'commonjs/tla.foo'],
  ['-r', './caught.cjs', 'commonjs/fail'],
  ['-r', './any.cjs', 'none/data.json'],
  ['-r', './any.cjs', 'none/text.txt'],
  ['-r', './any.cjs', 'module/text.txt'],
  ['module/text.txt'],
  ['--import', './none/esm.js', 'none/text.txt'],
  ['-r', './format.cjs', 'none/text.txt'],
  ['-r', './seen.cjs', 'none/esm.js'],
  ['reads.cjs'],
  ['inherited.cjs'],
];

export default mainHookCase(runs, files) satisfies ParityCase;
