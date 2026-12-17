import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  setup: {
    files: {
      'target.foo': 'throw Error("hook did not run")',
    },
  },
  code: `
    // Publication runs before extension selection. The hook restores the realm.
    const id = require.resolve('./target.foo');
    require.extensions['.foo'] = function (mod) {
      delete Object.prototype.get;
      mod.exports = 17;
    };
    Object.defineProperty(require.cache, id, {
      configurable: true,
      set(value) {
        Object.defineProperty(require.cache, id, { value, configurable: true });
        Object.prototype.get = () => 42;
      },
    });
    try {
      console.log(require('./target.foo'));
    } finally {
      delete Object.prototype.get;
    }
  `,
  expected: '17\n',
} satisfies ParityCase;
