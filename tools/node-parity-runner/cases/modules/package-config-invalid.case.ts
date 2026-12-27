import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** What Node takes as a package.json: its outermost members, whatever nests in them. */
const M = '"type":"module"';
const texts: Record<string, string> = {
  bom: `\uFEFF{${M}}`,
  empty: '',
  space: ' \n',
  null: 'null',
  array: '[]',
  number: '1',
  string: '"x"',
  open: '{',
  cut: `{${M}`,
  'cut-string': '{"type":"mod',
  'cut-nested': '{"a":{"b":1',
  'garbage-after': `{${M}} x`,
  'object-after': `{${M}}{}`,
  'brace-after': `{${M}}}`,
  'open-after': `{${M}} {`,
  'other-space': `{\u00a0${M}}`,
  'trailing-top': `{${M},}`,
  'leading-comma': `{,${M}}`,
  'double-comma': `{"a":1,,${M}}`,
  'missing-comma': `{"a":1 ${M}}`,
  'trailing-nested': `{"scripts":{"a":"b",},${M}}`,
  'nested-hole': `{"files":[1,,2],${M}}`,
  'nested-unbalanced': `{"scripts":{"a":[},${M}}`,
  'nested-brace-in-string': `{"scripts":{"a":"}",},${M}}`,
  'nested-newline': `{"scripts":{"a":"b\nc"},${M}}`,
  'nested-escape': `{"scripts":{"a":"\\q"},${M}}`,
  scalar: `{"a":tru,${M}}`,
  'bare-word': `{"a":oops,${M}}`,
  'single-quotes': "{'type':'module'}",
  comment: `{/* c */${M}}`,
  'no-colon': '{"type" "module"}',
  'no-value': '{"type":}',
  'key-number': `{1:2,${M}}`,
  'type-number': '{"type":5}',
  'type-null': '{"type":null}',
  'type-object': '{"type":{},"a":tru}',
  'type-other': '{"type":"wat"}',
  'type-twice': `{"type":"commonjs",${M}}`,
  'type-twice-broken': `{"type":"commonjs",${M},"a":tru}`,
  'type-escape': '{"type":"\\u006dodule","a":tru}',
  'type-bad-escape': '{"type":"mod\\qule"}',
  'newline-in-string': `{"a":"b\nc",${M}}`,
  'name-number': `{"name":5,${M}}`,
  'main-number': `{"main":5,${M}}`,
  'main-bad-escape': `{"main":".\\lib\\x.js",${M}}`,
  'main-broken-beside': `{"main":"x.js","a":tru,${M}}`,
  'exports-beside': `{"exports":"./x.js","a":tru,${M}}`,
  'exports-map-beside': `{"exports":{".":"./x.js"},"imports":{"#x":"./x.js"},"a":tru,${M}}`,
  'exports-trailing': `{"exports":{".":"./x.js",},${M}}`,
  'exports-hole': `{"exports":["./x.js",],${M}}`,
  'exports-bad-escape': `{"exports":"./x\\q.js",${M}}`,
  'imports-trailing': `{"imports":{"#x":"./x.js",},${M}}`,
};
const files: Record<string, string> = { 'project/package.json': '{}' };
const KIND = 'console.log(typeof module === "object" ? "commonjs" : "module");';
for (const [name, text] of Object.entries(texts)) {
  const dir = `project/node_modules/${name}`;
  files[`${dir}/package.json`] = text;
  files[`${dir}/index.js`] = files[`${dir}/x.js`] = '';
  files[`${dir}/a.js`] = files[`${dir}/b.js`] = KIND;
  files[`${dir}/z.foo`] = files[`${dir}/z.wasm`] = '';
  files[`${dir}/p.mjs`] = 'import "whole";';
  files[`${dir}/c.cjs`] = files[`${dir}/d.mjs`] = KIND;
}
files['project/node_modules/whole/index.js'] = '';
files['project/texts.mjs'] = `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const name of ${JSON.stringify(Object.keys(texts))}) {
  const dir = './node_modules/' + name;
  const ways = {
    'require .js': () => require(dir + '/a.js'), 'import .js': () => import(dir + '/b.js').then(() => 1),
    'require .cjs': () => require(dir + '/c.cjs'), 'import .mjs': () => import(dir + '/d.mjs').then(() => 1),
    'resolve .js': () => require.resolve(dir + '/a.js'), 'asked beside .js': () => (createRequire(new URL(dir + '/x.js', import.meta.url))('./c.cjs'), 1),
    directory: () => (require(dir), 1), 'name in .mjs': () => import(dir + '/p.mjs').then(() => 1),
    'import .foo': () => import(dir + '/z.foo'), 'resolve .wasm': () => import.meta.resolve(dir + '/z.wasm'),
    require: () => require.resolve(name), import: () => import.meta.resolve(name),
    imports: () => createRequire(new URL(dir + '/x.js', import.meta.url)).resolve('#x'),
  };
  for (const [way, go] of Object.entries(ways)) {
    try { const got = await go(); console.log(name, way, typeof got === 'string' ? got.replace('file://', '') : 'ok'); }
    catch (e) { console.log(name, way, e.code, ...(e.code === 'MODULE_NOT_FOUND' ? [] : [e.name, e.message, Object.keys(e).join()])); }
  }
}`;

