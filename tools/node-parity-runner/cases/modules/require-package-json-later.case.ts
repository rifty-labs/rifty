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

const runs = [
  ...Object.keys(FIRST),
  'type',
  'spelled',
  'spelled-self',
  'restored',
  'restored-relative',
].map((dir) => [`${dir}/main.cjs`]);
export default mainHookCase(runs, files);
