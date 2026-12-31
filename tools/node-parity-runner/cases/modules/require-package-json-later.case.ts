import { mainHookCase } from './main-hook-programs.ts';

/**
 * F08. `sub/x.cjs` asks for something, writes `sub/package.json`, asks again. Node keeps that the first
 * request found no `sub/package.json` (`trySelf`, `imports` read the asking package by the module's file);
 * with nothing asked before the write it reads the new one.
 */
const first: Record<string, string> = {
  relative: `require('../a.cjs');`,
  imports: `require('#a');`,
  'resolve-paths': `require.resolve('a', { paths: [__dirname] }); require('../a.cjs');`,
  'resolve-plain': `require.resolve('a'); require('../a.cjs');`,
  self: 'require(__filename);',
  none: '',
};
const ask = (dir: string, before: string, manifest: string, request: string) =>
  `${before}
require('node:fs').writeFileSync(__dirname + '/package.json', ${JSON.stringify(manifest)});
let r; try { r = require(${JSON.stringify(request)}); } catch (e) { r = e.code || e.name; }
console.log(${JSON.stringify(dir)}, r);`;

const files: Record<string, string> = {};
for (const [dir, before] of Object.entries(first)) {
  Object.assign(files, {
    [`project/${dir}/package.json`]: '{"name":"root","imports":{"#a":"./a.cjs"}}',
    [`project/${dir}/a.cjs`]: 'module.exports = "a";',
    [`project/${dir}/node_modules/me/package.json`]: '{"name":"me","main":"index.js"}',
    [`project/${dir}/node_modules/me/index.js`]: 'module.exports = "installed me";',
    [`project/${dir}/node_modules/a/package.json`]: '{"name":"a","main":"index.js"}',
    [`project/${dir}/node_modules/a/index.js`]: 'module.exports = "installed a";',
    [`project/${dir}/sub/b.cjs`]: 'module.exports = "sub/b.cjs";',
    [`project/${dir}/sub/x.cjs`]: ask(dir, before, '{"name":"me","exports":"./b.cjs"}', 'me'),
    [`project/${dir}/main.cjs`]: `require('./sub/x.cjs');`,
  });
}
// The format of a `.js` beside: `{"type":"module"}` written after `#a`.
Object.assign(files, {
  'project/type/package.json': '{"imports":{"#a":"./a.cjs"}}',
  'project/type/a.cjs': 'module.exports = "a";',
  'project/type/sub/y.js': 'module.exports = "y.js as CommonJS";',
  'project/type/sub/x.cjs': ask('type', `require('#a');`, '{"type":"module"}', './y.js'),
  'project/type/main.cjs': `require('./sub/x.cjs');`,
});

export default mainHookCase(
  [...Object.keys(first), 'type'].map((dir) => [`${dir}/main.cjs`]),
  files,
);
