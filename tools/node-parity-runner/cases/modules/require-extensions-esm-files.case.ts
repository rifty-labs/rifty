import type { ParityCase } from '../../src/types.ts';

/** The longest registered suffix's hook takes a file `import` reads as an ES module, too (esbuild-register, ts-node). */
const ESM = 'export const n = 1;\n';

export default {
  setup: {
    files: {
      'package.json': '{}',
      'typed/package.json': '{"type":"module"}',
      'typed/file.ts': ESM,
      'typed/view.jsx': ESM,
      'typed/plain.js': ESM,
      'typed/loaded.js': ESM,
      'typed/x.mjs': ESM,
      'feature.test.js': ESM,
      'plain.test.js': 'exports.n = 1;',
      'a.mjs': ESM,
      'b.mjs': ESM,
    },
  },
  code: `
    const row = (name) => {
      try { console.log(name, require(name).n); } catch (e) { console.log(name, e.name, e.code); }
    };
    const own = require.extensions['.js'];
    const hook = (text) => (m, f) => m._compile(text, f);
    require('./typed/loaded.js');

    require.extensions['.ts'] = require.extensions['.test.js'] = hook("export const n = 'esm hook';");
    for (const name of ['./typed/file', './feature', './plain', './typed/plain.js', './typed/x.mjs']) row(name);

    require.extensions['.ts'] = hook("exports.n = 'cjs hook';");
    delete require.cache[require.resolve('./typed/file')];
    row('./typed/file');

    require.extensions['.js'] = require.extensions['.ts'];
    for (const name of ['./a.mjs', './typed/view.jsx', './typed/loaded.js']) row(name);
    require.extensions['.js'] = own;
    require.extensions['.mjs'] = require.extensions['.ts'];
    for (const name of ['./b.mjs', './a.mjs']) row(name);
  `,
} satisfies ParityCase;
