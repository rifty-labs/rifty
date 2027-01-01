import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { ParityCase } from '../../src/types.ts';

/**
 * `import()` in text a direct `eval` compiles, the text built at run time: Node resolves it from the
 * module holding the `eval`. make-synchronous 3 (README: load dependencies with `await import(…)`
 * inside the wrapped function) compiles the function's text with its own `compileFunction`
 * (original 3.0.0, `fixtures/npm/make-synchronous`) and the evaluator `code => eval(code)` its
 * Worker module is written with. Its Worker itself is out of this runner's reach (the caller blocks
 * in `Atomics.wait`): browser spec `make-synchronous`.
 */
const ROWS = (exported: string) => `
const evaluate = (code) => eval(code);
const replaced = (by, run) => {
  const real = globalThis.eval;
  globalThis.eval = by;
  try { return run(); } finally { globalThis.eval = real; }
};
${exported} [
  ['relative', () => evaluate("import('./dep.mjs')").then((m) => m.default)],
  ['package', () => evaluate("import('twice')").then((m) => m.default(21))],
  ['composed', () => ((token) => eval('im' + token + "('./dep.mjs')"))('port').then((m) => m.default)],
  ['nested value', () => ((x) => eval("var n = 1; eval('x + n')"))(4)],
  ['a replaced eval', () => replaced((text) => 'given ' + text, () => evaluate("import('./dep.mjs')"))],
  ['a replaced eval, nested', () => { const run = evaluate('(s) => eval(s)'); return replaced((text) => 'given ' + text, () => run("import('./dep.mjs')")); }],
  ['a replaced eval that runs the real one', () => { const real = eval; return replaced((text) => real(text), () => evaluate("import('node:path')")).then((m) => typeof m.join); }],
  // The engine's own \`import()\`, in a browser too: \`backlog/runtime-js/eval-text-import\`.
  ['an indirect eval', async () => { const text = "import('node:path')"; return [await (0, eval)(text), await eval?.(text)].map((m) => typeof m.join); }],
  ['eval in a function a passed Function builds', () => { const F = Function; return new F('t', 'return eval(t)')("import('node:path')").then((m) => typeof m.join); }],
  ['eval in a function built in place', () => new Function('t', 'return eval(t)')("import('./dep.mjs')").then((m) => m.default)],
  ['a replaced eval, nested literal', () => { const run = evaluate("() => eval(\\"import('./dep.mjs')\\")"); return replaced((text) => 'given ' + text, run); }],
  ['the argument deletes eval', () => replaced(eval, () => eval((delete globalThis.eval, '1 + 1')))],
  // No \`import(\`: nothing of rifty's in the text, and \`eval\` read once.
  ['own names beside a nested eval', () => { const ª = 7; const text = "eval('1 + 1')"; return eval(text) + ª; }],
  ['a getter named eval', () => { const real = eval; let reads = 0; Object.defineProperty(globalThis, 'eval', { get: () => (reads++, real), configurable: true }); try { eval('1'); return reads; } finally { Object.defineProperty(globalThis, 'eval', { value: real, writable: true, configurable: true }); } }],
  ['own names beside import() and a nested eval', () => { const ª = 7; const text = "import('node:path'); eval('1 + 1')"; return eval(text) + ª; }],
  ['a text acorn does not read', () => evaluate("if (0) f()++; import('node:path')").then((m) => typeof m.join)],
  ['a frame keeps its name', () => { const run = (f) => { try { return f(); } catch (e) { return e.stack.split('\\n')[2].trim().split(' (')[0].replace(/:\\d.*/, '').split('/').pop(); } }; return [() => run(() => eval('null.x'))][0](); }],
  ['the last match', () => { /(z)/.exec('z'); evaluate("eval('1'); 'import'"); return RegExp.$1; }],
  ['the last match, no call', () => { const seen = []; for (const text of ["({ import: 4 }).import / 2", '1 // import /', '1 /* import /* x */', "'import // x'", '/* harmony import */ 1', 'var $import = (x) => x; $import (1)']) { /(z)/.exec('z'); evaluate(text); seen.push(RegExp.$1); } return seen; }],
  ['a long gap after the word', () => [evaluate('// import' + ' '.repeat(9e6) + '\\n2'), evaluate('// import/*' + 'x'.repeat(9e6) + '*/\\n3')]],
  ['a call spelled otherwise', () => ["import\\\\u0028'./dep.mjs')", "imp\\\\u006frt('./dep.mjs')"].map((text) => { try { return evaluate(text); } catch (e) { return e.name + ': ' + e.message; } })],
  ['the last match, literal text', () => { /(z)/.exec('z'); eval("import('node:path') // import()"); return RegExp.$1; }],
  ['comments before the parenthesis', async () => [await evaluate("import /* a * b **/ /* c */ ('./dep.mjs')"), await evaluate("import/**/('./dep.mjs')"), await evaluate("import\\n('./dep.mjs')"), await evaluate("import\\u00a0\\u2028\\ufeff('./dep.mjs')"), await evaluate("import // a\\n // b\\n ('./dep.mjs')")].map((m) => m.default)],
  ['a column after a nested eval', () => { try { evaluate("eval('1'); null.x"); } catch (e) { return /<anonymous>:\\d+:\\d+/.exec(e.stack)[0]; } }],
  ['text of a function made by a text', () => String(evaluate('(x) => eval(x)'))],
  ['a class over a function made by a text', () => { try { return class extends evaluate('(x) => eval(x)') {}; } catch (e) { return e.message; } }],
  ['text of a function that calls eval', () => String(function (t, a) { return [eval(t), eval(t, "a").b, eval((a, t)), eval('1')]; })],
  ['in a function', () => evaluate("(async () => (await import('./dep.mjs')).default)")()],
  ['missing', () => evaluate("import('./nope.mjs')").catch((e) => e.code)],
  ['syntax', () => { try { evaluate("import x from './dep.mjs'"); } catch (e) { return e.name + ': ' + e.message; } }],
  ['not text', () => { const o = {}; return evaluate(o) === o; }],
  ['the word in a string', () => evaluate('"import(" + 1')],
  ['the word in a comment', () => ((x) => eval('x * 2 // import()'))(5)],
  ['sourceURL', () => { try { evaluate("throw new Error('s') // import()\\n//# sourceURL=named.js"); } catch (e) { return e.stack.split('\\n')[1].trim(); } }],
];
`;

