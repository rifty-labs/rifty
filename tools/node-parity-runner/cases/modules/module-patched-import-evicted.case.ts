import type { ParityCase } from '../../src/types.ts';

/**
 * A replaced `Module._load` that does load the file, which is out of `require.cache` once loaded:
 * `import` still gives the module that load made, for a file an earlier `import` holds too (F12).
 */
const c: ParityCase = {
  setup: {
    files: {
      'self.cjs':
        'delete require.cache[__filename]; globalThis.self = (globalThis.self ?? 0) + 1; exports.v = `self ${globalThis.self}`;',
      'kept.cjs':
        'globalThis.kept = (globalThis.kept ?? 0) + 1; exports.v = `kept ${globalThis.kept}`;',
    },
  },
  code: `
    const Module = require('module');
    const load = Module._load;
    const kept = require.resolve('./kept.cjs');
    let evicts = false;
    Module._load = function (request) {
      const exports = load.apply(this, arguments);
      if (evicts) delete Module._cache[request];
      return exports;
    };
    const show = async (specifier) => {
      const { default: exports, v } = await import(specifier);
      console.log(specifier, JSON.stringify(exports), v);
    };
    (async () => {
      for (const query of ['', '?1', '?2']) await show('./self.cjs' + query);
      await show('./kept.cjs');
      delete require.cache[kept];
      evicts = true;
      await show('./kept.cjs?1');
      await show('./kept.cjs?2');
      Module._load = () => ({ v: 'answer' });
      await show('./kept.cjs?3');
    })();
  `,
  expected:
    './self.cjs {"v":"self 1"} self 1\n./self.cjs?1 {"v":"self 2"} self 2\n./self.cjs?2 {"v":"self 3"} self 3\n' +
    './kept.cjs {"v":"kept 1"} kept 1\n./kept.cjs?1 {"v":"kept 2"} kept 2\n./kept.cjs?2 {"v":"kept 3"} kept 3\n' +
    './kept.cjs?3 {} undefined\n',
};

export default c;
