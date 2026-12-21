import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  setup: {
    links: { 'alias.js': 'dep.js' },
    files: {
      'dep.js': 'module.exports = 1;',
      'esm/package.json': '{"type":"module"}',
      'esm/target.js': 'export default 42;',
    },
  },
  code: `
    require.cache[__dirname + '/alias.js'] = { exports: 'alias' };
    console.log(require('./alias.js'));
    const js = require.extensions['.js'];
    const target = require.resolve('./esm/target.js');
    require.extensions['.js'] = mod => { mod.exports = 'custom'; };
    try {
      console.log(require(target));
    } finally {
      require.extensions['.js'] = js;
      delete require.cache[target];
    }
    console.log(require(target).default);
  `,
  expected: '1\ncustom\n42\n',
};

export default c;
