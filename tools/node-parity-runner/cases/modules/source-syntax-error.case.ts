import type { ParityCase } from '../../src/types.ts';

/** Usual slips, each as CommonJS and as a module. */
const slips: Readonly<Record<string, string>> = {
  value: 'const a = 1;\nlet x = ;\n',
  end: 'function f() {\n  if (a) {\n}\n',
  brace: 'const a = 1; }\nconsole.log(a);\n',
  call: "console.log('a' 'b');\n",
  comma: 'const o = {\n\ta: 1\n\tb: 2,\n};\n',
  await: 'function f() {\n  await g();\n}\n',
  twice: 'const a = 1;\nlet a = 2;\n',
  string: "const s = 'open;\nconst t = 1;\n",
  template: 'const s = `open;\nconst t = 1;\n',
  regexp: 'const r = /(/;\n',
  constant: 'const a;\n',
  type: 'const n: number = 1;\n',
  target: '1 = 2;\n',
  private: 'class A { m() { return this.#x; } }\n',
  arrow: 'const f = (a, 1) => a;\n',
  keyword: 'const class = 1;\n',
  character: 'const a = 1 @ 2;\n',
  hashbang: '#!/usr/bin/env node\nlet x = ;\n',
  jsx: 'const a = <div/>;\n',
  wide: `'1' + ${' '.repeat(3000)}+ a = 2;\n`,
  declared: `const a = 1, ${'b,'.repeat(50)} c;\n`,
  crlf: 'const a = 1;\r\nlet x = ;\r\n',
};
const modules: Readonly<Record<string, string>> = {
  'm-import': "import { a from './a.mjs';\nconsole.log(a);\n",
  'm-export': 'const a = 1;\nexport { a, b };\n',
  'm-inner': "if (true) {\n  import a from './a.mjs';\n}\n",
  'm-twice': 'export const a = 1;\nexport { a };\n',
  'm-with': 'with (a) {}\n',
  'm-after': "import fs from 'node:fs';\nexport default {\n  a: 1,,\n};\n",
  'm-slash': "import/ './a.mjs';\n",
  'm-html': '<!-- a\nlet x = ;\n',
  'm-target': 'console.log(new.target);\n',
  'm-arrow': 'const all = [1].map((x) => await x);\n',
  'm-if': 'function f(a) {\n  if (await a) return 1;\n}\n',
  'm-top': 'await }\n',
  'm-default': 'const a = 1, b = 2;\nexport default a, b;\n',
  'm-default-call': 'export default function () {}();\n',
  'm-meta': 'const url = import.meta.url;\nlet x = ;\n',
  'm-return': 'const a = 1;\nreturn a;\n',
};
export default {
  setup: {
    files: Object.fromEntries([
      ...Object.entries(slips).flatMap(([name, text]) => [
        [`${name}.cjs`, text],
        [`${name}.mjs`, text],
      ]),
      ...Object.entries(modules).map(([name, text]) => [`${name}.mjs`, text]),
      ['script-import.cjs', "import fs from 'node:fs';\n"],
      ['script-meta.cjs', 'console.log(import.meta.url);\n'],
      ['asks.cjs', "require('./value.cjs');\n"],
      ['imports.mjs', "import './value.mjs';\n"],
    ]),
  },
  code: `
const shown = (error) => [error.name, error.message, error.code, error instanceof SyntaxError, Object.keys(error).join()].join(' | ')
  + '\\n' + error.stack.split('\\n    at ')[0].replaceAll(process.cwd(), '<cwd>').replace(/^[^ \\n]*[/]([^/\\n]+:\\d+)\\n/, '<dir>/$1\\n');
(async () => {
  for (const file of ${JSON.stringify([
    ...Object.keys(slips).flatMap((name) => [`${name}.cjs`, `${name}.mjs`]),
    ...Object.keys(modules).map((name) => `${name}.mjs`),
    'script-import.cjs',
    'script-meta.cjs',
    'asks.cjs',
    'imports.mjs',
  ])}) {
    try { require('./' + file); console.log(file, 'ran'); } catch (error) { console.log('require', file, shown(error)); }
    await import('./' + file + '?again').then(() => console.log(file, 'ran'), (error) => console.log('import', file, shown(error)));
  }
  Error.prepareStackTrace = (error, frames) => frames;
  try { require('./value.cjs'); } catch (error) { console.log(error.name, error.message, Array.isArray(error.stack)); }
  delete Error.prepareStackTrace;
  try { module._compile('let x = ;', '/virtual/file.js'); } catch (error) { console.log(shown(error)); }
})();
`,
} satisfies ParityCase;
