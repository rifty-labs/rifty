// TypeScript under hooks: files left as they are, text a load hook gives, a text the stripper refuses.
import { writeFileSync } from 'node:fs';
import Module, { createRequire, registerHooks } from 'node:module';

const require = createRequire(import.meta.url);
const print = (what, value) => console.log(what, JSON.stringify(value));
const file = (name, text) => writeFileSync(new URL(`./${name}`, import.meta.url), text);
file('t-esm.ts', "import type { X } from './no-such.ts';\nexport const v: number = 1;");
file('t-cjs.ts', 'const v: number = 2;\nexports.v = v;');
file('t-cts.cts', 'const v: number = 3;\nexports.v = v;');
file('t-mts.mts', 'export const v: number = 4;');
file('t-enum.mts', 'enum E { A }\nexport const v = E.A;');
file('t-changed.ts', 'export const v: number = 5;');
file('t-both.ts', 'enum E { A = 7 }\nexport const v = E.A;');
file('t-imports.mts', "import { v } from './t-cjs.ts';\nexport const w: number = v;");

const text = {
  'virtual:esm': ['module-typescript', 'export const v: number = 10;'],
  'virtual:cjs': ['commonjs-typescript', 'const v: number = 11;\nexports.v = v;'],
  'virtual:any': ['typescript', 'export const v: number = 12;'],
  'virtual:enum': ['module-typescript', 'enum E { A }'],
};
const formats = [];
registerHooks({
  resolve: (specifier, context, next) =>
    specifier in text ? { url: specifier, shortCircuit: true } : next(specifier, context),
  load(url, context, next) {
    if (url.endsWith('t-both.ts'))
      return { format: 'module', source: 'export const v = 7;', shortCircuit: true };
    if (url in text) return { format: text[url][0], source: text[url][1], shortCircuit: true };
    const result = next(url, context);
    if (/\.[mc]?ts/.test(url)) formats.push([url.split('/').pop(), context.format, result.format]);
    if (url.endsWith('changed.ts'))
      return { ...result, source: `${result.source}`.replace('5', '6') };
    return result;
  },
});
const told = (e) => [
  e.name,
  e.code,
  `${e.message}`.replaceAll(new URL('.', import.meta.url).href, ''),
];
for (const name of [
  './t-esm.ts',
  './t-cjs.ts',
  './t-cts.cts',
  './t-mts.mts',
  './t-imports.mts',
  './t-changed.ts',
  './t-enum.mts',
  './t-esm.ts?q',
  ...Object.keys(text),
]) {
  print(`import ${name}`, await import(name).then((m) => ({ ...m }), told));
}
const names = [
  './t-esm.ts',
  './t-cjs.ts',
  './t-cts.cts',
  './t-mts.mts',
  './t-changed.ts',
  ...Object.keys(text),
];
const load = (name) => {
  try {
    return { ...require(name) };
  } catch (e) {
    return told(e);
  }
};
for (const name of names) print(`require after import ${name}`, load(name));
print('require of a text a hook made', load('./t-both.ts'));
print('import after it', await import('./t-both.ts').then((m) => ({ ...m }), told));
for (const key of Object.keys(require.cache)) delete require.cache[key];
file('u-esm.ts', 'export const v: number = 21;');
file('u-cjs.ts', 'const v: number = 22;\nexports.v = v;');
file('u-cts.cts', 'const v: number = 23;\nexports.v = v;');
file('u-changed.ts', 'exports.v = 5 as number;');
for (const name of ['./u-esm.ts', './u-cjs.ts', './u-cts.cts', './u-changed.ts'])
  print(`require ${name}`, load(name));
print('formats', formats);
Module._extensions['.ts'] = (module, filename) => {
  console.log('handler', filename.split('/').pop());
  module.exports = { v: 'handled' };
};
file('h-one.ts', 'export const v: number = 31;');
file('h-two.ts', 'exports.v = 32 as number;');
print('require', load('./h-one.ts'));
print('import', { ...(await import('./h-two.ts')) });
