import type { ParityCase } from '../../src/types.ts';

/** A `.js` hook compiles a file whose own text is ES module syntax: `import` gets the hook's exports. */
const ESM = 'export const k = 1;\n';

export default {
  kind: 'esm',
  setup: {
    files: {
      'commonjs/package.json': '{"type":"commonjs"}',
      'commonjs/a': ESM,
      'commonjs/b': ESM,
      'commonjs/wrap.mjs': "import * as ns from './b';\nexport { ns };\n",
      'typeless/package.json': '{}',
      'typeless/a.js': ESM,
    },
  },
  code: `
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    require.extensions['.js'] = (m, f) => m._compile('module.exports = { hooked: 1 };', f);
    for (const [required, imported] of [
      ['./commonjs/a', './commonjs/a'],
      ['./commonjs/b', './commonjs/wrap.mjs'],
      ['./typeless/a.js', './typeless/a.js'],
    ]) {
      console.log(required, JSON.stringify(require(required)));
      const loaded = await import(imported);
      const ns = loaded.ns ?? loaded;
      console.log(imported, Object.keys(ns), ns.default === require(required));
    }
  `,
} satisfies ParityCase;
