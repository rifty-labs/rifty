import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** `node --check` compiles a program and never runs it; `-e`/`-p` have the builtins as globals. */
export default {
  setup: {
    files: {
      'project/pre.js': 'globalThis.PRE = (globalThis.PRE ?? 0) + 1;',
      'project/check/ok.js': 'console.log("ran"); return;',
      'project/check/bad.js': 'const a = 1;\n  const x = ;\n',
      'project/check/bad.mjs': 'import fs from "fs";\nlet a = ;',
      'project/check/bad.json': '{"a":1}',
      'project/check/ambiguous.js': 'import "nope"; let a = ;',
      'project/check/tla.mjs': 'import "./nope.mjs"; await 1; console.log("ran");',
      'project/check/await.mjs': 'import "x"; export default 1;\nfunction f() { await 1; }',
      'project/check/import.mjs': 'import fs from "fs";\nimport { a b } from "x";',
      'project/check/end.mjs': 'export const a = 1;\nif (a) {',
      'project/check/brace.js': 'function f() {\n  if (1) {\n}\n',
      'project/check/object.cjs': 'module.exports = {\n  a: 1,\n',
      'project/check/call.js': 'foo(1,',
      'project/check/list.js': 'const a = [1,\n// two\n',
      'project/check/value.js': 'let a =',
      'project/check/extra.js': 'foo();\n}\n',
      'project/check/paren.js': 'foo());',
      'project/check/names.js': 'const a = 1,\n  bcd\n;',
      'project/check/pattern.mjs': 'export const { a, b: { c } };',
      'project/check/await.cjs': 'const f = () => {\n  await  fetch(1);\n};',
      'project/check/using.cjs': 'const ok = 1;\nusing a;',
      'project/check/lines.js': 'const {\n  a,\n  b\n};',
      'project/check/crlf.js': 'foo();\r\nconst a = ;\r\n',
      'project/check/tab.js': '\t"\u{1F600}"; const a = ;',
      'project/check/bom.js': '\uFEFFlet a = ;',
      'project/check/bom-hashbang.ts': '\uFEFF#!/usr/bin/env node\nexport const a = 1;',
      'project/check/broken/package.json': '{',
      'project/check/broken/export.ts': 'export const a = 1',
      'project/check/broken/export.mts': 'export const a = 1',
      'project/check/shape/package.json': '{"type":5}',
      'project/check/shape/export.ts': 'export const a = 1',
      'project/check/nested/package.json': '{"scripts":{"a":"b",},"type":"module"}',
      'project/check/nested/with.js': 'with ({}) {}',
      'project/check/type.txt': 'x',
      'project/check/esm/package.json': '{"type":"module"}',
      'project/check/esm/bad.js': '#!/usr/bin/env node\nexport const a = 1; export const a = 2;',
      'project/check/cjs/package.json': '{"type":"commonjs"}',
      'project/check/cjs/import.js': 'import "fs";',
      'project/check/export.mts': 'export const a = 1',
      'project/check/types.mts': '#!/usr/bin/env node\nexport const a: number = 1;\nenum X { A }',
      'project/check/tla.mts': 'console.log("ran");\nawait 1;',
      'project/check/tla-types.mts': 'await 1; export const a: number = 1;',
      'project/check/bad.mts': 'let a = ;',
      'project/check/import.ts': 'import type { A } from "x";\nconst b: A = 1;',
      'project/check/types.ts': 'const a: number = 1;',
      'project/check/enum.ts': 'enum X { A }',
      'project/check/export.cts': 'export const a = 1',
      'project/check/cjs/export.ts': 'export const a = 1',
      'project/check/esm/twice.ts': 'const a = 1; const a = 2; export {}',
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  // --check compiles, never runs.
  for (const file of ['ok.js', 'bad.js', 'bad.mjs', 'bad.json', 'ambiguous.js', 'tla.mjs',
    'await.mjs', 'import.mjs', 'end.mjs', 'esm/bad.js', 'esm', 'ok',
    'brace.js', 'object.cjs', 'call.js', 'list.js', 'value.js', 'extra.js', 'paren.js',
    'names.js', 'pattern.mjs', 'await.cjs', 'using.cjs', 'lines.js', 'crlf.js', 'tab.js',
    'bom.js', 'broken/export.mts'])
    await run(['--check', 'check/' + file], { show: report });
  // TypeScript is compiled as written: a fault ES module syntax explains is none, a type is one.
  for (const file of ['export.mts', 'types.mts', 'tla.mts', 'tla-types.mts', 'bad.mts', 'import.ts',
    'types.ts', 'enum.ts', 'export.cts', 'cjs/export.ts', 'esm/twice.ts'])
    await run(['--check', 'check/' + file], { show: report });
  // Node warns first (backlog runtime-js/cjs-esm-syntax-load-warning).
  await run(['--check', 'check/cjs/import.js'],
    { show: (err) => report(err).filter((l) => !/^\\(node:|^\\(Use/.test(l)) });
  await run(['--check', 'check/type.txt'], { show: (err) => clean(err).match(/Unknown file.*$/m) });
  for (const file of ['broken/export.ts', 'shape/export.ts', 'nested/with.js', 'bom-hashbang.ts'])
    await run(['--check', 'check/' + file], { show: (err) => clean(err).match(/^(Syntax)?Error.*$/m) });
  await run(['--check', 'nope.js'], { show: (err) => clean(err).match(/^Error.*$/m) });
  await run(['-c', '-r', './pre.js', 'check/ok.js']);
  await run(['-c'], { input: 'let a = ;', show: report });
  await run(['-c', '-'], { input: 'console.log("ran")' });
  // -e has the builtins as globals.
  await run(['-e', 'console.log(fs.existsSync("pre.js"), path.join("a", "b"), os.EOL.length, typeof util.inspect)']);
  await run(['-p', 'crypto.createHash("sha1").update("a").digest("hex")']);
  await run(['-e', 'const fs = 1; var os = 2; path = 3; console.log(fs, os, path, Object.keys(globalThis).includes("url"))']);
  await run(['-e', 'console.log(JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "url")), url === require("url"))']);
  await run(['--input-type=module', '-e', 'console.log(typeof fs.readFileSync, typeof require)']);
  await run(['--input-type=module', '-p', '1'], { show: (err) => clean(err).match(/^Error .*$/m) });
  await run([], { input: 'console.log(typeof path, typeof fs)' });
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 56,
} satisfies ParityCase;
