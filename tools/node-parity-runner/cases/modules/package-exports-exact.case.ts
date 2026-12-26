import type { ParityCase } from '../../src/types.ts';

export default {
  setup: {
    files: {
      'node_modules/icons/package.json': JSON.stringify({
        exports: {
          './*': './fallback.cjs',
          '.': './root.cjs',
          './pick': { require: './picked.cjs', default: './fallback.cjs' },
          './blocked': null,
        },
      }),
      'node_modules/icons/root.cjs': '',
      'node_modules/icons/picked.cjs': '',
      'node_modules/icons/fallback.cjs': '',
      'node_modules/conditional/package.json': '{"exports":{"default":"./root.cjs"}}',
      'node_modules/conditional/root.cjs': '',
      'node_modules/conditional/inherited.cjs': '',
    },
  },
  code: `
    const { keys, hasOwn } = Object;
    function resolve(id) {
      try { return require.resolve(id).split('/').pop(); }
      catch (e) { return e.code || e.message; }
    }
    try {
      Object.keys = obj => {
        if (hasOwn(obj, './pick')) throw Error('enumerated exact exports');
        return keys(obj);
      };
      Object.hasOwn = (obj, key) => {
        if (key === './pick') throw Error('guest hasOwn');
        return hasOwn(obj, key);
      };
      Object.prototype['.'] = './inherited.cjs';
      console.log(['icons', 'icons/pick', 'icons/blocked', 'conditional'].map(resolve).join(' '));
    } finally {
      delete Object.prototype['.'];
      Object.hasOwn = hasOwn;
      Object.keys = keys;
    }
  `,
  expected: 'root.cjs picked.cjs ERR_PACKAGE_PATH_NOT_EXPORTED root.cjs\n',
} satisfies ParityCase;
