import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** An ES module `require` loads has a CommonJS record in `require.cache`, made by its extension's handler. */
const names = `const path = require('node:path'), Module = require('node:module');
const name = (f) => path.basename(f);
const cached = () => Object.keys(require.cache).map(name).filter((n) => n !== name(__filename)).join();
`;
const files: Record<string, string> = {
  'project/package.json': '{}',
  'project/hooks.cjs':
    "require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c), load: (u, c, next) => next(u, c) });",
  'project/m.mjs': `import './dep.mjs'; globalThis.runs = (globalThis.runs ?? 0) + 1; export const runs = globalThis.runs;`,
  'project/dep.mjs': 'export {};',
  'project/typeless.js': 'export default 1; export const named = 2;',
  'project/typed.ts': 'export const typed: number = 3;',
  'project/throws.mjs': `globalThis.tries = (globalThis.tries ?? 0) + 1; throw new Error('try ' + globalThis.tries);`,
  'project/waits.mjs': 'await 0; export const late = 1;',
  'project/ring.mjs': `import { createRequire } from 'node:module';
export const name = 'ring';
try { createRequire(import.meta.url)('./ring.mjs'); } catch (e) { console.log(e.code); }`,
  'project/records.cjs': `${names}for (const file of ['./m.mjs', './typeless.js', './typed.ts']) {
  const value = require(file), record = require.cache[require.resolve(file)];
  console.log(name(record.filename), record.loaded, record.exports === value, record.parent === module, record.children.length, require(file) === value);
}
console.log(cached(), module.children.map((m) => name(m.id)).join());`,
  'project/deleted.cjs': `${names}const file = require.resolve('./m.mjs'), first = require(file);
delete require.cache[file];
console.log(require(file) === first, first.runs, cached());
require.cache[file] = { exports: 'assigned', loaded: true, children: [] };
console.log(require(file));
import(file).then((m) => console.log(m.runs));`,
  'project/compile.cjs': `${names}const { _compile } = Module.prototype;
Module.prototype._compile = function (text, file, format) { console.log(name(file), format, typeof text); return _compile.call(this, text, file, format); };
require('./m.mjs'); require('./typeless.js'); require('./typed.ts');`,
  'project/failures.cjs': `${names}for (const file of ['./throws.mjs', './throws.mjs', './waits.mjs', './waits.mjs', './ring.mjs', './nope.mjs'])
  try { console.log(Object.keys(require(file)).join()); } catch (e) { console.log(e.code ?? e.message); }
console.log(cached());`,
  // A handler registered after the module is loaded has no part in it, one before it has.
  'project/handler.cjs': `${names}const first = require('./m.mjs');
Module._extensions['.mjs'] = (module) => { module.exports = 'handled'; };
console.log(require('./m.mjs') === first);
delete require.cache[require.resolve('./m.mjs')];
console.log(require('./m.mjs'), require('./dep.mjs'));
import('./m.mjs').then((m) => console.log(m.runs));`,
  // What `require` gave is the entry's: a new one is made of the module as it is now.
  'project/live.mjs':
    'let x = 1; export { x as "module.exports" }; export const set = () => { x = 2; };',
  'project/projected.cjs': `const live = require('./live.mjs'), first = require('./typeless.js');
import('./live.mjs').then((m) => {
  m.set();
  for (const file of ['./live.mjs', './typeless.js']) delete require.cache[require.resolve(file)];
  const second = require('./typeless.js');
  console.log(live, require('./live.mjs'), first === second, first.default === second.default);
});`,
  // Refused, its text was loaded once.
  'project/refused.cjs': `require('node:module').registerHooks({ load: (u, c, next) => { if (u.endsWith('waits.mjs')) console.log('load'); return next(u, c); } });
try { require('./waits.mjs'); } catch (e) { console.log(e.code); }
import('./waits.mjs').then((m) => console.log(m.late));`,
  // The entry's getter is asked by the load alone.
  'project/getter.cjs': `const key = require.resolve('./plain.cjs'), value = (require(key), require.cache[key]);
let asked = 0;
Object.defineProperty(require.cache, key, { get() { asked++; return value; } });
import('./plain.cjs').then((m) => console.log(m.x, asked));`,
  'project/getter-rewritten.cjs': `const fs = require('node:fs');
fs.writeFileSync('changed.js', 'export const x = 1');
const key = require.resolve('./changed.js'), first = require(key), value = require.cache[key];
let asked = 0;
Object.defineProperty(require.cache, key, { get() { asked++; return value; } });
fs.writeFileSync('changed.js', 'exports.y = 2');
import('./changed.js?1').then((m) => console.log(asked, m.default === first));`,
  'project/descriptor.cjs': `const key = require.resolve('./plain.cjs'), own = Object.getOwnPropertyDescriptor;
Object.getOwnPropertyDescriptor = (o, k) => { if (o === require.cache && k === key) throw new Error('asked'); return own(o, k); };
import('./plain.cjs').then((m) => console.log(m.x), (e) => console.log(e.message)).finally(() => { Object.getOwnPropertyDescriptor = own; });`,
  'project/plain.cjs': 'exports.x = 42;',
  // An entry the program put there first answers for the file.
  'project/typed-package/package.json': '{"type":"module"}',
  'project/typed-package/x.js': 'export {};',
  'project/bare': 'export {};',
  'project/assigned.cjs': `for (const file of ['/dep.mjs', '/typed-package/x.js', '/bare', '/typeless.js']) {
  require.cache[__dirname + file] = { exports: 'assigned', loaded: true };
  console.log(require('.' + file));
}`,
  // The main is the record a preload's `require` made.
  'project/preload.cjs': `const { _extensions } = require('node:module');
require('./main.ts');
_extensions['.ts'] = (m, f) => { console.log('handler'); m._compile('module.exports = 1', f); };`,
  'project/main.ts': `console.log('runs'); export const a: number = 1;`,
  'project/run-main.cjs': `const first = require('./main.ts'), before = require.main;
process.argv[1] = require.resolve('./main.ts');
require('node:module').runMain();
setImmediate(() => console.log(require('./main.ts') === first, require.main === before, process.mainModule === before));`,
};
const programs = [
  'records',
  'deleted',
  'compile',
  'failures',
  'handler',
  'assigned',
  'projected',
  'getter',
  'getter-rewritten',
  'descriptor',
  'refused',
  'run-main',
];
const runs = [
  ...programs.flatMap((p) => [[`${p}.cjs`], ['-r', './hooks.cjs', `${p}.cjs`]]),
  ['-r', './preload.cjs', 'main.ts'],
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
