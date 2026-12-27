import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** Mains of every suffix, package type and syntax under the usual `require.extensions` preloads. */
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
export const MAIN_HOOK_FILES: Record<string, string> = {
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
  'project/value-hook.cjs':
    'console.log(require("./none/value.ts").n); require.extensions[".ts"] = () => console.log("hook");',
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
  MAIN_HOOK_FILES[`project/${type}/package.json`] =
    type === 'none' ? '{}' : JSON.stringify({ type });
  for (const x of EXTENSIONS)
    for (const [name, text] of Object.entries(TEXTS))
      MAIN_HOOK_FILES[`project/${type}/${name}${x}`] = text;
}
MAIN_HOOK_FILES['project/none/tla'] = MAIN_HOOK_FILES['project/none/tla.js'] =
  'await 0; console.log("tla", typeof require, typeof module);';

export const HOOKS = ['own', 'raw', 'wrap', 'pirates'].map((name) => ['-r', `./${name}.cjs`]) as [
  string[],
  string[],
  string[],
  string[],
];

export const mainHookCase = (
  runs: readonly (readonly string[])[],
  files: Record<string, string> = MAIN_HOOK_FILES,
): ParityCase => ({
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `${RUN_NODE}
// The kind of the failure: rifty words a syntax error its own way (compat "Fatal error stderr bytes").
const kind = (text) => (/Unknown file extension|ERR_INPUT_TYPE_NOT_ALLOWED/.exec(text) || /Error|$/.exec(text))[0];
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show: kind }); })();`,
});
