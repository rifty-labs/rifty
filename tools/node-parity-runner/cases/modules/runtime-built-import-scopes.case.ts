import type { ParityCase } from '../../src/types.ts';

// ADR-0630: a module and a runtime-built function load whatever scope tools they use beside
// `import()`: `with`, `eval`, a nested `Function`. The forms the retired guards refused, those
// whose `import()` runs through rifty (FORMS), and those whose text an indirect or composed
// `eval` compiles, built and not called (LOADS: that `import()` is the engine's, compat
// modules.md). Whose `import()` rejects by name: conformance function-identity-ceilings.

const FORMS: Readonly<Record<string, string>> = {
  'body: with': `new Function('s', 'with ({ s }) { return import(s); }')('./x.mjs')`,
  'body: eval beside import': `new Function('s', 'eval("1"); return import(s)')('./x.mjs')`,
  'body: eval of import in with': `new Function('s', 'with ({}) { return eval("import(s)"); }')('./x.mjs')`,
  'body: eval of import in a nested arrow': `new Function('s', 'return (() => eval("import(s)"))()')('./x.mjs')`,
  'body: nested Function beside import': `new Function('s', 'return import(s).then((m) => ({ default: m.default + Function("return 1")() }))')('./x.mjs')`,
  'body: derived constructor beside import': `new Function('s', 'const F = (() => {}).constructor; return import(s).then((m) => ({ default: m.default + F("return 1")() }))')('./x.mjs')`,
  'body: a parameter named eval': `new Function('eval', 'return eval("import(1)")')((text) => ({ default: text }))`,
  'body: import in a comment': `new Function('// import()\\nreturn { default: "comment" }')()`,
  'body: eval of import after an escape': String.raw`new Function('return eval("\\nimport(\'./x.mjs\')")')()`,
  'body: eval of an escaped import': String.raw`new Function('return eval("\\x69mport(\'./x.mjs\')")')()`,
  'module: Function in a default beside a body Function': `((p = new Function("return import('./x.mjs')")()) => { const Function = null; return p; })()`,
  'module: Function in a switch head beside a case Function': `(() => { let v; switch (v = new Function("return import('./x.mjs')")()) { case 1: let Function = 0; } return v; })()`,
  'module: eval of unread text beside Function': `((text) => { eval(text); return new Function("return import('./x.mjs')")(); })('1')`,
  'module: eval text with a hashbang': String.raw`eval("#!x\nimport('./x.mjs')")`,
  'module: eval text naming Function': `eval("Function; import('./x.mjs')")`,
  'module: eval text with nested eval': `eval("eval('1'); import('./x.mjs')")`,
  'module: shadowed Function': `((Function) => Function('import(1)'))((text) => ({ default: text }))`,
  'module: block-scoped Function': `(() => { { let Function = 1; } return new Function("return import('./x.mjs')")(); })()`,
  'module: hoisted Function': `(() => { try { return new Function('import(1)'); } catch (e) { return { default: e.name }; } var Function; })()`,
};
const CJS_ONLY: Readonly<Record<string, string>> = {
  'module: eval in a default beside a body eval': `((p = eval("import('./x.mjs')")) => { const eval = null; return p; })()`,
  'module: with binding Function': `(() => { with ({ Function: (text) => ({ default: text }) }) return Function('import(1)'); })()`,
  'module: eval of with around import': `eval("with ({}) { import('./x.mjs') }")`,
  'module: with beside Function': `(() => { with ({}) { var made = new Function('return 1')(); } return { default: made }; })()`,
};

// Files of their own: no `import` token stands in the source, only in the text `eval` gets.
const ESCAPED = String.raw`[() => eval("\nimport('./x.mjs')"), () => eval("\x69mport('./x.mjs')")]`;

const TEXT = `"(s) => import(s)"`;
const EVALS: readonly string[] = [
  `(0, eval)(${TEXT})`,
  `eval?.(${TEXT})`,
  `globalThis.eval(${TEXT})`,
  `globalThis['ev'.concat('al')](${TEXT})`,
  `Reflect.get(globalThis, 'eval')(${TEXT})`,
  `(() => { const get = Reflect.get; const run = get(globalThis, 'eval'); return run(${TEXT}); })()`,
  `(() => { const evaluate = eval; return evaluate(${TEXT}); })()`,
  `(() => { const evaluate = (0, eval); return evaluate(${TEXT}); })()`,
  `(() => { const { eval: e } = globalThis; return e(${TEXT}); })()`,
  `(() => { const { ['ev' + 'al']: e } = globalThis; return e(${TEXT}); })()`,
  `(() => { const [e] = [eval]; return e('(s) => im' + 'port(s)'); })()`,
  `(() => { const { x: e } = { x: eval }; return e('(s) => im' + 'port(s)'); })()`,
  `((token) => eval('(s) => ' + token + '(s)'))('import')`,
  `eval('eval(' + JSON.stringify(${TEXT}) + ')')`,
  `eval("eval('(s) => import(s)')")`,
];
const LOADS: Readonly<Record<string, string>> = Object.fromEntries(
  EVALS.flatMap((form) => [
    [`module: ${form}`, `({ default: typeof ${form} })`],
    [`body: ${form}`, `({ default: typeof new Function(${JSON.stringify(`return ${form}`)})() })`],
  ]),
);

const table = (forms: Readonly<Record<string, string>>): string =>
  Object.entries(forms)
    .map(([name, form]) => `  ${JSON.stringify(name)}: () => ${form},`)
    .join('\n');

const c: ParityCase = {
  setup: {
    files: {
      'x.mjs': "export default 'x';\n",
      // Valid only as a function's body; no word here asks for a rewrite.
      'target.cjs': "module.exports = typeof new.target + ':_import';\n",
      'escaped.cjs': `module.exports = ${ESCAPED};\n`,
      'escaped.mjs': `export default ${ESCAPED};\n`,
      'forms.cjs': `module.exports = {\n${table({ ...FORMS, ...LOADS, ...CJS_ONLY })}\n};\n`,
      'forms.mjs': `export default {\n${table({ ...FORMS, ...LOADS })}\n};\n`,
    },
  },
  code: `
    (async () => {
      for (const run of [...require('./escaped.cjs'), ...(await import('./escaped.mjs')).default])
        try { console.log((await run()).default); } catch (e) { console.log(e.name); }
      console.log(require('./target.cjs'));
      const esm = (await import('./forms.mjs')).default;
      for (const [kind, forms] of [['cjs', require('./forms.cjs')], ['esm', esm]])
        for (const [name, run] of Object.entries(forms)) {
          try { console.log(kind, name, (await run()).default); }
          catch (e) { console.log(kind, name, 'ERR', e.name, e.message); }
        }
    })();
  `,
};

export default c;