/** An `eval` only a CommonJS module can bind where the rewrite does not see it. */
const SLOPPY = `
const everything = (own) => new Proxy(own, { has: () => true, get: (o, k) => (k === Symbol.unscopables ? undefined : o[k]) });
module.exports.push(
  ['a nested eval in a with', () => { const box = everything({ eval, a: 5 }); return eval("with (box) { eval('a + 1') }"); }],
  ['import() in a with', () => { const box = everything({}); const text = "with (box) { import('node:path') }"; return eval(text).then((m) => typeof m.join); }],
  ['a getter eval of a with object, import()', () => { let reads = 0; const real = eval; const text = "import('node:path')"; with ({ get eval() { reads++; return real; } }) { eval(text); } return reads; }],
  ['a getter eval of a with object', () => { let reads = 0; const real = eval; with ({ get eval() { reads++; return real; } }) { eval('1'); } return reads; }],
  ['eval of a with object', () => { const text = "import('./dep.mjs')"; with ({ eval: (t) => 'given ' + t }) return eval(text); }],
);
`;

const c: ParityCase = {
  setup: {
    files: {
      ...npmTreeFiles(new URL('../../fixtures/npm/make-synchronous/', import.meta.url), 'v3'),
      'dep.mjs': "export default 'root';\n",
      'lib/dep.mjs': "export default 'lib';\n",
      'node_modules/twice/package.json':
        '{ "name": "twice", "type": "module", "exports": "./index.js" }\n',
      'node_modules/twice/index.js': 'export default (x) => x * 2;\n',
      'lib/rows.mjs': ROWS('export const rows ='),
      'lib/rows-cjs.cjs': ROWS('module.exports =') + SLOPPY,
      'lib/make-synchronous.mjs': `
import { compileFunction } from '../node_modules/make-synchronous/shared.js';
const evaluate = code => eval(code);
export const rows = [
  ['function', () => compileFunction(String(async () => (await import('./dep.mjs')).default), evaluate)()],
  ['text', () => compileFunction("async (x) => (await import('twice')).default(x)", evaluate)(21)],
  ['method', () => compileFunction("async load() { return (await import('./dep.mjs')).default; }", evaluate)()],
];
`,
    },
  },
  code: `
    (async () => {
      const groups = [
        ['make-synchronous', (await import('./lib/make-synchronous.mjs')).rows],
        ['esm', (await import('./lib/rows.mjs')).rows],
        ['cjs', require('./lib/rows-cjs.cjs')],
      ];
      for (const [group, rows] of groups)
        for (const [name, run] of rows) {
          try { console.log(group, name, JSON.stringify(await run())); }
          catch (e) { console.log(group, name, 'threw', e.name, e.code); }
        }
    })();
  `,
};

export default c;
