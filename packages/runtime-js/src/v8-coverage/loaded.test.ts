// Counters in what the module loader compiles: offsets of the file, its value and its functions' texts.
import { asyncContext } from '@riftydev/io/internal';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { installToStringMask } from '../builtins/host-async-hold.ts';
import '../index.ts';
import { analyzedCjsSource } from '../module-loader/cjs-source-rewrite.ts';
import { analyzeCjsSource } from '../module-loader/cjs.ts';
import { createModuleLoader } from '../module-loader/loader.ts';
import { startPreciseCoverage, stopPreciseCoverage, takePreciseCoverage } from './profiler.ts';

const { toString } = Function.prototype;
beforeAll(() => {
  installToStringMask(globalThis);
  startPreciseCoverage();
});
afterAll(() => {
  stopPreciseCoverage();
  Function.prototype.toString = toString;
});

async function load(files: Record<string, string>, entry: string) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  const loader = createModuleLoader(vfs);
  const loaded = (await loader.import(`.${entry}`, '/entry.js')) as Record<string, never>;
  const taken = takePreciseCoverage().find(({ url }) => url === `file://${entry}`);
  return { loaded, functions: taken?.functions ?? [] };
}

it.each([
  ['await 7', 7],
  ['(await 7)', 7],
  ['await import("node:path")', undefined],
  ['(await 1) ?? 2', 1],
])('export default %s', async (value, expected) => {
  const entry = `/default-${value.length}.mjs`;
  const { loaded, functions } = await load({ [entry]: `export default ${value};\n` }, entry);
  if (expected === undefined) expect(loaded.default).toHaveProperty('sep');
  else expect(loaded.default).toBe(expected);
  expect(functions).toHaveLength(1);
});

it.each([
  ['/bin.cjs', '#!/usr/bin/env node\nexports.f = (x) => { return x; };\nexports.f(1);\n'],
  ['/bin.mjs', '#!/usr/bin/env node\nexport const f = (x) => { return x; };\nf(1);\n'],
])('a file with a hashbang has its own offsets: %s', async (entry, source) => {
  const { functions } = await load({ [entry]: source }, entry);
  const [range] = functions.find(({ functionName }) => /f$/.test(functionName))?.ranges ?? [];
  expect(source.slice(range?.startOffset, range?.endOffset)).toBe('(x) => { return x; }');
});

it.each([
  ['arrow', '() => () => 1'],
  ['anonymous function', 'function () { return 1; }'],
  ['class', 'class { constructor() { this.a = 1; } }'],
])('an anonymous default %s is named as in V8', async (_, value) => {
  const entry = `/named-${value.length}.mjs`;
  const source = `const made = 1;\nexport default ${value}\n`;
  const { functions } = await load({ [entry]: source }, entry);
  expect(functions.map(({ functionName }) => functionName)).toContain('default');
});

it('a counted function gives its own text, which runs elsewhere', async () => {
  const own = {
    plain: '(x) => { if (x) { return 1; } else return 2; }',
    chain: '(o) => o?.a?.b?.(o?.[1], ...[]) ?? o?.c()',
    wait: 'async (x) => { const y = await x; for await (const z of y) yes(z); return y ? 1 : 2; }',
    loops:
      '(n) => { for (let i = 0; i < n;) { (() => i++)(); } for (const k in n) k; return n && 1; }',
    choice:
      '(x) => { switch (x) { case 1: return 1; default: try { x(); } catch (e) { } finally { x; } } }',
    Fields: 'class { a = () => 1; b; static c = 1; #d = 2; get d() { return this.#d; } }',
  };
  const source = Object.entries(own)
    .map(([name, text]) => `exports.${name} = ${text};\n`)
    .join('');
  const { loaded } = await load({ '/texts.cjs': source }, '/texts.cjs');
  const { default: texts } = loaded as unknown as { default: Record<string, () => unknown> };
  for (const [name, text] of Object.entries(own)) expect(`${texts[name]}`).toBe(text);
});

it('an expression too deep for the parser runs, uncounted', async () => {
  const sum = Array.from({ length: 6000 }, (_, i) => `'${i % 10}'`).join('+');
  const { loaded, functions } = await load(
    { '/deep.cjs': `module.exports = ${sum};` },
    '/deep.cjs',
  );
  expect((loaded.default as unknown as string).length).toBe(6000);
  expect(functions).toEqual([]);
});

