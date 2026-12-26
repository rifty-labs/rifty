import type { ParityCase } from '../../src/types.ts';

/** Resolving a filename must not expose the target's source to a guest decoder. */
export default {
  patchesSharedRealm: true,
  setup: {
    files: {
      'dep.js': 'module.exports = 42;',
      'invalid.js': 'const = ;',
    },
    links: { 'alias.js': 'dep.js', 'broken.js': 'gone.js' },
  },
  code: `
    const Module = require('node:module');
    const decode = TextDecoder.prototype.decode;
    const seen = [];
    TextDecoder.prototype.decode = function (...args) {
      const text = decode.apply(this, args);
      seen.push(text);
      return text;
    };
    try {
      const dep = require.resolve('./alias');
      console.log(dep === __dirname + '/dep.js', dep in require.cache);
      console.log(Module._resolveFilename('./invalid', module) === __dirname + '/invalid.js');
      try { require.resolve('./broken'); } catch (e) { console.log(e.code); }
    } finally {
      TextDecoder.prototype.decode = decode;
    }
    console.log(seen.includes('module.exports = 42;'), seen.includes('const = ;'));
    console.log(require('./alias'));
  `,
  expected: 'true false\ntrue\nMODULE_NOT_FOUND\nfalse false\n42\n',
} satisfies ParityCase;