/** When Node reads it: `{` beside a program that asks for one thing. */
const beside: Record<string, string> = { 'm.json': '1' };
for (const name of ['m.js', 'm.ts', 'm', 'm.foo', 'm.cjs', 'm.mjs', 'm.mts', 'm.cts'])
  beside[name] = 'console.log("ran")';
const asked = ['node:fs', './y.cjs', './y.mjs', './y.js', './y.json', './y.ts', './y', './sub'];
asked.push('foo', 'bar', './absent', 'absent');
// `import('./sub')` loads here: esm-loader-node-divergences.
const ask = (
  list: string[],
) => `const name = (e) => (/^(?!ERR_INVALID)/.test(e.code) ? 'not found' : e.message);
(async () => { for (const s of ${JSON.stringify(list)}) {`;
beside['requires.cjs'] =
  `${ask(asked)} try { require(s); console.log(s, 'ran'); } catch (e) { console.log(s, name(e)); } } })();`;
beside['imports.mjs'] = beside['imports.cjs'] =
  `${ask(asked.filter((s) => s !== './sub'))} await import(s, s.endsWith('json') ? { with: { type: 'json' } } : {}).then(() => console.log(s, 'ran'), (e) => console.log(s, name(e))); } })();`;
beside['reexports.cjs'] = `if (false) module.exports = require('./y.cjs');
exports.ok = console.log('ran');`;
const programs = Object.keys(beside);
beside['named.js'] = 'exports.named = 1;';
beside['es.js'] = 'export const es = "ran";';
for (const name of [
  'y.cjs',
  'y.mjs',
  'y.js',
  'y.ts',
  'y',
  'sub/index.js',
  'node_modules/foo/index.js',
])
  beside[name] = '';
