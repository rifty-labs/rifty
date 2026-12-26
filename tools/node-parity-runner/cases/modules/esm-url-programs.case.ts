import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** Whole programs over one ES module instance per URL: what an instance knows of its URL, and what a re-import reads. */
const files: Record<string, string> = {
  'project/package.json': '{"imports":{"#own/*":"./*"}}',
  // The query is the instance's alone: its own imports do not take it.
  'project/dependency.mjs': `import './m.mjs?a'; import './m.mjs?b'; console.log('runs', globalThis.runs, globalThis.shared);`,
  'project/m.mjs': `import { shared } from './shared.mjs'; globalThis.runs = (globalThis.runs ?? 0) + 1; export { shared };
export const at = [import.meta.url, import.meta.filename, import.meta.dirname].map((x) => x.split('/').slice(-1)[0]);`,
  'project/shared.mjs': `globalThis.shared = (globalThis.shared ?? 0) + 1; export const shared = import.meta.url.split('/').pop();`,
  'project/meta.mjs': `for (const q of ['?a=1&b=2', '?b=2&a=1', '?', '#', '?a#h', '?a%20b', '?ü'])
  console.log(q, ...(await import('./m.mjs' + q)).at);
console.log(globalThis.runs);`,
  'project/stack.mjs': `const names = (e) => e.stack.split('\\n').slice(0, 3).map((line) => line.replace(/\\(?file:.*\\/|\\(?\\/.*\\//, ''));
for (const q of ['?a', '?b#h', '']) {
  const { fail } = await import('./thrower.mjs' + q);
  try { fail(); } catch (e) { console.log(names(e)); }
  await import('./broken.mjs' + q).catch((e) => console.log(names(e).slice(0, 2)));
}`,
  // The columns of an instance are of the text it ran, whatever the file holds since.
  'project/columns.mjs': `import fs from 'node:fs';
const at = (m) => { try { m.f(); } catch (e) { return e.stack.split('\\n')[1].replace(/^.*\\//, ''); } };
fs.writeFileSync('col.mjs', 'import fs from "node:fs"; export const x = 1; export function f() { x; fs; throw new Error("a"); }');
const a = await import('./col.mjs?1');
fs.writeFileSync('col.mjs', '\\n\\nimport * as fs from "node:fs"; export const x = 1, y = 2; export default 3; export function f() { fs; y; x; throw new Error("b"); }');
console.log(at(a), at(await import('./col.mjs?2')), at(await import('./col.mjs')), at(a));`,
  'project/thrower.mjs': 'export function fail() {\n  throw new Error("x");\n}\n',
  'project/broken.mjs': '\n  null.x;\n',
  'project/mapped.mjs': `const { fail } = await import('./gen.mjs?v=1');
try { fail(); } catch (e) { console.log(e.stack.split('\\n').slice(1, 2).map((l) => l.trim().replace(/\\(?(?:file:)?\\/\\S*\\//, ''))); }`,
  'project/gen.mjs': `export function fail() { throw new Error('mapped'); }
//# sourceMappingURL=data:application/json,${encodeURIComponent(JSON.stringify({ version: 3, sources: ['origin.ts'], names: [], mappings: 'AAIA' }))}
`,
  // A cycle through an instance, and the one \`require\` shares.
  'project/cycle.mjs': `import { name as other } from './ring.mjs?r';
export const name = 'cycle' + new URL(import.meta.url).search;
console.log(name, other);`,
  'project/ring.mjs': `import * as back from './cycle.mjs';
export const name = 'ring' + new URL(import.meta.url).search;
try { back.name; } catch (e) { console.log(e.name); }`,
  'project/required.cjs': `const path = './m.mjs';
const one = require(path);
Promise.all([import(path), import(path + '?a'), import(path + '?a')]).then(([plain, a, again]) =>
  console.log(one === plain, one === a, a === again, globalThis.runs, require(path) === one));`,
  'project/imported-first.cjs': `import('./m.mjs?a').then((a) => { const r = require('./m.mjs'); console.log(a === r, globalThis.runs); });`,
  'project/links.mjs': `import { symlinkSync } from 'node:fs';
symlinkSync('m.mjs', new URL('./link.mjs', import.meta.url));
const [a, b, c] = [await import('./link.mjs?a'), await import('./m.mjs?a'), await import('./link.mjs')];
console.log(a === b, a === c, a.at);`,
  'project/same.mjs': `import * as fixed from './m.mjs?s'; import * as map from '#own/m.mjs?s';
console.log(fixed === (await import('./m.mjs?s')), fixed === map, fixed === (await import(new URL('./m.mjs?s', import.meta.url))));`,
  // Text and parse are read anew; an instance that is there stays.
  'project/edited.mjs': `import { writeFileSync } from 'node:fs';
const file = new URL('./config.mjs', import.meta.url);
const write = (v) => writeFileSync(file, 'import "./m.mjs"; export default ' + JSON.stringify(v) + '; export const only' + v + ' = 1;');
const read = async (q) => { const m = await import('./config.mjs' + q); return Object.keys(m).join() + ' ' + m.default; };
write('A'); console.log(await read('?t=1'));
write('B'); console.log(await read('?t=2'), await read('?t=1'), await read(''));
write('C'); console.log(await read(''), await read('?t=3'));
writeFileSync(file, 'broken('); console.log(await read('?t=4').catch(() => 'refused'), await read('?t=3'));
write('D'); console.log(await read('?t=4').catch(() => 'refused'), await read('?t=5'));`,
  'project/edited-ts.mjs': `import { writeFileSync } from 'node:fs';
for (const v of [1, 2]) {
  writeFileSync(new URL('./config.ts', import.meta.url), 'export const v: number = ' + v + ';');
  console.log((await import('./config.ts?t=' + v)).v);
}`,
  'project/edited-cjs.mjs': `import { writeFileSync } from 'node:fs';
for (const v of [1, 2]) {
  writeFileSync(new URL('./config.cjs', import.meta.url), 'module.exports = ' + v + ';');
  console.log((await import('./config.cjs?t=' + v)).default);
}`,
  'project/schemes.mjs': `for (const s of ['fs?x', 'http://localhost/x.mjs', 'https://localhost/x.mjs?a', 'blob:x', 'file://host/x.mjs?a', 'file:?a'])
  await import(s).then(() => console.log(s, 'loaded'), (e) => console.log(s, e.code, e.name));`,
  'project/names.mjs': `import { writeFileSync } from 'node:fs';
for (const name of ['q?x.mjs', 'a#b.mjs', '50%.mjs', 'sp ace.mjs']) writeFileSync(new URL(encodeURIComponent(name), import.meta.url), 'export default 1');
for (const s of ['./q?x.mjs', './q%3Fx.mjs', './a#b.mjs', './a%23b.mjs', './50%.mjs', './50%25.mjs', './sp ace.mjs', './sp%20ace.mjs', './sub/..\\\\m.mjs'])
  await import(s).then(() => console.log(s, 'loaded'), (e) => console.log(s, e.code, e.name));`,
};
const runs = [
  ...[
    'dependency',
    'meta',
    'stack',
    'columns',
    'cycle',
    'links',
    'same',
    'edited',
    'edited-ts',
    'edited-cjs',
    'schemes',
    'names',
  ].map((n) => [`${n}.mjs`]),
  ['required.cjs'],
  ['imported-first.cjs'],
  ['--enable-source-maps', 'mapped.mjs'],
  ['mapped.mjs'],
];

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `${RUN_NODE}
const kind = (text) => /[A-Za-z]*Error|$/.exec(text)[0];
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show: kind }); })();`,
} satisfies ParityCase;
