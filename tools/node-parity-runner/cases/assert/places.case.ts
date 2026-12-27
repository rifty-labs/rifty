import type { ParityCase } from '../../src/types.ts';

/**
 * `assert(x)` quotes the call from the text V8 ran: a file of either module kind, types stripped, what
 * a hook made of it (`require.extensions`, `_compile`, `registerHooks`), `node:vm`'s, `-e`'s; under
 * `--enable-source-maps` the source the map names.
 */
const say =
  'const say = (fn) => { try { fn(); } catch (e) { console.log(JSON.stringify(e.message)); } };\n';
const map = (source: string, text: string) =>
  `\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(
    JSON.stringify({
      version: 3,
      sources: [source],
      sourcesContent: [text],
      names: [],
      // Line 1 column 0 of the built file is line 3 column 2 of the source; its `assert` column 11.
      mappings: 'AAEE,WAAS',
    }),
  ).toString('base64')}`;

const files: Readonly<Record<string, string>> = {
  'main.cjs': `const assert = require('assert');
${say}(async () => { await 1; assert(await 0); })().catch((e) => console.log(e.message));
(async () => { await 1; assert(false); })().catch((e) => console.log(e.message));
say(() => { const t = "кириллица"; assert(t === "x"); });
say(() => [1].forEach((v) => assert(v > 1)));
say(() => assert.ok(
  [1, 2].includes(3),
));
say(() => { assert(1); assert.equal(1, 1); assert . ok(typeof 5 === 'string'); });
say(() => [0].forEach(assert));
say(() => Reflect.apply(assert, null, [0]));
say(() => new assert.Assert().ok(0));
say(() => { Error.stackTraceLimit = 0; assert(0); });
say(() => { Error.prepareStackTrace = () => 'mine'; assert(0); });
say(() => assert(Error.prepareStackTrace() !== 'mine'));
`,
  'crlf.cjs':
    "const assert = require('assert');\r\ntry { assert(0 && 1); } catch (e) { console.log(JSON.stringify(e.message)); }\r\n",
  'hashbang.cjs':
    "#!/usr/bin/env node\ntry { require('assert')(0 && 2); } catch (e) { console.log(JSON.stringify(e.message)); }\n",
  'bom.cjs':
    "\uFEFFconst assert = require('assert');\ntry { assert(0 && 3); } catch (e) { console.log(JSON.stringify(e.message)); }\n",
  // Two texts under one name: each function's own text and columns.
  'again.cjs': `const fs = require('node:fs');
const vm = require('node:vm');
const Module = require('node:module');
const assert = require('assert');
const say = (label, fn) => {
  try { fn(assert); } catch (e) { console.log(label, JSON.stringify(e.message), JSON.stringify(/(?:twice|b)\\.[cm]?js\\s?(?:\\?\\d)?:\\d+:\\d+/.exec(e.stack)?.[0])); }
};
const call = (n) => '(assert) => assert(' + n + ' > 99)';
const moved = (n) => "const late = () => import('node:fs'); module.exports = " + call(n);
const file = __dirname + '/twice.cjs';
const load = (text) => { fs.writeFileSync(file, text); delete require.cache[file]; return require(file); };
const loaded = [load(moved(1)), load('module.exports = ' + call(2)), load(moved(3))];
fs.unlinkSync(file);
const compile = (text) => { const made = new Module('/x/twice.js'); made.paths = []; made._compile(text, '/x/twice.js'); return made.exports; };
const compiled = [compile(moved(4)), compile('module.exports = ' + call(5))];
const run = (n, options) => vm.runInThisContext(call(n), { filename: 'twice.js', ...options });
const ran = [run(6), run(7), run(6), run(8, { lineOffset: 3, columnOffset: 5 }), run(9, { lineOffset: 3, columnOffset: 5 }),
  vm.runInThisContext(call(10) + '\\n//# sourceURL=twice.js', { filename: 'other.js' })];
// Names V8 trims or ends at whitespace: each is its own, not \`twice.js\`'s.
const spaced = [' twice.js', 'twice.js\\t', 'twice.js\\n', 'a b.js', 'a\\nb.js'].flatMap((filename, i) => [
  vm.runInThisContext(call(20 + i), { filename }), new vm.Script(call(30 + i), { filename }).runInThisContext()]);
for (const [name, list] of Object.entries({ loaded, compiled, ran, spaced })) list.forEach((fn, i) => say(name + i, fn));
(async () => {
  const imported = [];
  for (const n of [1, 2]) {
    fs.writeFileSync(__dirname + '/twice.mjs', 'export default ' + call(n));
    imported.push((await import('./twice.mjs?' + n)).default);
  }
  imported.forEach((fn, i) => say('imported' + i, fn));
})();
`,
  'main.mjs': `import assert, { ok as check, strict } from 'node:assert'; import other from './other.mjs';
${say}say(() => assert(check === null));
say(() => check(import.meta.url === ''));  say(() => { strict(1); strict.ok(/* a */ [].length); });
other(say);
export const late = await Promise.resolve(3);
say(() => { const list = [late].map((x) => x * 2); assert(list.at(0) === late, undefined); });
`,
  'other.mjs': `export default function other(say) { say(() => assert(other.name === 'x')); }
import assert from 'assert/strict';
`,
  'types.ts': `import assert from 'node:assert';
interface P { a: number }
const p: P = { a: 1 };
${say.replace('(fn)', '(fn: () => void)').replace('e.message', '(e as Error).message')}say(() => assert(p.a as number > 2));
say(() => { const q: number = 0; assert.ok(q satisfies number, undefined); });
`,
  'types.mts': `import assert from 'node:assert';
const n: number = 1;
try { assert((n as number) > 2); } catch (e) { console.log(JSON.stringify((e as Error).message)); }
`,
  'types.cts': `const assert: typeof import('node:assert') = require('node:assert');
try { assert((1 as number) > 2); } catch (e) { console.log(JSON.stringify((e as Error).message)); }
`,
  'hooks.cjs': `${say}const Module = require('node:module');
const fs = require('node:fs');
globalThis.say = say;
require.extensions['.up'] = (module, file) =>
  module._compile(fs.readFileSync(file, 'utf8').replace('ZERO', '(  0  )'), file);
require('./a.up');
const { _compile } = Module.prototype;
Module.prototype._compile = function (text, file) {
  return _compile.call(this, text.replace('ZERO', '[].length'), file);
};
require('./b.cjs');
Module.prototype._compile = _compile;
Module.registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.includes('/given')) return loaded;
    return { ...loaded, source: String(loaded.source).replace('ZERO', 'null /* given */') };
  },
});
require('./given.cjs');
import('./given.mjs');
`,
  'a.up': "const assert = require('assert');\nsay(() => assert(ZERO));\n",
  'b.cjs': "const assert = require('assert');\nsay(() => assert(ZERO));\n",
  'given.cjs': "const assert = require('assert');\nsay(() => assert(ZERO));\n",
  'given.mjs': "import assert from 'assert';\nsay(() => assert(ZERO));\n",
  'vm.cjs': `const vm = require('node:vm');
${say}const assert = require('assert');
globalThis.assert = assert;
say(() => vm.runInThisContext('\\n  assert(1 > 2)', { filename: 'this.js' }));
say(() => vm.runInThisContext('(async () => assert(0, undefined))', { filename: 'line.js', lineOffset: 4, columnOffset: 9 })().catch((e) => say(() => { throw e; })));
say(() => new vm.Script('assert(3 > 4)', { filename: 'script.js' }).runInThisContext());
const context = vm.createContext({ assert });
say(() => vm.runInContext('var list = [];\\nassert(list.length, undefined)', context, { filename: 'context.js' }));
say(() => new vm.Script('const own = 0; assert(own)', { filename: 'own.js', lineOffset: 7 }).runInContext(context));
say(() => vm.compileFunction('assert(n > 1); return n', ['n'], { filename: 'fn.js' })(0));
say(() => vm.compileFunction('return () => {\\n  assert(n > 2, undefined);\\n}', ['n'], { filename: 'fn.js', columnOffset: 5 })(0)());
say(() => vm.compileFunction('assert(n > 3)', ['n'])(0));
say(() => vm.compileFunction('var own = n; assert(own > 4)', ['n'], { filename: 'fn.js', parsingContext: context })(0));
`,
  'built.cjs': `const a = 1; require('assert')(a > 2);${map('source.ts', '\n\n  let a;   assert(a as number > 2);\n')}`,
  'unmapped.cjs': `require('assert')(1 > 2);\n`,
};

export default {
  kind: 'child-worker',
  cwd: '/project',
  expectedPhysicalWorkers: 15,
  setup: {
    files: Object.fromEntries(
      Object.entries(files).map(([name, text]) => [`project/${name}`, text]),
    ),
  },
  code: `const { execFile } = require('node:child_process');
const run = (...argv) => new Promise((done) => execFile('node', argv, (e, out, err) =>
  done([argv[0], out + (/AssertionError.*?:([^]*?)\\n +at /.exec(err)?.[1] ?? err), e?.code ?? 0].join('\\n'))));
Promise.all([
  ...['main.cjs', 'crlf.cjs', 'hashbang.cjs', 'bom.cjs', 'again.cjs', 'main.mjs', 'types.ts', 'types.mts', 'types.cts', 'hooks.cjs', 'vm.cjs'].map((name) => run(name)),
  run('--enable-source-maps', 'built.cjs'), run('built.cjs'), run('--enable-source-maps', 'unmapped.cjs'),
  run('-e', 'try { require("assert")(1 === 2) } catch (e) { console.log(e.message) }'),
]).then((all) => console.log(all.join('\\n')));
`,
} satisfies ParityCase;
