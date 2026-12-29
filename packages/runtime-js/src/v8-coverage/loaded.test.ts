// Counters in what the module loader compiles: offsets of the file, its value and its functions' texts.
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { installToStringMask } from '../builtins/host-async-hold.ts';
import '../index.ts';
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
