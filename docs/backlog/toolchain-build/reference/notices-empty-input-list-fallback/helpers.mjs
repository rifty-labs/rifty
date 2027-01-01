// node docs/backlog/toolchain-build/reference/notices-empty-input-list-fallback/helpers.mjs
// Texts of esbuild's helpers alone, so the honest verdict is green.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT, checkers, esbuildAt, verdicts } from './checkers.mjs';

const ts = createRequire(join(ROOT, 'package.json'))('typescript');
const sources = [
  'export async function f(){await g}',
  'export async function* f(){yield* g; await h}',
  'export async function f(){for await(const x of y)z(x)}',
  'export function f(){using x=y;z(x)}',
  'export async function f(){await using x=y;z(x)}',
  'export class A{#x=1;static #y=2;#m(){return this.#x++ + A.#y}get #g(){return 1}set #g(v){}t(o){this.#m();this.#g=this.#g;return #x in o}}',
  'export class A{x=1;static y=2;static{z()}}',
  'export const a={...b,c,...d};export const {q,...r}=b',
  'export const a=b**c;b**=2',
  'export class A extends B{async f(){super.x=1;return super.f()}}',
  '@d class A{@d x=1;@d m(){} @d static accessor y=2; @d get z(){return 1}};export{A}',
  'export const f=()=>{};export function g(){};export class C{}',
  'export const a=require("fs"),b=require(z)',
  'export * from "fs";export * as q from "fs"',
  'export function f({a,...b}){return b}',
];
const minify = [
  {},
  { minifyWhitespace: true },
  { minifySyntax: true },
  { minifyWhitespace: true, minifySyntax: true },
];

/** The leading `var __x` statements of an esbuild output, each and together. */
function lead(out) {
  const statements = [];
  for (const s of ts.createSourceFile('a.js', out, ts.ScriptTarget.ESNext, true).statements) {
    if (
      !ts.isVariableStatement(s) ||
      !s.declarationList.declarations.every((d) => /^__\w+$/u.test(d.name.getText()))
    )
      break;
    statements.push(s);
  }
  return { text: out.slice(0, statements.at(-1)?.end ?? 0), statements };
}

for (const version of ['0.28.0', '0.27.7']) {
  const { esbuild } = esbuildAt(version);
  const sets = new Set();
  const alone = new Set();
  for (const code of sources)
    for (const target of ['es5', 'es2015', 'es2017', 'es2020', 'es2022', 'esnext'])
      for (const format of ['esm', 'cjs', 'iife'])
        for (const mode of minify)
          for (const keepNames of [false, true])
            for (const loader of ['js', 'ts']) {
              const tsconfigRaw = { compilerOptions: { experimentalDecorators: loader === 'ts' } };
              let out;
              try {
                out = esbuild.transformSync(code, {
                  target,
                  format,
                  keepNames,
                  loader,
                  tsconfigRaw,
                  logLevel: 'silent',
                  ...mode,
                }).code;
              } catch {
                continue; // a target esbuild does not lower this syntax to
              }
              const { text, statements } = lead(out);
              if (!text.trim() || sets.has(text)) continue;
              sets.add(text);
              for (const s of statements)
                if (checkers.main(s.getText()) === 'red')
                  for (const d of s.declarationList.declarations) alone.add(d.name.getText());
            }
  const red = (judge) => [...sets].filter((t) => judge(t) === 'red').length;
  console.log(
    `esbuild ${version}: ${sets.size} helper sets; red on main ${red(checkers.main)}, attempt ${red(checkers.attempt)}, names ${red(checkers.names)}`,
  );
  console.log(`  red on main as a statement alone: ${[...alone].sort().join(' ')}`);

  // A sound build: two entries share `__async`, esbuild puts it in a chunk with no input.
  const entry = (n) => ({ in: `entry-${n}`, out: `entry-${n}` });
  const { metafile, outputFiles } = await esbuild.build({
    entryPoints: [entry(1), entry(2)],
    plugins: [
      {
        name: 'entries',
        setup(build) {
          build.onResolve({ filter: /^entry-/ }, ({ path }) => ({ path, namespace: 'repro' }));
          build.onLoad({ filter: /.*/, namespace: 'repro' }, ({ path }) => ({
            contents: `export async function f() { await g('${path}'); }`,
          }));
        },
      },
    ],
    bundle: true,
    splitting: true,
    format: 'esm',
    target: 'es2015',
    metafile: true,
    write: false,
    outdir: 'out',
  });
  for (const [path, { inputs }] of Object.entries(metafile.outputs))
    if (Object.keys(inputs).length === 0) {
      const { text } = outputFiles.find((f) => f.path.endsWith(path));
      console.log(
        `  ${verdicts(text)}${path}, no input: ${text.match(/^(?:var|export) .*/gmu).join(' … ')}`,
      );
    }
}