beside['y.json'] = '1';
beside['sub/package.json'] = '{}';
beside['node_modules/bar/package.json'] = '{"exports":"./i.js"}';
beside['node_modules/bar/i.js'] = '';
// Refused, then mended while the process runs, as an editor saves it: read again.
beside['mended.cjs'] = `const fs = require('node:fs'), { createRequire } = require('node:module');
const late = __dirname + '/late/', ask = createRequire(late + 'x.cjs');
// Whole, it is kept: broken again and mended again it is not read.
for (const [file, text] of [['a', ''], ['a', '{"type":"commonjs"}'], ['b', '{'], ['c', '{"type":"module"}']]) {
  fs.writeFileSync(late + 'package.json', text);
  try { console.log(ask('./' + file + '.js')); } catch (e) { console.log(e.code); }
}`;
for (const name of ['a', 'b', 'c']) beside[`late/${name}.js`] = 'module.exports = "ran";';
for (const [name, text] of Object.entries(beside)) files[`project/beside/${name}`] = text;
files['project/beside/package.json'] = '{';
// Broken `exports` alone: a CommonJS main does not read them, an ES module and `--check` do.
for (const [dir, type] of [
  ['lazy', ''],
  ['lazy-module', '"type":"module",'],
]) {
  files[`project/${dir}/package.json`] = `{${type}"exports":{,}}`;
  for (const name of ['m.js', 'm.ts', 'm.cjs', 'm'])
    files[`project/${dir}/${name}`] = 'console.log("ran")';
  for (const name of ['e.js', 'e.ts', 'e.mjs'])
    files[`project/${dir}/${name}`] = 'import "node:fs"; console.log("ran")';
}
// A handler of the program's own reads no package.json.
files['project/handler.cjs'] = `const js = require.extensions['.js'];
for (const type of ['.js', '.ts']) {
  require.extensions[type] = (module) => { module.exports = 'its own'; };
  console.log(require('./beside/y' + type));
}
// A hook that names the format does not spare the file, a guest's \`Object.prototype.type\` is no member.
const { registerHooks } = require('node:module');
require.extensions['.js'] = js;
const url = require('node:url').pathToFileURL(__dirname + '/beside/m.js').href;
registerHooks({ resolve: (s, c, next) => (s === 'v:m' ? { url, format: 'commonjs', shortCircuit: true } : next(s, c)) });
try { require('v:m'); } catch (e) { console.log(e.code); }
Object.prototype.type = 1;
require('./own/m.js');`;
files['project/own/package.json'] = '{}';
files['project/own/m.js'] = 'console.log("ran")';
files['project/hooks.cjs'] =
  "require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c), load: (u, c, next) => next(u, c) });";
// What is not run is not refused: a re-export behind an `if`, a format a hook gave. A package whose `main`
// lies beside a broken file is found, and refused when loaded.
files['project/spared.mjs'] = `import { createRequire, registerHooks } from 'node:module';
import { named } from './absent-too.cjs';
import { ok } from './beside/reexports.cjs';
console.log(named, ok);
const require = createRequire(import.meta.url);
for (const go of [require.resolve, require]) try { console.log(go('nst')); } catch (e) { console.log(e.code); }
const url = new URL('./beside/es.js', import.meta.url).href;
registerHooks({ resolve: (s, c, next) => (s === 'v:es' ? { url, format: 'module', shortCircuit: true } : next(s, c)) });
console.log((await import('v:es')).es);`;
files['project/absent-too.cjs'] =
  'if (false) __export(require("./beside/named.js"));\nif (false) __export(require("./absent.cjs"));';
files['project/node_modules/nst/package.json'] = '{"main":"lib/i.js"}';
files['project/node_modules/nst/lib/package.json'] = '{';
files['project/node_modules/nst/lib/i.js'] = '';
const lazy = ['lazy', 'lazy-module'].flatMap((dir) =>
  ['m.js', 'm.ts', 'm.cjs', 'm', 'e.js', 'e.ts', 'e.mjs'].flatMap((name) => [
    [`${dir}/${name}`],
    ['-r', './hooks.cjs', `${dir}/${name}`],
    ['--check', `${dir}/${name}`],
  ]),
);
// Runs here: esm-loader-node-divergences.
lazy.splice(
  lazy.findIndex(([file]) => file === 'lazy/e.ts'),
  1,
);
const runs = [...programs, 'mended.cjs'].flatMap((p) => [
  [`beside/${p}`],
  ['-r', './hooks.cjs', `beside/${p}`],
]);
runs.push(
  ...lazy,
  ['--no-strip-types', 'beside/m.mts'],
  ['--no-strip-types', 'beside/m.cts'],
  ['handler.cjs'],
  ['spared.mjs'],
  ['-r', './hooks.cjs', 'spared.mjs'],
);

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length + 1,
  setup: { files },
  code: `${RUN_NODE}
const fault = (text) => /\\w*Error\\b.*/.exec(clean(text))?.[0];
(async () => {
  await run(['texts.mjs'], { show: () => '' });
  for (const args of ${JSON.stringify(runs)}) await run(args, { show: fault });
})();`,
} satisfies ParityCase;
