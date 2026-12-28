import type { ParityCase } from '../../src/types.ts';

const write = (files: Record<string, string>) =>
  `const { mkdirSync, writeFileSync } = require('node:fs'), { dirname, join } = require('node:path');
for (const [f, t] of Object.entries(${JSON.stringify(files)})) { mkdirSync(dirname(join(__dirname, f)), { recursive: true }); writeFileSync(join(__dirname, f), t); }`;
const esm = (text: string) =>
  `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), __dirname = import.meta.dirname;
${text}`;

/** Programs that write a package.json, or a package, and use it. */
const programs: Record<string, string> = {
  'own-imports/create.mjs': esm(`${write({
    'package.json': '{"type":"module","imports":{"#lib":"./lib.js"}}',
    'lib.js': 'export default "lib"',
    'app.js': 'import l from "#lib"; console.log(l);',
  })}
await import('./app.js');`),
  'own-type/run.mjs':
    esm(`${write({ 'package.json': '{"type":"module"}', 't.js': 'console.log(typeof module);' })}
await import('./t.js');`),
  'own-name/make.cjs': `${write({ 'package.json': '{"name":"me","exports":"./c.js"}', 'c.js': 'module.exports = "self"' })}
console.log(require('me'));`,
  'data-first/build.cjs': `${write({ 'out/meta.json': '{"a":1}', 'node_modules/foo/data.json': '{"b":2}' })}
console.log(require('./out/meta.json').a, require('foo/data.json').b);
(() => { ${write({ 'out/package.json': '{"main":"main.js"}', 'out/main.js': 'module.exports = "built"' })} })();
console.log(require('./out'));`,
  // Looked at by rifty alone before it is gone: Node has not asked for it.
  'removed/removed.cjs': `const { rmSync } = require('node:fs');
(() => { ${write({
    'dist/package.json': '{"type":"module","main":"x.js"}',
    'dist/meta.json': '{"a":1}',
    'dist/x.js': 'module.exports = "x"',
    'dist/lib.js': 'module.exports = "cjs"',
    'dist/index.js': 'module.exports = "index"',
  })} })();
console.log(require('./dist/meta.json').a, require.resolve('./dist/lib.js').length > 0);
rmSync(__dirname + '/dist/package.json');
console.log(require('./dist/lib.js'), require('./dist'));`,
  'removed-own/package.json': '{"type":"module"}',
  'removed-own/lib.js': 'module.exports = "cjs"',
  'removed-own/run.mjs': esm(`(await import('node:fs')).rmSync(__dirname + '/package.json');
console.log(require('./lib.js'));`),
  // Node has not asked for `s/package.json` yet.
  ...Object.fromEntries(
    Object.entries({
      directory: 'createRequire(s).resolve(s + "/a.cjs");',
      'no-parent':
        'process.chdir(s); require("node:module")._resolveFilename("./a.cjs", null); process.chdir("..");',
      'no-name': `${write({ 's/try.mjs': 'try { import.meta.resolve("@scope"); } catch {}' })} require("./s/try.mjs");`,
      'other-filename': `${write({ 's/run.cjs': 'module.filename = require("node:path").resolve("other.cjs"); require(__dirname + "/a.cjs");' })} require("./s/run.cjs");`,
      empty: 'try { createRequire(s + "/x.js")(""); } catch {}',
    }).map(([name, ask]) => [
      `${name}/${name}.cjs`,
      `const { createRequire } = require('node:module'), s = __dirname + '/s';
(() => { ${write({ 's/a.cjs': 'module.exports = "own"' })} })();
(() => { ${ask} })();
(() => { ${write({ 's/package.json': '{"name":"me","exports":"./a.cjs"}' })} })();
console.log(createRequire(s + '/in/x.js')('me'));`,
    ]),
  ),
  'file-to-directory/run.cjs': `const fs = require('node:fs'), t = __dirname + '/t';
fs.writeFileSync(t, 'module.exports = 1');
require('./t');
fs.rmSync(t);
(() => { ${write({ 't/x.mjs': 'export default "inner"', 'x.mjs': 'export default "outer"' })} })();
const parentURL = require('node:url').pathToFileURL(t + '/').href;
require('node:module').registerHooks({ resolve: (s, c, next) => next(s, { ...c, parentURL }) });
import('./x.mjs').then((m) => console.log(m.default));`,
  // The entry's own reading came first: Node keeps that there was none.
  'for-a-while/run.js': `const { unlinkSync } = require('node:fs');
(() => { ${write({ 'package.json': '{"type":"module"}', 'a.cjs': '', 'b.js': 'console.log(typeof module)' })} })();
require('./a.cjs');
unlinkSync(__dirname + '/package.json');
require('./b.js');`,
  'no-more-modules/run.cjs': `const fs = require('node:fs');
(() => { ${write({ 'node_modules/a.js': '', 'x.js': 'module.exports = "beside"' })} })();
require('a');
fs.rmSync(__dirname + '/node_modules', { recursive: true });
console.log(require('foo/../../x'));`,
  'nearer/nearer.mjs': esm(`(() => { ${write({
    'node_modules/foo/index.js': 'module.exports = "hoisted"',
    'in/node_modules/other/index.js': '',
    'in/i.mjs': 'export const i = (s) => import(s);',
  })} })();
const { i } = await import('./in/i.mjs');
console.log((await i('foo')).default);
(() => { ${write({
    'in/node_modules/foo/package.json': '{"main":"lib.js"}',
    'in/node_modules/foo/lib.js': 'module.exports = "own"',
  })} })();
console.log(createRequire(import.meta.dirname + '/in/k.cjs')('foo'));`),
  'hook/hook.mjs': esm(`(() => { ${write({
    'x.mjs': 'export default "outer"',
    'sub/x.mjs': 'export default "inner"',
    'sub/node_modules/foo/index.js': 'module.exports = "inner foo"',
    'node_modules/foo/index.js': 'module.exports = "outer foo"',
  })} })();
const { registerHooks } = await import('node:module');
const parentURL = new URL('./sub/', import.meta.url).href;
registerHooks({ resolve: (s, c, next) => next(s, { ...c, parentURL }) });
console.log((await import('./x.mjs')).default, (await import('foo')).default);`),
};

const runs = Object.keys(programs).filter((f) => /\.[cm]js$/.test(f));

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: {
    files: Object.fromEntries(Object.entries(programs).map(([f, text]) => [`project/${f}`, text])),
  },
  code: `const { execFile } = require('node:child_process');
(async () => { for (const f of ${JSON.stringify(runs)}) await new Promise((done) => execFile('node', [f], (error, out, err) => { console.log(f, out, err.split('\\n').filter((l) => /Error/.test(l)).join(), error?.code ?? 0); done(); })); })();`,
} satisfies ParityCase;
