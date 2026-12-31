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
${exported} [
  ['relative', () => evaluate("import('./dep.mjs')").then((m) => m.default)],
  ['package', () => evaluate("import('twice')").then((m) => m.default(21))],
  ['composed', () => ((token) => eval('im' + token + "('./dep.mjs')"))('port').then((m) => m.default)],
  ['nested', () => evaluate("const t = \\"import('./dep.mjs')\\"; eval(t)").then((m) => m.default)],
  ['in a function', () => evaluate("(async () => (await import('./dep.mjs')).default)")()],
  ['missing', () => evaluate("import('./nope.mjs')").catch((e) => e.code)],
  ['syntax', () => { try { evaluate("import x from './dep.mjs'"); } catch (e) { return e.name + ': ' + e.message; } }],
  ['not text', () => { const o = {}; return evaluate(o) === o; }],
  ['the word in a string', () => evaluate('"import(" + 1')],
  ['the word in a comment', () => ((x) => eval('x * 2 // import()'))(5)],
  ['sourceURL', () => { try { evaluate("throw new Error('s') // import()\\n//# sourceURL=named.js"); } catch (e) { return e.stack.split('\\n')[1].trim(); } }],
];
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
      'lib/rows-cjs.cjs': ROWS('module.exports ='),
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
