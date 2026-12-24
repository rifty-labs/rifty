import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * Node's order for a main: the ES module loader by name and package type alone, else the longest
 * registered hook first and the format from what the hook compiled.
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
const files: Record<string, string> = {
  // ts-node: compiles to CommonJS.
  'project/own.cjs': own(toCommonJs),
  // ts-node with "module": "ESNext": the ES module text stays.
  'project/raw.cjs': own(''),
  'project/wrap.cjs':
    'const js = require.extensions[".js"]; require.extensions[".js"] = (m, f) => { console.log("hook"); js(m, f); };',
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
    [...hook, 'none/esm.js'],
    [...hook, 'none/esm'],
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
const kind = (text) => /Unknown file extension/.test(text) ? 'unknown extension' : /Error/.test(text) ? 'error' : '';
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show: kind }); })();`,
} satisfies ParityCase;
