import type { ParityCase } from '../../src/types.ts';

/** Exports named before what they name, and a module whose one top-level wait is `await using`. */
export default {
  setup: {
    files: {
      'dep.mjs':
        "export const x = 'x'; export default 'd'; export let n = 0; export const up = () => { n++; };",
      'early.mjs':
        "export { x, d as default, all, late, fn };\nexport { late as 'a-b' };\nimport d, { x } from './dep.mjs';\nimport * as all from './dep.mjs';\nlet late = 'late';\nfunction fn() { return x + late; }",
      'again.mjs':
        "export { n, up } from './dep.mjs'\nexport * as ns from './dep.mjs'\nexport * from './dep.mjs'\n;[1].forEach(() => {}); export const last = 1",
      'star-name.mjs': "const s = 'star'; export { s as '*' };",
      'star-user.mjs':
        "import { '*' as all } from './star-name.mjs'; export { '*' as re, '*' } from './star-name.mjs'; export const seen = all;",
      'circle-a.mjs':
        "export { b }; import { b, seen } from './circle-b.mjs'; export var v = 'v'; export { seen };",
      'circle-b.mjs':
        "import * as a from './circle-a.mjs'; const read = (f) => { try { return f(); } catch (e) { return e.name; } }; export const seen = [Reflect.ownKeys(a).length, read(() => a.v), read(() => a.b)].join('|'); export const b = 'b';",
      'using.mjs':
        "globalThis.order = []; { await using r = { async [Symbol.asyncDispose]() { order.push('disposed'); } }; order.push('body'); } export const done = order.join();",
      'using-top.mjs':
        "await using r = { [Symbol.dispose]() { globalThis.gone = 'gone'; } }; export const z = 1;",
    },
  },
  code: `
const show = (ns) => Object.keys(ns).map((key) => key + '=' + (typeof ns[key] === 'function' ? 'f' : typeof ns[key] === 'object' ? 'o' : ns[key])).join();
(async () => {
  for (const file of ['early', 'again', 'star-user', 'circle-a', 'circle-b', 'using', 'using-top']) console.log(file, show(await import('./' + file + '.mjs').catch((e) => ({ error: e.name + e.message }))));
  const again = await import('./again.mjs');
  again.up();
  console.log(again.n, again.ns.n, (await import('./early.mjs')).fn(), globalThis.gone);
})();
`,
} satisfies ParityCase;
