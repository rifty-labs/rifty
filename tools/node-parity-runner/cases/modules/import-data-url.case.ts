import type { ParityCase } from '../../src/types.ts';

/**
 * `import` of a `data:` URL: its forms, what is no module, what a module there names, its stack. Not here:
 * `import.meta.filename` and `dirname`; the attribute JSON needs (compat, "Import attributes").
 */
export default {
  kind: 'esm',
  setup: {
    files: {
      'x.mjs': 'export default 5;',
      'node_modules/dep/index.js': 'module.exports = 1;',
    },
  },
  code: String.raw`
const show = async (name, read) => {
  try {
    console.log(name, '=>', JSON.stringify(await read()));
  } catch (error) {
    const { name: kind, code, message } = error;
    console.log(name, '!!', kind, code, String(message).split('\n')[0]);
  }
};
const js = (text) => 'data:text/javascript,' + encodeURIComponent(text);
const json = { with: { type: 'json' } };

for (const url of [
  js('export default 1; export const a = 2'),
  'data:text/javascript;base64,' + Buffer.from('export default "я"').toString('base64'),
  'data:text/javascript,export default 1 + 2   ',
  'data:text/javascript,\texport default\n 4',
  'data:text/javascript;charset=utf-8,export default "%D1%8F"',
  'DATA:Text/JavaScript,export default 1',
  ' data: text/javascript ,export default 1',
  'data:application/javascript,export default 1',
  'data:text/javascript;base64,ZXhwb3J0IGRlZmF1bHQgMQ',
  'data:text/javascript;base64,ZXhw b3J0IGRlZmF1bHQgMQ==',
  'data:text/javascript;foo=bar; BASE64,ZXhwb3J0IGRlZmF1bHQgMQ%3D%3D',
  'data:text/javascript;base64,@@@',
  'data:text/javascript,export default "%zz%"',
  'data:text/javascript,export default "é"',
  'data:text/javascript,%EF%BB%BFexport default 1',
  'data:text/javascript,%23!x%0Aexport default 1',
  'data:text/javascript,export default 1#hash',
  'data:text/javascript,#!x',
  'data:text/javascript',
  'data:text/plain',
  'data:text/plain,hello',
  'data:text/typescript,export default 1',
  'data:application/ld+json,1',
  'data:,export default 1',
  'data:;base64,ZXhwb3J0',
])
  await show(JSON.stringify(url), async () => ({ ...(await import(url)) }));
for (const url of ['data:application/json,{"a":1}', 'data:application/json;charset=utf-8,%EF%BB%BF1', 'data:application/json,{"a":'])
  await show(url, async () => (await import(url, json)).default);

const made = async (text) => (await import(js(text))).default;
await show('url', () => made('export default [import.meta.url, import.meta.main, typeof require, typeof module]'));
await show('await', () => made('export default await Promise.resolve(3)'));
await show('builtins', () => made('import fs from "fs"; import { join } from "node:path"; const { dirname } = await import("node:path"); export default [typeof fs.readFile, join("a", "b"), dirname("a/b")]'));
await show('file', () => made('import five from ' + JSON.stringify(new URL('./x.mjs', import.meta.url).href) + '; export default five'));
await show('no file', () => made('import "file:///nowhere/x.mjs"'));
await show('no package', () => made('import "file:///nowhere/"'));
await show('data', () => made('import seven from ' + JSON.stringify(js('export default 7')) + '; export default seven'));
await show('resolve', () => made('export default [import.meta.resolve("fs"), import.meta.resolve("data:text/plain,1")]'));
for (const name of ['./x.mjs', '../x.mjs', '/x.mjs', 'dep', 'dep/index.js', '#x', ''])
  for (const text of ['import ' + JSON.stringify(name), 'await import(' + JSON.stringify(name) + ')', 'import.meta.resolve(' + JSON.stringify(name) + ')'])
    await show(text, () => made(text));

const same = async (one, other, options) => (await import(one, options)) === (await import(other, options));
await show('one module', () => same(js('export default {}'), js('export default {}')));
await show('another hash', () => same(js('export default {}'), js('export default {}') + '#1'));
await show('one JSON', () => same('data:application/json,[]', 'data:application/json,[]', json));
await show('require', () => import('node:module').then(({ createRequire }) => createRequire(import.meta.url)('data:text/javascript,1')));
await show('in require.cache', () => import('node:module').then(({ default: Module }) => Object.keys(Module._cache).filter((id) => id.startsWith('data:'))));

try {
  await made('\n\nthrow new Error("boom")');
} catch (error) {
  console.log(error.stack.split('\n').slice(0, 2).join('\n'));
}
console.log((await made('export default () => new Error("in").stack.split("\\n")[1]'))());
console.log((await import('data:text/javascript,export default new Error("a space").stack.split("\\n")[1]')).default);
`,
} satisfies ParityCase;
