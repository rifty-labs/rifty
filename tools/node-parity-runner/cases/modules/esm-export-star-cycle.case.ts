import type { ParityCase } from '../../src/types.ts';

/** `export *` in a circle: each name leads to the module that defines it, a name two modules define goes as V8 walks them. */
export default {
  setup: {
    files: {
      'a.mjs':
        "export * from './b.mjs'; export * from './c.mjs'; export * from './d.mjs'; export const a = 'a';",
      'b.mjs': "export * from './a.mjs'; export * from './d.mjs'; export const b = 'b';",
      'c.mjs': "export * from './e.mjs';",
      'd.mjs': "export * from './e.mjs';",
      'e.mjs': "export const x = 'e'; export let live = 0; export const up = () => { live++; };",
      'self.mjs': "export * from './self.mjs'; export const own = 1;",
      'p.mjs': "export * from './q.mjs'; export * from './v1.mjs';",
      'q.mjs': "export * from './p.mjs'; export * from './v2.mjs';",
      'v1.mjs': 'export const v = 1, one = 1;',
      'v2.mjs': 'export const v = 2, two = 2;',
      'amb.mjs': "export * from './v1.mjs'; export * from './v2.mjs';",
      'v3.mjs': 'export const v = 3;',
      'over.mjs': "export * from './amb.mjs'; export * from './v3.mjs';",
      'asks.mjs': "import { v } from './over.mjs';",
      'r.mjs': "export * from './s.mjs'; export * from './v1.mjs';",
      's.mjs': "export * from './r.mjs'; export * from './v2.mjs';",
      'named.mjs': "export { x as y } from './b.mjs'; import { up } from './a.mjs'; export { up };",
    },
  },
  code: `
(async () => {
  for (const file of ['a', 'b', 'self', 'p', 'q', 's', 'r', 'p', 'over', 'named']) {
    const ns = await import('./' + file + '.mjs');
    console.log(file, Object.keys(ns).map((key) => key + '=' + (typeof ns[key] === 'function' ? 'f' : ns[key])).join());
  }
  await import('./asks.mjs').catch((error) => console.log(error.name, error.message));
  const a = await import('./a.mjs');
  a.up();
  console.log(a.live, (await import('./b.mjs')).live);
})();
`,
} satisfies ParityCase;
