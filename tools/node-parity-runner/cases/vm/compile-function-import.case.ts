import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

const PROGRAM = `
const vm = require('node:vm');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const main = vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER;
const row = async (name, run) => {
  try { console.log(name, await run()); }
  catch (e) { console.log(name, 'throws', e.name, e.code, e.message); }
};
const context = vm.createContext({});
const filename = join(__dirname, 'sub/z.js');
const seen = [];
let compiled;
const callback = (...args) => {
  const [specifier, referrer, attributes, phase] = args;
  seen.push([typeof specifier, referrer === compiled, Object.getPrototypeOf(attributes), attributes, phase, args.length]);
  return import(specifier);
};
(async () => {
  for (const parsingContext of [undefined, context]) {
    const r = (name, code, options) =>
      row((parsingContext ? 'context ' : 'main ') + name, () => {
        compiled = vm.compileFunction(code, ['s'], { parsingContext, filename, ...options });
        return compiled('./e.mjs');
      });
    const given = (importModuleDynamically) => ({ importModuleDynamically });
    await r('no option', 'return import("node:path")');
    await r('no import', 'return "import"', given(callback));
    await r('a callback', 'return import("node:path").then((m) => typeof m.join)', given(callback));
    await r('the file of the callback', 'return import(s).then((m) => m.v)', given(callback));
    await r('attributes', 'return import("node:path", { with: { type: "x" } }).then(() => "ok", (e) => e.code)', given(callback));
    await r('attributes that are none', 'return import(s, 5)', given(callback));
    await r('a specifier that throws', 'return import({ toString() { throw new Error("spec") } })', given(callback));
    await r('a specifier that is no string', 'return import({ toString: () => "node:path" }).then((m) => typeof m.join)', given(callback));
    await r('no module', 'return import("a")', given(() => ({ v: 1 })));
    await r('nothing', 'return import("a")', given(() => {}));
    await r('a callback that throws', 'return import("a")', given(() => { throw new RangeError('callback'); }));
    await r('from an inner function', 'return (async () => { const f = () => import(s); return (await f()).v })()', given(main));
    for (const [name, option] of [['no option', {}], ['a callback', given(callback)], ['the main loader', given(main)]])
      await r('eval, ' + name, 'return eval("import(\\'node:path\\')").then((m) => typeof m.join)', option);
    await r('relative', 'return import(s).then((m) => m.v)', given(main));
    await r('CommonJS', 'return import("./m.js").then((m) => m.v + m.default.v)', given(main));
    await r('a built-in', 'return import("fs").then((m) => typeof m.readFileSync)', given(main));
    await r('no such file', 'return import("./nope.mjs")', given(main));
    await r('a file URL', 'return import(s).then((m) => m.v)', { ...given(main), filename: pathToFileURL(filename).href });
    await r('a bad file URL and no import()', 'return s', { ...given(main), filename: 'file:///a%zz' });
    for (const name of [undefined, 'sub/z.js', 'evalmachine.<anonymous>'])
      await r('file ' + name, 'return import(s).then((m) => m.v)', { ...given(main), filename: name });
  }
  const code = 'import("./e.mjs").then((m) => m.v)';
  for (const importModuleDynamically of [main, callback]) {
    compiled = new vm.Script(code, { filename, importModuleDynamically });
    await row('Script', () => compiled.runInContext(context));
    await row('runInContext', () => vm.runInContext(code, context, { filename, importModuleDynamically }));
    await row('eval', () => vm.runInContext('eval(' + JSON.stringify(code) + ')', context, { filename, importModuleDynamically }));
  }
  console.log(seen);
})();
`;

/**
 * `import()` in code of `node:vm`: the program's own loader for `USE_MAIN_CONTEXT_DEFAULT_LOADER`; a
 * callback is called with `--experimental-vm-modules` only, and may answer with a module's namespace.
 */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  cwd: '/project',
  setup: {
    files: {
      'project/main.cjs': PROGRAM,
      'project/e.mjs': 'export const v = "root";',
      'project/sub/e.mjs': 'export const v = "sub";',
      'project/sub/m.js': 'exports.v = "cjs";',
    },
  },
  code: `${RUN_NODE}
(async () => {
  // rifty also says there that it has no \`vm.SourceTextModule\`.
  const show = (text) => clean(text).replace(/^rifty: --experimental-vm-modules: .*\\n/m, '');
  await run(['main.cjs'], { show });
  await run(['--experimental-vm-modules', 'main.cjs'], { show });
})();
`,
} satisfies ParityCase;
