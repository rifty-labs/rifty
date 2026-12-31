import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { ParityCase } from '../../src/types.ts';

/**
 * mockery 2.1.0 as published, `useCleanCache`: a fresh `Module._cache`, its `_load` answers a mock by
 * request text. `import` of a CommonJS file loaded before: Node gives its `_load` a new module and
 * reads that, not the answer nor the earlier load. Fixture `fixtures/npm/module-hooks` (F12).
 */
const c: ParityCase = {
  setup: {
    files: {
      ...npmTreeFiles(new URL('../../fixtures/npm/module-hooks/', import.meta.url), 'v1'),
      'by-file.cjs': "exports.v = 'real';",
      'by-name.cjs': "exports.v = 'real';",
    },
  },
  code: `
    const mockery = require('mockery');
    const show = (label, value) => console.log(label, JSON.stringify(value));
    const byFile = require.resolve('./by-file.cjs');
    const byName = require.resolve('./by-name.cjs');
    show('before', [require('./by-file.cjs'), require('./by-name.cjs')]);
    mockery.enable({ useCleanCache: true, warnOnUnregistered: false });
    mockery.registerMock(byFile, { v: 'mock' });
    mockery.registerMock('./by-name.cjs', { v: 'mock' });
    show('require', [require(byFile), require('./by-name.cjs')]);
    (async () => {
      show('import by file', (await import(byFile)).default);
      show('import by name', (await import(byName)).default);
      mockery.disable();
      show('disabled', [require('./by-file.cjs'), require('./by-name.cjs')]);
    })();
  `,
  expected:
    'before [{"v":"real"},{"v":"real"}]\nrequire [{"v":"mock"},{"v":"mock"}]\n' +
    'import by file {}\nimport by name {"v":"real"}\ndisabled [{"v":"real"},{"v":"real"}]\n',
};

export default c;