const run = (made: unknown): unknown => typeof made === 'function' && made();
/** What a program logs, by the engine itself and counted, through the loader's own rewriting. */
const logs = async (source: string) => {
  const own: unknown[] = [];
  const log = (...given: unknown[]) => void own.push(given);
  const [module, ...rest] = [{ exports: {} as unknown }, 0];
  await new Function('module', 'log', source)(module, log);
  await run(module.exports);
  const ours: unknown[] = [];
  Reflect.set(globalThis, '__log', (...given: unknown[]) => void ours.push(given));
  const entry = `/run-${rest.length}-${source.length}.cjs`;
  const { loaded } = await load({ [entry]: `const log = __log;${source}` }, entry);
  await run(loaded.default);
  return { own, ours };
};
it.each([
  'module.exports=async()=>log(42)',
  'module.exports=async x=>{log(await 5)}',
  'module.exports=async x=>{try{await 1}finally{log(await 2)}}',
  'module.exports=async()=>(await 1,log(2))',
  'const f=async a=>a&&await a;module.exports=async()=>log(await f(3))',
  'module.exports=async()=>{if(1)await 1\nelse await 2\nfor(const x of [1])await x\nlog(await 3)}',
  "module.exports = async () => { const f = Promise.resolve(function () { 'use strict'; return this === undefined; }); log((await f)(), (await f)?.(), (await f)``); }",
  "function* g() { 'use strict'; log((yield 1)()); } const i = g(); i.next(); i.next(function () { 'use strict'; return this === undefined; });",
  'let n = 0\nfunction* g() {\n  yield\n  [1].forEach(() => n++)\n}\n[...g()]\nlog(n)',
  'async function* g(n) { while (n--) { yield; } const a = yield; log([yield, yield], a); return (yield) }\nmodule.exports = async () => { const all = []; for await (const x of g(2)) all.push(x); log(all) }',
  'async function* g(n) {yield\n[1].forEach(log)\nreturn n ? yield : 3}\nmodule.exports = async () => { for (const n of [0, 1]) { const all = g(n); log(await all.next(), await all.next(), await all.next(4)); } }',
  'async function* g() {yield}\nasync function* h(f) { f?.(yield); for (const k in yield) log(k); (yield)?.a; return yield }\nmodule.exports = async () => { for await (const x of g()) log(x); const all = h(log); for (const x of [0, 1, { b: 1 }, 2, 3]) log(await all.next(x)) }',
  'const f = (...all) => all.length\nlog(f?.(), f?.(...[1, 2]), f?.(1))',
  "log(new (class A { [null] = () => 3 })()['null'].name)",
])('a counted program does what it did: %#', async (source) => {
  const { own, ours } = await logs(source);
  expect(own).not.toEqual([]);
  expect(ours).toEqual(own);
});

it("a program's own array methods are not asked", () => {
  const { filter } = Array.prototype;
  const iterate = Array.prototype[Symbol.iterator];
  let asked = 0;
  const counted = <T extends (...all: never[]) => unknown>(real: T) =>
    function (this: unknown, ...all: never[]) {
      asked++;
      return real.apply(this as never, all);
    } as never;
  const analysis = analyzeCjsSource('module.exports = () => import("node:path");', '/own.cjs');
  const call = new Function('ª', 'const f = () => 1; return f?.(...(0, ª.h));');
  stopPreciseCoverage();
  try {
    Array.prototype.filter = counted(filter);
    analyzedCjsSource('module.exports = () => import("node:path");', analysis, '/own.cjs');
    Array.prototype[Symbol.iterator] = counted(iterate);
    call(asyncContext);
  } finally {
    Array.prototype.filter = filter;
    Array.prototype[Symbol.iterator] = iterate;
    startPreciseCoverage();
  }
  expect(asked).toBe(0);
});

it('a second start counts anew', async () => {
  await load({ '/first.cjs': 'exports.a = 1;' }, '/first.cjs');
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/a.cjs': 'exports.a = 1;', '/b.cjs': 'exports.b = 1;' });
  const loader = createModuleLoader(vfs);
  await loader.import('./a.cjs', '/entry.js');
  startPreciseCoverage();
  await loader.import('./b.cjs', '/entry.js');
  expect(takePreciseCoverage().map(({ url }) => url)).toEqual(['file:///b.cjs']);
});

it('a text of imports or comments alone ran', async () => {
  for (const [entry, source] of [
    ['/only.mjs', 'import "node:path";'],
    ['/comment.cjs', '// nothing'],
  ] as const) {
    const { functions } = await load({ [entry]: source }, entry);
    expect(functions.map(({ ranges }) => ranges[0])).toEqual([
      { startOffset: 0, endOffset: source.length, count: 1 },
    ]);
  }
});
