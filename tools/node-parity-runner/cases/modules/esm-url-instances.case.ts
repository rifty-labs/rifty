import type { ParityCase } from '../../src/types.ts';

/**
 * An ES module is one instance per URL: query and hash count, spelling does not. CommonJS under it
 * runs once per file; `require`, `import.meta.filename` and the entry know the file only.
 */
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'm.mjs': `
        globalThis.urlRuns = (globalThis.urlRuns ?? 0) + 1;
        export const n = globalThis.urlRuns;
        export let live = 0;
        export const bump = () => ++live;
        export const url = import.meta.url.split('/').pop();
        export const file = import.meta.filename.split('/').pop();
        export const main = import.meta.main;
      `,
      'a.mjs': `
        import * as b from './b.mjs?1';
        import s from './shared.cjs?a';
        export const name = 'a' + new URL(import.meta.url).search;
        export const seen = () => b.name + b.back();
        export { s };
        console.log('run', name);
      `,
      'b.mjs': `
        import * as a from './a.mjs?2';
        import s from './shared.cjs?b#h';
        export const name = 'b' + new URL(import.meta.url).search;
        export const back = () => '<' + a.name + (a.s === s) + '>';
        console.log('run', name);
      `,
      'shared.cjs':
        'globalThis.urlCjs = (globalThis.urlCjs ?? 0) + 1; module.exports = { n: globalThis.urlCjs, id: module.id.split("/").pop() }; exports = module.exports; exports.named = 1;',
      'dynamic.cjs': `
        module.exports = () => Promise.all([import('./m.mjs?c1'), import('./m.mjs?c2'), import('./m.mjs?c1')])
          .then(([a, b, c]) => [a.url, b.url, a === c, a === b]);
      `,
      'static.mjs': `
        import * as p from './shared.cjs';
        import * as x from './shared.cjs?1';
        import * as y from './shared.cjs?2';
        import * as z from './shared.cjs?1';
        export default [p === x, x === y, x === z, x.default === y.default, y.default === p.default];
      `,
      'data.json': '{"v":1}',
      'q?x.mjs': "export default 'the file q?x.mjs';",
      'sub/readme.md': '',
      'package.json': '{"imports":{"#own":"./m.mjs","#pat/*":"./*"}}',
      'node_modules/plain/package.json': '{"name":"plain","type":"module","main":"lib/x.js"}',
      'node_modules/plain/lib/x.js':
        "export default import.meta.url.split('/node_modules/').pop();",
      'node_modules/exp/package.json':
        '{"name":"exp","type":"module","exports":{".":"./lib/x.js","./s":"./lib/x.js","./p/*":"./lib/*"}}',
      'node_modules/exp/lib/x.js': "export default import.meta.url.split('/node_modules/').pop();",
    },
  },
  code: `
import { createRequire } from 'node:module';
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
const show = async (label, run) => {
  try { console.log(label, JSON.stringify(await run())); }
  catch (e) { console.log(label, e.code ?? e.name); }
};

for (const s of ['./m.mjs', './m.mjs?a', './m.mjs?a', './m.mjs?b', './m.mjs#h', './m.mjs?a#h', './m.mjs?', './m.mjs#',
  './m.mjs?a%20b', './m.mjs?a b', './%6d.mjs?a', '#own', '#pat/m.mjs?a'])
  await show(s, async () => { const m = await import(s); return [m.n, m.url, m.file, m.main]; });
await show('file: URL, absolute path', async () => {
  const known = await import('./m.mjs?a');
  return [known === await import(here + 'm.mjs?a'), known === await import(new URL(here + 'm.mjs').pathname + '?a')];
});
await show('live bindings apart', async () => {
  const x = await import('./m.mjs?a'), y = await import('./m.mjs?b');
  x.bump();
  return [x.live, y.live, x === await import('./m.mjs?a')];
});
await show('one CommonJS run', async () => {
  const x = await import('./shared.cjs?1'), y = await import('./shared.cjs?2');
  return [x.default.n, x.default === y.default, x === y, x.default.id, createRequire(import.meta.url)('./shared.cjs').n];
});
await show('static CommonJS', async () => (await import('./static.mjs')).default);
await show('cycle over queries', async () => { const a = await import('./a.mjs'); return [a.name, a.seen(), a.s.n]; });
await show('import() in CommonJS', async () => (await import('./dynamic.cjs')).default());
await show('json', async () => {
  const load = (s) => import(s, { with: { type: 'json' } });
  const [x, y, p, q] = [await load('./data.json?1'), await load('./data.json?2'), await load('./data.json'), await load('./data.json?1')];
  return [x.default.v, x.default === y.default, x.default === p.default, x === q];
});

for (const s of ['./q?x.mjs', './q%3Fx.mjs', './none.mjs?x', './sub?x', './%2fm.mjs', './m%zz.mjs', './m.mjs%3Fa',
  'plain', 'plain?a', 'plain/lib/x.js?a', 'plain/lib/x.js#h', 'plain/lib/%78.js?b', 'plain/none.js?a',
  'exp', 'exp?a', 'exp/s?a', 'exp/p/x.js?a', 'exp/p/x.js#h',
  './m.mjs?p=a/', './m.mjs#/x/..', 'plain/lib/x.js?p=a/', './m.mjs/?a', './sub/?a', './none.mjs?p=a/'])
  await show(s, async () => (await import(s)).default);
for (const s of ['./none.mjs?x#y', './none.mjs?p=a/', './sub/?x', './m.mjs/?x'])
  await import(s).catch((e) => console.log(e.url.replace(here, ''), e.message.includes('?')));

for (const s of ['./m.mjs?p=a/', './none.mjs?p=a/', './sub/?z', './m.mjs?x#y', './m.mjs?', './none.mjs?z', './none.mjs', './sub?z', './shared.cjs?q', 'plain/lib/x.js?a', '#pat/m.mjs?a', 'plain/none.js?a'])
  await show('resolve ' + s, () => import.meta.resolve(s).replace(here, ''));

const require = createRequire(import.meta.url);
await show('require', () => [require('./m.mjs').n, require('exp/p/x.js?a').default]);
await show('require query', () => require('./m.mjs?a'));
await show('require package query', () => require('plain/lib/x.js?a'));
`,
};

export default c;
