// A function's text run by a direct eval; inside it new Function with import() in its text. Alone, out of the generator.
const code = (log: string) => `const f = () => new Function("return import('./d.mjs')")();
try { eval('(' + String(f) + ')')().then((m) => console.log('${log}', m.default), (e) => console.log('${log}', e.name, e.message)); } catch (e) { console.log('${log}', 'threw', e.name, e.message); }\n`;
export default {
  setup: {
    files: { 'd.mjs': "export default 'D';\n", 'c.cjs': code('cjs'), 'm.mjs': code('esm') },
  },
  code: "require('./c.cjs'); import('./m.mjs');",
};
