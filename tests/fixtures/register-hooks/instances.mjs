// One instance of an ES module per URL; a CommonJS file is one, whatever its query.
import { registerHooks } from 'node:module';
const stamp = 'globalThis.n = (globalThis.n ?? 0) + 1; export const n = globalThis.n;';
const { writeFileSync } = await import('node:fs');
const at = (name) => new URL(name, import.meta.url);
writeFileSync(at('./config.mjs'), `${stamp} export const v = 'old';`);
const before = await import('./config.mjs');
// As Tailwind: a module's own imports take its id.
registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    const id = /\?id=\d+/.exec(context.parentURL)?.[0];
    return id && found.url.startsWith('file:') ? { ...found, url: found.url + id } : found;
  },
});
console.log('same URL', before === (await import('./config.mjs')));
writeFileSync(at('./config.mjs'), `${stamp} export const v = 'new';`);
const after = await import('./config.mjs?t=1');
console.log('edited', after.v, after.n, after === (await import('./config.mjs?t=1')));
console.log('hash', (await import('./config.mjs?t=1#h')).n, before.v, before.n);
writeFileSync(
  at('./plugin.mjs'),
  "import { w } from './width.mjs'; const m = import.meta; export default [w, m.url.split('/').pop(), m.filename.split('/').pop(), m.main, m.resolve('./a.mjs').split('/').pop()];",
);
for (const [id, w] of ['3px', '5px'].entries()) {
  writeFileSync(at('./width.mjs'), `export const w = '${w}';`);
  console.log('dependency', JSON.stringify((await import(`./plugin.mjs?id=${id}`)).default));
}
writeFileSync(at('./one.cjs'), 'module.exports = {};');
const cjs = await Promise.all(['', '?1', '?2'].map((q) => import(`./one.cjs${q}`)));
console.log('CommonJS', new Set(cjs.map((m) => m.default)).size);
const { createRequire } = await import('node:module');
delete createRequire(import.meta.url).cache[at('./one.cjs').pathname];
const fresh = await Promise.all(['', '?1', '?3'].map((q) => import(`./one.cjs${q}`)));
console.log(
  'gone from require.cache',
  fresh.map((m) => m.default === cjs[0].default),
);
const json = async (q) => (await import(`./edited.json${q}`, { with: { type: 'json' } })).default;
writeFileSync(at('./edited.json'), '"old"');
const values = [await json(''), await json('?1')];
writeFileSync(at('./edited.json'), '"new"');
console.log('JSON', values, await json(''), await json('?1'), await json('?2'));
writeFileSync(at('./cycle.cjs'), "require('./cycle.mjs');");
writeFileSync(at('./cycle.mjs'), "import './cycle.cjs?1';");
console.log('cycle', await import('./cycle.cjs').catch((error) => error.code));
registerHooks({
  load: (url, context, next) =>
    url.includes('/given.cjs')
      ? { format: 'commonjs', shortCircuit: true, source: 'module.exports = {};' }
      : next(url, context),
});
writeFileSync(at('./given.cjs'), '');
const given = await Promise.all(['', '?1', '?2'].map((q) => import(`./given.cjs${q}`))).catch(
  (error) => [{ default: error.message }],
);
console.log('text of a hook', given.length, new Set(given.map((m) => m.default)).size);
