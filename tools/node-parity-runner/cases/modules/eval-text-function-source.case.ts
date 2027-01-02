import type { ParityCase } from '../../src/types.ts';

/**
 * A function a direct `eval`'s text makes, with `import()` in it: its text is the text's, and code built
 * from that text runs (make-synchronous 3 compiles a function's text in its Worker). Declared: an `eval`
 * a text declares gets the text with the loader's name for `import()`
 * (`docs/backlog/runtime-js/eval-text-import.md`).
 */
const ROWS = `{
  call: () => eval(text)(),
  text: () => eval(text).toString(),
  'built from its text': () => new Function('return ' + eval(text))()(),
  // Nested: the inner text stays the engine's, as an indirect eval's. Declared.
  nested: () => eval("const inner = \\"import('./dep.mjs')\\"; eval(inner)"),
  'data: call': () => eval(dataText)(),
  'data: built from its text': () => new Function('return ' + eval(dataText))()(),
  'data: an indirect eval of its text': () => (0, eval)('(' + eval(dataText) + ')')(),
  // The loader's name is as long as the word: a column after it is the text's.
  'column after import()': () => { try { eval("import('./dep.mjs'); null.x"); } catch (e) { return /<anonymous>:\\d+:\\d+/.exec(e.stack)[0]; } },
  'column after import(), built text': () => { const t = "import('./dep.mjs'); " + 'null.x'; try { eval(t); } catch (e) { return /<anonymous>:\\d+:\\d+/.exec(e.stack)[0]; } },
}`;
const RUN = `async () => {
  const rows = ${ROWS};
  const out = {};
  for (const name in rows) {
    try { const value = await rows[name](); out[name] = value.default ?? value; }
    catch (error) { out[name] = error.code ?? String(error); }
  }
  return out;
}`;
const TEXT = "(function f() { return import('./dep.mjs') })";
const DATA_TEXT = "(function f() { return import('data:text/javascript,export default 1') })";
const SHADOWED =
  '() => { eval("var eval = (t) => \'given \' + t"); const t = "import(\'./dep.mjs\')"; return eval(t); }';

const c: ParityCase = {
  setup: {
    files: {
      'dep.mjs': "export default 'dep';\n",
      'text.cjs': `module.exports = ${JSON.stringify({ text: TEXT, dataText: DATA_TEXT })};\n`,
      'a.mjs': `import texts from './text.cjs';\nconst { text, dataText } = texts;\nexport const run = ${RUN};\n`,
      'b.cjs': `const { text, dataText } = require('./text.cjs');\nexports.run = ${RUN};\n`,
      'c.cjs': `module.exports = ${SHADOWED};\n`,
    },
  },
  code: `
    (async () => {
      console.log('esm', JSON.stringify(await (await import('./a.mjs')).run()));
      console.log('cjs', JSON.stringify(await require('./b.cjs').run()));
      console.log('shadowed', require('./c.cjs')());
    })();
  `,
  nodeDeclared: (stdout) =>
    stdout
      .replace("given import('./dep.mjs')", "given ªmport('./dep.mjs')")
      // The engine's own answer: here the runner's Node looks beside rifty's file, a browser gives its `TypeError`.
      .replaceAll('"nested":"dep"', '"nested":"ERR_MODULE_NOT_FOUND"'),
};

export default c;
