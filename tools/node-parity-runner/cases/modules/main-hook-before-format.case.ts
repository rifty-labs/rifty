import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * Node's order for a TypeScript or unknown-extension main: the ES module loader by name and package
 * type alone, else the longest registered hook first and the format from what the hook compiled.
 * An ES module `.js` or extensionless main goes past its hook: backlog
 * `runtime-js/main-entry-preloaded-extension-hook`.
 */
const EXTENSIONS = ['.ts', '.mts', '.cts', '.foo', '.js', ''];
const TEXTS = {
  esm: 'import fs from "fs"; console.log("esm", typeof fs.readFileSync, typeof require);',
  // Syntax detection does not see an ES module in it: the types break the rest.
  typed:
    'import fs from "fs"; const n: number = 1; console.log("typed", typeof fs.readFileSync, n, typeof require);',
  cjs: 'console.log("cjs", typeof require, require.main === module); return;',
};
const suffixes = JSON.stringify(EXTENSIONS.filter(Boolean));
const toCommonJs =
  '.replace(/import (\\w+) from ("\\w+");/, "const $1 = require($2);").replace(/: number/g, "")';
const own = (compile: string) =>
  `for (const x of ${suffixes}) require.extensions[x] = (m, f) => { console.log("hook"); m._compile(require("node:fs").readFileSync(f, "utf8")${compile}, f); };`;
const QUIET =
  'const js = require.extensions[".js"]; require.extensions[".js"] = (m, f) => js(m, f);';
const files: Record<string, string> = {
  // ts-node: compiles to CommonJS.
  'project/own.cjs': own(toCommonJs),
  // ts-node with "module": "ESNext": the ES module text stays.
  'project/raw.cjs': own(''),
  'project/wrap.cjs':
    'const js = require.extensions[".js"]; require.extensions[".js"] = (m, f) => { console.log("hook"); js(m, f); };',
  'project/quiet.cjs': QUIET,
  'project/required.cjs': `require("./none/esm.js"); ${QUIET}`,
  'project/none/value.ts': 'export const n: number = 1;',
  'project/value.cjs': `console.log(require("./none/value.ts").n); ${QUIET}`,
  'project/imported.cjs': `${QUIET} import("./none/esm.js").then(() => console.log("imported"));`,
  'project/getter.cjs': `const js = require.extensions[".js"];
Object.defineProperty(require.extensions, ".js", { get() {
  if (!require.cache[require.resolve("./none/cjs.js")]) throw new Error("not cached");
  return js;
} });`,
  // pirates (@babel/register): `_compile` replaced around the previous handler.
  'project/pirates.cjs': `const js = require.extensions[".js"];
for (const x of ${suffixes}) {
  const previous = require.extensions[x] || js;
  require.extensions[x] = (m, f) => {
    console.log("hook");
    const compile = m._compile;
    m._compile = (text, name) => { m._compile = compile; return m._compile(text${toCommonJs}, name); };
    previous(m, f);
  };
}`,
};
for (const type of ['none', 'module', 'commonjs']) {
  files[`project/${type}/package.json`] = type === 'none' ? '{}' : JSON.stringify({ type });
  for (const x of EXTENSIONS)
    for (const [name, text] of Object.entries(TEXTS)) files[`project/${type}/${name}${x}`] = text;
}
const OFF = '--no-strip-types';
const hooks = ['own', 'raw', 'wrap', 'pirates'].map((name) => ['-r', `./${name}.cjs`]);
const [ownHook, rawHook, wrapHook, piratesHook] = hooks as [string[], string[], string[], string[]];
const runs = [
  ...hooks.flatMap((hook) => [
    [...hook, 'none/esm.ts'],
    [OFF, ...hook, 'none/esm.ts'],
    [...hook, 'none/esm.foo'],
  ]),
  ...[ownHook, rawHook].flatMap((hook) => [
    [OFF, ...hook, 'none/typed.ts'],
    [OFF, ...hook, 'none/typed.mts'],
    [...hook, 'none/typed.foo'],
    [...hook, 'none/typed.js'],
  ]),
  [OFF, ...ownHook, 'commonjs/typed.cts'],
  [...wrapHook, 'commonjs/esm.foo'],
  [OFF, ...piratesHook, 'commonjs/esm.mts'],
  // By name and package type alone: no hook.
  [...ownHook, 'none/esm.mts'],
  [...ownHook, 'module/esm.ts'],
  [...ownHook, 'module/esm.foo'],
  [...ownHook, 'module/esm.js'],
  // CommonJS by name in any package.
  [...ownHook, 'module/esm.cts'],
  [...rawHook, 'module/cjs.cts'],
  // The preload has run the main, or imports it: it runs once.
  ['-r', './required.cjs', 'none/esm.js'],
  ['-r', './imported.cjs', 'none/esm.js'],
  // The table is read once the main is in `require.cache`.
  ['-r', './getter.cjs', 'none/cjs.js'],
  // Refused for an ES module main only, the one a hook leaves included.
  ['--input-type=module', '-r', './quiet.cjs', 'none/esm.js'],
  ['--input-type=module', ...rawHook, 'none/esm.ts'],
  ['--input-type=module', ...ownHook, 'none/esm.ts'],
  // Not refused: the load cache has it.
  ['--input-type=module', '-r', './value.cjs', 'none/value.ts'],
  // No hook: the format alone.
  [OFF, 'none/esm.ts'],
  [OFF, 'none/typed.ts'],
  ['none/typed.foo'],
];

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `${RUN_NODE}
// The kind of the failure: rifty words a syntax error its own way (compat "Fatal error stderr bytes").
const kind = (text) => (/Unknown file extension|ERR_INPUT_TYPE_NOT_ALLOWED/.exec(text) || /Error|$/.exec(text))[0];
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show: kind }); })();`,
} satisfies ParityCase;
