import type { ParityCase } from '../../src/types.ts';

/** Resolving a URL exposes no module text to a guest's decoder. */
export default {
  kind: 'esm',
  patchesSharedRealm: true,
  setup: {
    files: {
      'dep.js': 'module.exports = 42;',
      'invalid.js': 'const = ;',
    },
    links: { 'alias.js': 'dep.js' },
  },
  code: `
    const decode = TextDecoder.prototype.decode;
    const seen = [];
    TextDecoder.prototype.decode = function (...args) {
      const text = decode.apply(this, args);
      seen.push(text);
      return text;
    };
    try {
      console.log(import.meta.resolve('./alias.js') === new URL('./dep.js', import.meta.url).href);
      console.log(import.meta.resolve('./invalid.js').endsWith('/invalid.js'));
      try { import.meta.resolve('missing-pkg'); } catch (e) { console.log(e.code); }
    } finally {
      TextDecoder.prototype.decode = decode;
    }
    console.log(seen.includes('module.exports = 42;'), seen.includes('const = ;'));
    console.log((await import('./alias.js')).default);
  `,
  expected: 'true\ntrue\nERR_MODULE_NOT_FOUND\nfalse false\n42\n',
} satisfies ParityCase;
