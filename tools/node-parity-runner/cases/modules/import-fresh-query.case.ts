import type { ParityCase } from '../../src/types.ts';

/** A package drops the cache by a hook's `?…` (import-fresh 4): each import gives a new module, never the old one silently. */
export default {
  kind: 'esm',
  setup: {
    files: {
      'fresh.mjs': `
import { createRequire, registerHooks } from 'node:module';
const { cache } = createRequire(import.meta.url);
let key = 0;
registerHooks({
  resolve(specifier, context, next) {
    const own = specifier.startsWith('fresh:');
    const found = next(own ? specifier.slice(6) : specifier, context);
    const from = new URL(context.parentURL ?? 'file:///').searchParams.get('fresh');
    if (!own && from === null) return found;
    if (/\\.cjs$/.test(found.url)) delete cache[new URL(found.url).pathname];
    return { ...found, url: found.url + '?fresh=' + (own ? key : from) };
  },
});
export default (load) => { key++; return load(); };`,
      'a.mjs':
        "import { dep } from './dep.mjs'; globalThis.a = (globalThis.a ?? 0) + 1; export const n = globalThis.a; export { dep };",
      'dep.mjs': 'globalThis.d = (globalThis.d ?? 0) + 1; export const dep = globalThis.d;',
      'c.cjs': 'globalThis.c = (globalThis.c ?? 0) + 1; exports.n = globalThis.c;',
    },
  },
  code: `
import fs from 'node:fs';
import fresh from './fresh.mjs';
const a = () => fresh(() => import('fresh:./a.mjs'));
const c = () => fresh(() => import('fresh:./c.cjs'));
const [one, two] = [await a(), await a()];
console.log(one.n, one.dep, two.n, two.dep, one === two);
console.log((await import('./a.mjs')).n, (await import('./a.mjs')).n);
console.log((await c()).n, (await c()).n, (await import('./c.cjs')).n);
fs.writeFileSync('./a.mjs', "export const n = 'edited';");
console.log((await a()).n, (await import('./a.mjs')).n);
`,
} satisfies ParityCase;
