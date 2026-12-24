import type { ParityCase } from '../../src/types.ts';

const json = (value: unknown) => JSON.stringify(value);

/** A package's own name is looked for from the asking file, never from `options.paths` (Node `trySelf`). */
export default {
  cwd: '/project/app',
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  code: "require('node:child_process').spawn(process.execPath, ['lib/asks.cjs'], { stdio: 'inherit' });",
  setup: {
    files: {
      'project/app/package.json': json({
        name: 'app',
        exports: { '.': './main.cjs', './sub': './sub.cjs' },
        imports: { '#own': 'app/sub' },
      }),
      'project/app/main.cjs': "module.exports = 'own';",
      'project/app/sub.cjs': "module.exports = 'own sub';",
      'project/app/lib/asks.cjs': `
const M = require('node:module'), path = require('node:path');
const root = path.join(__dirname, '../..'), other = path.join(root, 'other'), app = path.join(root, 'app');
const get = (label, f) => {
  let answer;
  try { answer = f(); answer = path.isAbsolute(answer) ? path.relative(root, answer) : answer; } catch (e) { answer = e.code; }
  console.log(label, answer);
};
// Without a filename the parent is in no package, a preload in the cwd's. These go first: Node keeps
// the answer to a request in the same directories, whoever asked (\`_pathCache\`).
const parent = (filename, paths) => Object.assign(new M('x'), { filename, paths });
const there = [path.join(other, 'node_modules')];
get('no parent', () => M._resolveFilename('app', null));
get('no parent, paths other', () => M._resolveFilename('app', null, false, { paths: [other] }));
get('no parent, paths itself', () => M._resolveFilename('app', null, false, { paths: [app] }));
get('no filename', () => M._resolveFilename('app', parent(undefined, there)));
get('no filename, no paths', () => M._resolveFilename('app', parent(undefined, [])));
get('#own, no filename', () => M._resolveFilename('#own', parent(undefined, [])));
get('no filename, relative', () => M._resolveFilename('./main.cjs', parent(undefined, [])));
for (const id of ['x', '<repl>', 'internal/preload'])
  for (const request of ['app', 'gone', '#own'])
    try { console.log(id, request, path.relative(root, M._resolveFilename(request, Object.assign(new M(id), { paths: [] })))); }
    catch (e) { console.log(id, request, e.code, e.message.split('\\n')[0], e.requireStack); }
// An \`exports\` target that is no file is named, for any parent.
for (const [who, asking] of [['no parent', null], ['a parent', module]])
  try { M._resolveFilename('hollow/m', asking, false, { paths: [other] }); } catch (e) {
    console.log('missing target,', who, e.code, e.message.includes(path.join('hollow', 'gone.js')), e.requireStack);
  }
// An error of the search itself is not this request's miss.
const throwing = Object.defineProperty([], 0, { get: () => require.resolve('./inner-gone') });
try { M._resolveFilename('outer', parent(__filename, throwing)); } catch (e) { console.log('inner miss', e.message.split('\\n')[0]); }
get('preload', () => { M._preloadModules(['app']); return String(path.join(app, 'main.cjs') in require.cache); });
get('require', () => require('app'));
get('module.require', () => module.require('app/sub'));
get('resolve', () => require.resolve('app'));
for (const [label, paths] of [['other', [other]], ['none', []], ['itself', [app]]]) {
  get('own name, paths ' + label, () => require.resolve('app', { paths }));
  get('own subpath, paths ' + label, () => require.resolve('app/sub', { paths }));
  get('refused subpath, paths ' + label, () => require.resolve('app/shut', { paths }));
  get('#own, paths ' + label, () => require.resolve('#own', { paths }));
  // The name of the package in \`paths\`, installed nowhere: a miss.
  get('other, paths ' + label, () => require.resolve('other', { paths }));
  get('_resolveFilename, paths ' + label, () => M._resolveFilename('app', module, false, { paths }));
}
get('require after them', () => require('app'));
// The parent's filename decides, not its \`paths\`.
const far = [path.join(other, 'node_modules'), '/far'];
get('module.paths, other file', () => M._resolveFilename('app', parent(path.join(other, 'a.js'), far)));
get('module.paths', () => M._resolveFilename('app', parent(__filename, [...far, '/further'])));
// No \`exports\`: a package does not see itself, \`paths\` answer.
const plain = M.createRequire(path.join(root, 'plain/any.js'));
get('plain', () => plain.resolve('plain'));
get('plain, paths other', () => plain.resolve('plain', { paths: [other] }));
`,
      'project/other/package.json': json({ name: 'other', exports: './main.cjs' }),
      'project/other/main.cjs': "module.exports = 'other';",
      'project/other/node_modules/app/package.json': json({ name: 'app', main: './x.js' }),
      'project/other/node_modules/app/x.js': "module.exports = 'installed copy';",
      'project/other/node_modules/app/sub.js': "module.exports = 'installed copy, sub';",
      'project/other/node_modules/app/shut.js': "module.exports = 'installed copy, shut';",
      'project/other/node_modules/plain/index.js': "module.exports = 'installed plain';",
      'project/other/node_modules/hollow/package.json': json({
        name: 'hollow',
        exports: { './m': './gone.js' },
      }),
      'project/plain/package.json': json({ name: 'plain', main: './main.cjs' }),
      'project/plain/main.cjs': "module.exports = 'plain';",
    },
  },
} satisfies ParityCase;
