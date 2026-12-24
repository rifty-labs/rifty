import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** Types in `-e`, `-p` and a stdin program, `--input-type=*-typescript`, `--no-strip-types` and
 * `--experimental-transform-types`. */
export default {
  setup: {
    files: {
      'project/plain.ts':
        'const a: number = 1; console.log("plain", a, process.features.typescript);',
      'project/enum.ts': 'enum E { A = 7 }\nconsole.log("enum", E.A as number);',
      'project/lowered.ts': `enum E { A = 2 }
namespace N { export const v = 3; }
class P { constructor(public readonly x: number) {} }
console.log("lowered", E.A, N.v, new P(4).x, process.execArgv.join());`,
      'project/lib.mts': 'export namespace N { export const v: number = 5 }',
      'project/uses.mts': 'import { N } from "./lib.mts"; console.log(N.v);',
      'project/required.cjs': 'console.log(".ts" in require.extensions, require("./plain.ts"));',
      'project/typed.ts': 'export const n: number = 1;',
      'project/js/a.ts': 'export const a = 1;',
      'project/js/a.mts': 'export const a = 1;',
      'project/js/a.cts': 'export const a = 1;',
      'project/js/await.ts': 'await 1;',
      'project/js/typed.mts': 'export const a: number = 1;',
      'project/js/broken.ts': 'let a = ;',
      'project/esm/package.json': '{"type":"module"}',
      'project/esm/a.ts': 'import "fs"; export const a = 1;',
      'project/esm/ran.cts': 'console.log("ran", typeof require);',
      'project/main.js': 'require("node:module").runMain(process.argv[2]);',
      'project/imported.mjs': 'import("./plain.ts").catch((e) => console.log(e.code));',
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  // Without frames, Node's own source line, the code beside the name, and rifty's line on what it
  // runs without (compat process.md "Fatal error stderr bytes").
  const show = (err) => report(err).filter((l) => !/^rifty: |^    throw new ERR_|^    \\^$|^  code: |^\\}$/.test(l))
    .map((l) => l.replace(/^(\\w+) \\[ERR_\\w+\\]:/, '$1:').replace(/ \\{$/, ''));
  // A CommonJS file that does not compile: its message (compat, the same row).
  const words = (err) => clean(err).match(/Missing initializer.*|Unexpected reserved word/)?.[0];
  const e = (source, ...flags) => run([...flags, '-e', source], { show });
  const p = (source, ...flags) => run([...flags, '-p', source], { show });
  await e('const a: number = 1; console.log(a, __filename, typeof require)');
  await p('const a: number = 1; a as number');
  await e('import fs from "fs"; const a: number = 1; console.log(typeof fs.readFileSync, a, import.meta.url.endsWith("[eval1]"))');
  await e('import type { X } from "y"; console.log(typeof require)');
  await e('const a: number = await Promise.resolve(3); console.log(a)');
  await e('const { v }: { v: string } = JSON.parse("{\\\\"v\\\\":\\\\"crypto\\\\"}"); console.log(v, typeof crypto.createHash)');
  await e('enum A { B }; console.log(A.B)');
  await e('let a = ;');
  await e('const a: number = 1; throw new Error("q")');
  await p('import fs from "fs"; fs as any');
  await e('import fs from "fs"; const a: number = 1; console.log(a, typeof require)', '--input-type=module-typescript');
  await e('const a: number = 1; console.log(a, typeof require, __filename)', '--input-type=commonjs-typescript');
  await p('1 as number', '--input-type=commonjs-typescript');
  await p('1 as number', '--input-type=module-typescript');
  await e('enum A { B }', '--input-type=module-typescript');
  await e('enum A { B }', '--input-type=commonjs-typescript');
  await e('const a: number = 1', '--input-type=commonjs');
  await e('let a = ;', '--input-type=commonjs');
  await run([], { input: 'const a: number = 1; console.log(a, __filename)' });
  await run(['-'], { input: 'import fs from "fs"; const a: number = 1; console.log(a)' });
  await run([], { input: 'enum A { B }', show });
  await run(['--input-type=module-typescript', '-'], { input: 'const a: number = 1; console.log(a, typeof require)' });
  // Node's older spelling, the one of most README files and \`package.json\` scripts.
  const old = '--experimental-strip-types';
  const off = '--no-experimental-strip-types';
  await run([old, 'plain.ts'], { show });
  await run([old, '--no-warnings', 'lowered.ts'], { show });
  await run(['plain.ts'], { show, env: { NODE_OPTIONS: old } });
  await run([off, 'plain.ts'], { show: words });
  await run(['plain.ts'], { show: words, env: { NODE_OPTIONS: off } });
  await run([off, '--experimental-transform-types', 'lowered.ts'], { show });
  await run(['lowered.ts'], { show, env: { NODE_OPTIONS: '--experimental-transform-types' } });
  for (const [file, execArgv, print] of [['plain.ts', [old], show], ['plain.ts', [off], words],
    ['lowered.ts', ['--experimental-transform-types'], show]])
    await new Promise((resolve) => {
      const child = cp.fork('./' + file, [], { execArgv, silent: true });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('close', (code) => { console.log('fork', execArgv.join(), code, out, JSON.stringify(print(err))); resolve(); });
    });
  // Off: JavaScript only.
  await e('const a: number = 1', '--no-strip-types');
  await e('const a: number = 1', '--no-strip-types', '--input-type=module-typescript');
  await p('process.features.typescript', '--no-strip-types');
  await run(['--no-strip-types', 'plain.ts'], { show: words });
  await run(['--no-experimental-strip-types', 'required.cjs'], { show: words });
  await run(['--no-strip-types', 'imported.mjs'], { show });
  await run(['--no-strip-types', '--strip-types', 'plain.ts'], { show });
  // --check strips nothing: a stdin program is a module by \`--input-type=module\` alone, a file has no format.
  await run(['--check', '--input-type=module-typescript'], { input: 'return 1' });
  const extension = (err) => clean(err).match(/Unknown file.*$/m);
  await run(['--check', '--no-strip-types', 'plain.ts'], { show: extension });
  for (const file of ['js/a.ts', 'js/a.mts', 'js/a.cts', 'js/await.ts', 'js/typed.mts', 'js/broken.ts', 'esm/a.ts'])
    await run(['--check', file], { show: report });
  // Off, an ES module has no format either, a broken one included; a CommonJS main runs.
  for (const file of ['typed.ts', 'js/a.mts', 'js/a.cts', 'esm/ran.cts'])
    await run(['--no-strip-types', file], { show: extension });
  await run(['main.js', './esm/ran.cts'], { show });
  await run(['--no-strip-types', 'main.js', './esm/ran.cts'], { show: extension });
  // Transformed.
  await run(['--experimental-transform-types', 'enum.ts'], { show });
  await run(['--experimental-transform-types', 'uses.mts'], { show });
  await run(['enum.ts'], { show, env: { NODE_OPTIONS: '--experimental-transform-types' } });
  await e('enum A { B = 4 }; console.log(A.B)', '--experimental-transform-types');
  await p('enum A { B = 4 }; A.B', '--experimental-transform-types');
  await p('process.features.typescript', '--experimental-transform-types');
  await run(['--experimental-transform-types', '--no-strip-types', 'enum.ts'], { show: words });
  await run(['--no-strip-types', '--experimental-transform-types', 'enum.ts'], { show });
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 62,
} satisfies ParityCase;
