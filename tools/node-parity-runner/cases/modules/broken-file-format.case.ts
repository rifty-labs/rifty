import type { ParityCase } from '../../src/types.ts';

/**
 * Which format a `.js` file of a package without `type` has when it does not compile: V8's first complaint
 * as CommonJS decides. A module tells no place in `stack`, a CommonJS file does.
 */
const FILES: Readonly<Record<string, string>> = {
  'export-first.js': 'export const a = 1;\nlet x = ;\n',
  'export-broken.js': 'export const = ;\n',
  'import-first.js': "import fs from 'node:fs';\nlet x = ;\n",
  'slip-first.js': 'let x = ;\nexport const a = 1;\n',
  'meta-first.js': 'const u = import.meta.url;\nlet x = ;\n',
  'await-first.js': 'await 1;\nlet x = ;\n',
  'no-module.js': 'const a = 1;\nlet x = ;\n',
  'wrapper-name.js': 'const require = 2;\nexport const a = ;\n',
  'typed/export.js': 'export const a = 1;\nlet x = ;\n',
};
export default {
  setup: { files: { ...FILES, 'typed/package.json': '{"type":"commonjs"}' } },
  code: `
(async () => {
  for (const file of ${JSON.stringify(Object.keys(FILES))}) {
    const say = (how, error) => console.log(how, file, error.name, error.message, error.stack.startsWith('SyntaxError') ? 'module' : 'commonjs');
    try { require('./' + file); } catch (error) { say('require', error); }
    await import('./' + file).catch((error) => say('import', error));
  }
})();
`,
} satisfies ParityCase;
