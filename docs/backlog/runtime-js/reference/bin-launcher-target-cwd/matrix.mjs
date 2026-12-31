// Shared launcher matrix: files, targets, preloads, cwds. Node: `.bin/cli` is npm's link; rifty: a launcher file.
const body = (n) => `globalThis.__ran('${n}', typeof marker, __filename, require.main === module);`;
export const files = {
  'proj/node_modules/w/package.json': '{"name":"w"}',
  'proj/node_modules/w/cli.js': body('w/cli'),
  'proj/node_modules/w/a b.js': body('w/a b'),
  'proj/node_modules/w/index.js': body('w/index'),
  'proj/node_modules/w/esm.mjs':
    "globalThis.__ran('w/esm', typeof marker, import.meta.filename, import.meta.main);",
  'proj/node_modules/whole/package.json': '{"name":"whole","main":"./lib/m.js"}',
  'proj/node_modules/whole/lib/m.js': body('whole/m'),
  'proj/node_modules/broken/package.json': '{',
  'proj/node_modules/broken/index.js': body('broken/index'),
  'proj/node_modules/broken/cli.js': body('broken/cli'),
  'proj/node_modules/nomain/package.json': '{"name":"nomain"}',
  'proj/node_modules/nomain/index.js': body('nomain/index'),
  'proj/node_modules/badmain/package.json': '{"main":"./none.js"}',
  'proj/node_modules/empty/package.json': '{}',
  'proj/node_modules/@s/p/package.json': '{"name":"@s/p","type":"module"}',
  'proj/node_modules/@s/p/cli.js':
    "globalThis.__ran('@s/p', typeof marker, import.meta.filename, import.meta.main);",
  'proj/node_modules/@s/c/cli.js': body('@s/c'),
  'outside/cli.js': body('outside'),
  'proj/node_modules/w/shadow.js':
    "const module = 1; globalThis.__ran('w/shadow', typeof marker, typeof __filename);",
  'proj/node_modules/w/exp.js': "export const x = 1; globalThis.__ran('w/exp');",
  // the same relative names from `proj`, `proj/sub`, `proj/deep/er`
  'w/cli.js': body('FOREIGN'),
  'gone/cli.js': body('FOREIGN'),
  'broken/index.js': body('FOREIGN'),
  'broken/cli.js': body('FOREIGN'),
  'empty/index.js': body('FOREIGN'),
  'badmain/index.js': body('FOREIGN'),
  'proj/w/cli.js': body('FOREIGN'),
  'proj/gone/cli.js': body('FOREIGN'),
  'proj/broken/index.js': body('FOREIGN'),
  'proj/broken/cli.js': body('FOREIGN'),
  'proj/empty/index.js': body('FOREIGN'),
  'proj/badmain/index.js': body('FOREIGN'),
  'proj/@s/gone/cli.js': body('FOREIGN'),
  'proj/none.js': body('FOREIGN'),
  'proj/sub/keep': '',
  'proj/deep/er/keep': '',
};
export const links = {
  'proj/node_modules/linked': '../../outside',
  'proj/node_modules/w/ln.js': 'cli.js',
  'proj/node_modules/w/dead.js': 'nope.js',
};
export const targets = [
  '../w/cli.js',
  '../w/esm.mjs',
  '../w/shadow.js',
  '../w/exp.js',
  '../w/a b.js',
  '../w/x/../cli.js',
  '../w',
  '../whole',
  '../broken',
  '../broken/cli.js',
  '../nomain',
  '../badmain',
  '../empty',
  '../gone/cli.js',
  '../@s/p/cli.js',
  '../@s/c/cli.js',
  '../@s/gone/cli.js',
  '../linked/cli.js',
  '../w/ln.js',
  '../w/dead.js',
  '../../../outside/cli.js',
  './none.js',
];
const m = "const M = require('module'); ";
export const preloads = {
  none: '',
  other: '',
  wrap: `${m}M.wrapper[0] += 'var marker=1;{'; M.wrapper[1] = '\\n}' + M.wrapper[1];`,
  load: `${m}const l = M._load; M._load = function () { return l.apply(this, arguments); };`,
  runmain: `${m}const r = M.runMain; M.runMain = function () { return r.apply(this, arguments); };`,
  resolve: `${m}const l = M._resolveFilename; M._resolveFilename = function () { return l.apply(this, arguments); };`,
  ownrun: `${m}M.runMain = (x) => globalThis.__ran('own', typeof x);`,
  ownload: `${m}const l = M._load; M._load = function (r, p, isMain) { if (isMain) return globalThis.__ran('stub'); return l.apply(this, arguments); };`,
  import: '',
  wrapimport: `${m}M.wrapper[0] += 'var marker=1;';`,
};
export const args = (n, dir) =>
  n === 'none'
    ? []
    : n === 'import'
      ? ['--import', `${dir}/pre.cjs`]
      : n === 'wrapimport'
        ? ['-r', `${dir}/pre.cjs`, '--import', `${dir}/noop.cjs`]
        : ['-r', `${dir}/pre.cjs`];
export const cwds = ['proj', 'proj/sub', 'proj/deep/er'];
