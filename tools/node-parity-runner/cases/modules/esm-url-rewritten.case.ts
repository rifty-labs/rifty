import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** What a URL has loaded is its module, whatever its file holds since; a new URL reads the file. */
const edit = `import { writeFileSync as w, unlinkSync } from 'node:fs';
const show = (m) => JSON.stringify([Object.keys(m).sort(), m.default ?? null]);
`;
const files: Record<string, string> = {
  'project/package.json': '{}',
  'project/hooks.cjs':
    "require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c), load: (u, c, next) => next(u, c) });",
  'project/to-commonjs.mjs': `${edit}for (const [file, first] of [['x.js', '?1'], ['y.js', '']]) {
  w(file, 'export default 1');
  const a = await import('./' + file + first);
  w(file, 'module.exports = 2');
  const b = await import('./' + file + '?2'), c = await import('./' + file + first);
  console.log(file, a === c, show(b), show(c), (await import('./' + file + '?2')) === b);
}`,
  'project/to-module.mjs': `${edit}for (const [file, first] of [['x.js', '?1'], ['y.js', '']]) {
  w(file, 'exports.old = 1');
  const a = await import('./' + file + first);
  w(file, 'export default 2');
  const b = await import('./' + file + '?2'), c = await import('./' + file + (first ? '' : '?3')), d = await import('./' + file + first);
  console.log(file, a === d, b === c, show(b), show(c), show(d));
}`,
  'project/required.mjs': `${edit}import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
w('x.js', 'exports.old = 1');
const old = require('./x.js');
w('x.js', 'export default 2');
console.log(show(await import('./x.js')), require('./x.js') === old, show(await import('./x.js?1')));`,
  'project/required-module.cjs': `const fs = require('node:fs');
const show = (m) => JSON.stringify([Object.keys(m).sort(), m.default ?? null]);
(async () => {
  fs.writeFileSync('x.js', 'export const old = 1');
  const first = require('./x.js');
  fs.writeFileSync('x.js', 'exports.fresh = 2');
  console.log(require('./x.js') === first, (await import('./x.js')) === first, show(await import('./x.js?1')), require('./x.js') === first);
  delete require.cache[require.resolve('./x.js')];
  console.log(show(require('./x.js')), (await import('./x.js')) === first, show(await import('./x.js?1')), show(await import('./x.js?2')));
})();`,
  'project/again.cjs': `const fs = require('node:fs');
fs.writeFileSync('c.js', 'exports.a = 1');
const one = require('./c.js');
fs.writeFileSync('c.js', 'export const b = 2');
delete require.cache[require.resolve('./c.js')];
const two = require('./c.js');
console.log(Object.keys(one), Object.keys(two), require('./c.js') === two);`,
  'project/from-commonjs.cjs': `const fs = require('node:fs');
(async () => {
  for (const q of ['', '?1']) {
    fs.writeFileSync('cfg.js', 'module.exports = 1');
    const a = await import('./cfg.js' + q);
    fs.writeFileSync('cfg.js', 'export default 2');
    const b = await import('./cfg.js' + q);
    console.log(a === b, a.default, b.default);
    delete require.cache[require.resolve('./cfg.js')];
  }
})();`,
  'project/typescript.mjs': `${edit}w('x.ts', 'export const v: number = 1');
const a = await import('./x.ts?1');
w('x.ts', 'export enum E { a }');
console.log((await import('./x.ts?1')) === a, await import('./x.ts?2').catch((e) => e.code));`,
  // An optional config: read, gone, back.
  'project/poll.mjs': `${edit}for (const base of [new URL('./opt.config.mjs', import.meta.url).href, './opt.config.mjs']) {
  const load = (n) => import(base + '?t=' + n + base.length).then((m) => m.default, (e) => e.code);
  w('opt.config.mjs', 'export default "user"'); console.log(await load(1));
  unlinkSync('opt.config.mjs'); console.log(await load(2));
  w('opt.config.mjs', 'export default "user2"'); console.log(await load(3));
  unlinkSync('opt.config.mjs');
}`,
  // The names of a CommonJS namespace are of the run it shows.
  'project/names.mjs': `${edit}import { createRequire } from 'node:module';
w('lib.cjs', 'exports.x = 1');
await import('./lib.cjs?1');
w('lib.cjs', 'exports.y = 2');
console.log(show(await import('./lib.cjs?2')), show(await import('./lib.cjs')));
w('named.mjs', 'import { x } from "./lib.cjs?3"; export default x;');
console.log(show(await import('./named.mjs')));
delete createRequire(import.meta.url).cache[new URL('./lib.cjs', import.meta.url).pathname];
w('named.mjs', 'import { y } from "./lib.cjs?4"; export default y;');
console.log(show(await import('./named.mjs?2')));
w('data.json', '{"a":1}');
const json = { with: { type: 'json' } };
await import('./data.json?1', json);
w('data.json', '{"b":2}');
console.log((await import('./data.json?2', json)).default);`,
  // An old URL has the names of its own run, not of the run a new one made.
  'project/old-names.mjs': `${edit}import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
w('x.cjs', 'exports.x = 42');
await import('./x.cjs?one');
delete require.cache[require.resolve('./x.cjs')];
w('x.cjs', 'exports.y = 2');
await import('./x.cjs?two');
w('old.mjs', 'import { x } from "./x.cjs?one"; export default x;');
w('new.mjs', 'import { y } from "./x.cjs?two"; export default y;');
console.log((await import('./old.mjs')).default, (await import('./new.mjs')).default);`,
  // `require` of a file whose URL holds its earlier CommonJS run.
  'project/imported-first.mjs': `${edit}import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
w('x.js', 'exports.x = 1');
const first = await import('./x.js');
delete require.cache[require.resolve('./x.js')];
w('x.js', 'export const y = 2');
console.log(require('./x.js') === first.default, (await import('./x.js')) === first, (await import('./x.js?2')).y);`,
  // A refused `require` keeps the text it read.
  'project/refused.mjs': `${edit}import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const asked = () => { try { return Object.keys(require('./a.mjs')); } catch (e) { return e.code; } };
w('a.mjs', 'await 0; export const x = 1');
console.log(asked());
w('a.mjs', 'export const x = 2');
console.log(asked(), (await import('./a.mjs')).x, (await import('./a.mjs?2')).x);`,
  'project/typescript-commonjs.mjs': `${edit}w('x.ts', 'const v: number = 1; module.exports = { v };');
const a = await import('./x.ts');
w('x.ts', 'enum E { a } module.exports = E;');
console.log((await import('./x.ts')) === a, a.default.v, await import('./x.ts?2').catch((e) => e.code));`,
  // A text that did not parse leaves nothing at its URL; one that threw stays so.
  'project/mended.mjs': `${edit}const json = { with: { type: 'json' } };
const read = (s, o) => import(s, o).then((m) => m.default, (e) => (e instanceof TypeError ? 'threw' : 'refused'));
for (const q of ['', '?1']) {
  for (const [bad, good] of [['export default {', 'export default 1'], ['export default {', 'module.exports = 2'], ['throw new TypeError()', 'module.exports = 3']]) {
    const file = './a' + q.length + bad.length + good.length + '.js' + q;
    w(file.replace(/\\?.*/, ''), bad); const before = await read(file);
    w(file.replace(/\\?.*/, ''), good); console.log(before, await read(file));
  }
  w('a.json', '{'); const before = await read('./a.json' + q, json);
  w('a.json', '4'); console.log(before, await read('./a.json' + q, json));
}`,
  'project/spelled.mjs': `for (const s of ['./one.cjs\\t', './on\\ne.cjs']) console.log((await import(s)).x);`,
  // Two URLs of one CommonJS file are two sources of a name.
  'project/barrel.mjs': `import { x } from './both.mjs'; console.log(x);`,
  'project/both.mjs': `export * from './one.cjs?a'; export * from './one.cjs?b';`,
  'project/barrel-same.mjs': `import { x } from './both-same.mjs'; console.log(x);`,
  'project/both-same.mjs': `export * from './one.cjs?a'; export * from './one.cjs?a';`,
  'project/one.cjs': "exports.x = 1; console.log('ran');",
  'project/preload.mjs': "console.log(import.meta.url.split('/').pop());",
  'project/main.mjs': "console.log('main');",
};
const programs = [
  'to-commonjs.mjs',
  'to-module.mjs',
  'required.mjs',
  'required-module.cjs',
  'again.cjs',
  'from-commonjs.cjs',
  'typescript.mjs',
  'poll.mjs',
  'names.mjs',
  'old-names.mjs',
  'imported-first.mjs',
  'refused.mjs',
  'typescript-commonjs.mjs',
  'spelled.mjs',
  'barrel.mjs',
  'barrel-same.mjs',
];
const plain = [...programs.map((p) => [p]), ['--import', './preload.mjs?a', 'main.mjs']];
const hooked = plain.map((args) => ['-r', './hooks.cjs', ...args]);
// Under hooks a mended file needs a new URL (compat, `module.registerHooks()`).
const runs = [...plain, ['mended.mjs'], ...hooked];

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `${RUN_NODE}
const kind = (text) => /[A-Za-z]*Error|$/.exec(text)[0];
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show: kind }); })();`,
} satisfies ParityCase;
