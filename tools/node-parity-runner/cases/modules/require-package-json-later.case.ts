import { mainHookCase } from './main-hook-programs.ts';

/**
 * A module's directory had no package.json when it first asked; the module writes one, then asks again.
 * Node keeps the miss whatever file or package that request named; with none before the write it reads the new file.
 */
const WRITE = `require('node:fs').writeFileSync(__dirname + '/package.json', JSON.stringify({ name: 'me', exports: './b.cjs' }));`;
const program = (dir: string, first: string): Record<string, string> => ({
  [`project/${dir}/package.json`]: '{"name":"root","imports":{"#a":"./a.cjs"}}',
  [`project/${dir}/a.cjs`]: 'module.exports = "a";',
  [`project/${dir}/node_modules/me/package.json`]: '{"name":"me","main":"index.js"}',
  [`project/${dir}/node_modules/me/index.js`]: 'module.exports = "installed me";',
  [`project/${dir}/node_modules/a/package.json`]: '{"name":"a","main":"index.js"}',
  [`project/${dir}/node_modules/a/index.js`]: 'module.exports = "installed a";',
  [`project/${dir}/sub/b.cjs`]: 'module.exports = "local sub/b.cjs";',
  [`project/${dir}/sub/x.cjs`]: `${first}
${WRITE}
let r; try { r = require('me'); } catch (e) { r = e.code; } console.log(${JSON.stringify(dir)}, r);`,
  [`project/${dir}/main.cjs`]: `require('./sub/x.cjs');`,
});
const FIRST: Record<string, string> = {
  relative: `require('../a.cjs');`,
  imports: `require('#a');`,
  'resolve-paths': `require.resolve('a', { paths: [__dirname] }); require('../a.cjs');`,
  'resolve-plain': `require.resolve('a'); require('../a.cjs');`,
  self: 'require(__filename);',
  none: '',
};
const files: Record<string, string> = Object.assign(
  {},
  ...Object.entries(FIRST).map(([dir, first]) => program(dir, first)),
);
// A later `{"type":"module"}` and a sibling `.js`.
files['project/type/package.json'] = '{"imports":{"#a":"./a.cjs"}}';
files['project/type/a.cjs'] = 'module.exports = "a";';
files['project/type/sub/y.js'] = 'module.exports = "y as CommonJS";';
files['project/type/sub/x.cjs'] = `require('#a');
require('node:fs').writeFileSync(__dirname + '/package.json', '{"type":"module"}');
let r; try { r = require('./y.js'); } catch (e) { r = e.code || e.name; } console.log('type', r);`;
files['project/type/main.cjs'] = `require('./sub/x.cjs');`;
// Asked for a parent whose filename is spelled another way: Node walks
// it as spelled, so here keeps no miss for the directory.
Object.assign(files, program('spelled', ''));
files['project/spelled/sub/x.cjs'] = `const M = require('node:module');
M._resolveFilename('a', { id: 'p', filename: __dirname + '/../sub/x.cjs', paths: module.paths });
${WRITE}
console.log('spelled', M.createRequire(__dirname + '/z.cjs')('me'));`;
Object.assign(files, program('spelled-self', ''));
files['project/spelled-self/sub/x.cjs'] = `const { createRequire } = require('node:module');
const spelled = __dirname + '/../sub/z.cjs';
try { createRequire(spelled)(spelled); } catch {}
${WRITE}
console.log('spelled-self', createRequire(__dirname + '/z.cjs')('me'));`;
// Read by the first request, gone for the second, back again: Node keeps what it read first.
Object.assign(files, program('restored', ''));
files['project/restored/sub/x.cjs'] = `${WRITE}
require.resolve('a', { paths: [__dirname] });
require('node:fs').unlinkSync(__dirname + '/package.json');
require.resolve('a', { paths: [__dirname] });
${WRITE}
console.log('restored', require('me'));`;
// The same with a `#` name first and a relative request while it is gone.
Object.assign(files, program('restored-relative', ''));
files['project/restored-relative/sub/x.cjs'] = `${WRITE}
try { require('#a'); } catch {}
require('node:fs').unlinkSync(__dirname + '/package.json');
require('../a.cjs');
${WRITE}
console.log('restored-relative', require('me'));`;
// Read first by another way, gone for a request, back again: found holds, whoever read it.
const BACK = `require('node:fs').unlinkSync(__dirname + '/package.json');
require.resolve('a', { paths: [__dirname] });
${WRITE}`;
const READS: Record<string, string> = {
  'loads-js': `require('./sub/y.js');`,
  directory: `require('./sub');`,
  'find-package-json': `require('node:module').findPackageJSON('./sub/x.cjs', __filename);`,
};
for (const [dir, read] of Object.entries(READS)) {
  Object.assign(files, program(dir, BACK.replace(WRITE, '')));
  files[`project/${dir}/sub/package.json`] = '{"name":"me","main":"./b.cjs","exports":"./b.cjs"}';
  files[`project/${dir}/sub/y.js`] = 'module.exports = "y";';
  files[`project/${dir}/main.cjs`] = `${read} require('./sub/x.cjs');`;
}
// Gone after it was read: the walk ends there still, and keeps no miss above it.
Object.assign(files, program('above', ''));
files['project/above/sub/deep/package.json'] = '{"name":"deep"}';
files['project/above/sub/deep/z.cjs'] = `require.resolve('a', { paths: [__dirname] });
${BACK.replace(WRITE, '')}`;
files['project/above/sub/x.cjs'] = `require('./deep/z.cjs');`;
files['project/above/main.cjs'] = `require('./sub/deep/z.cjs');
require('node:fs').writeFileSync(__dirname + '/sub/package.json', '{"name":"me","exports":"./b.cjs"}');
console.log('above', require('node:module').createRequire(__dirname + '/sub/z.cjs')('me'));`;
// By a filename with `/../`: a `#` name where the package it leads to has no `imports`, a plain
// request, and one after the miss was kept for the usual spelling.
const spelledBy = (dir: string, first: string, ask: string): void => {
  Object.assign(files, program(dir, ''));
  files[`project/${dir}/sub/x.cjs`] = `const { createRequire } = require('node:module');
const by = { spelled: createRequire(__dirname + '/../sub/q.cjs'), usual: createRequire(__dirname + '/z.cjs') };
try { ${first} } catch {}
${WRITE}
console.log(${JSON.stringify(dir)}, by.${ask}('me'));`;
};
spelledBy('spelled-imports', `by.spelled('#a');`, 'usual');
files['project/spelled-imports/package.json'] = '{"name":"root"}';
spelledBy('spelled-plain', `by.spelled('../a.cjs');`, 'usual');
spelledBy('spelled-after', `by.usual('#a');`, 'spelled');
// What reads it before the module asks: the load of a `.js`, for its `type`; to resolve one does not.
Object.assign(files, program('js', ''), program('resolved-js', ''));
files['project/js/sub/x.js'] = files['project/js/sub/x.cjs'] as string;
files['project/js/main.cjs'] = `require('./sub/x.js');`;
files['project/resolved-js/sub/y.js'] = '';
files['project/resolved-js/main.cjs'] = `require.resolve('./sub/y.js'); require('./sub/x.cjs');`;
// A package's package.json and the file it names gone while a CommonJS module that `import` took runs.
Object.assign(files, program('gone', ''), {
  'project/gone/main.cjs': `import('./body.cjs').then((m) => console.log('gone', m.default.had, m.default.has));`,
  'project/gone/body.cjs': `exports.had = require('p');
for (const file of ['package.json', 'a.js']) require('node:fs').rmSync(__dirname + '/node_modules/p/' + file);
exports.has = require('./in/ask.js').ask('p');`,
  'project/gone/in/ask.js': 'exports.ask = (request) => require(request);',
  'project/gone/node_modules/p/package.json': '{"exports":"./a.js"}',
  'project/gone/node_modules/p/a.js': 'module.exports = "main";',
  'project/gone/node_modules/p/index.js': 'module.exports = "index";',
});
// A package installed after a `require` of it failed.
Object.assign(files, program('installed', ''));
files['project/installed/main.cjs'] = `const fs = require('node:fs');
const late = () => { try { return require('late'); } catch (e) { return e.code; } };
const before = late();
fs.mkdirSync(__dirname + '/node_modules/late');
fs.writeFileSync(__dirname + '/node_modules/late/package.json', '{"name":"late"}');
fs.writeFileSync(__dirname + '/node_modules/late/index.js', 'module.exports = "late";');
console.log('installed', before, late());`;

const runs = [
  ...Object.keys(FIRST),
  'type',
  'spelled',
  'spelled-self',
  'restored',
  'restored-relative',
  ...Object.keys(READS),
  'above',
  'spelled-imports',
  'spelled-plain',
  'spelled-after',
  'js',
  'resolved-js',
  'gone',
  'installed',
].map((dir) => [`${dir}/main.cjs`]);
export default mainHookCase(runs, files);
