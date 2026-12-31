import { mainHookCase } from './main-hook-programs.ts';

/**
 * F08 faults: after `sub/x.cjs`'s first request found no `sub/package.json`, the program writes one,
 * removes it, writes a broken one, writes it again. Asked each time by `x.cjs` and by a `.js` module of
 * `sub/` loaded only then: Node keeps the miss for the path, whoever asks.
 */
const first: Record<string, string> = {
  relative: `require('../a.cjs');`,
  imports: `require('#a');`,
  'resolve-paths': `require.resolve('a', { paths: [__dirname] }); require('../a.cjs');`,
  'resolve-plain': `require.resolve('a'); require('../a.cjs');`,
  self: 'require(__filename);',
};
const program = (dir: string, before: string) => `const fs = require('node:fs');
const at = (f) => __dirname + '/' + f;
const T = (f) => { try { return String(f()).replace(/.*\\/${dir}\\//, ''); } catch (e) { return e.code || e.name; } };
let n = 0;
// A module of this directory that asks for the first time now.
const other = () => {
  const file = at('z' + n++ + '.js');
  fs.writeFileSync(file, "module.exports = () => require.resolve('me')");
  return require(file)();
};
${before}
const rows = [];
const ask = (what, write) => {
  write();
  rows.push(what + ': ' + T(() => require.resolve('me')) + ' ' + T(other));
};
const ME = '{"name":"me","exports":"./b.cjs","type":"module"}';
ask('written', () => fs.writeFileSync(at('package.json'), ME));
ask('removed', () => fs.unlinkSync(at('package.json')));
ask('broken', () => fs.writeFileSync(at('package.json'), '{'));
ask('written again', () => fs.writeFileSync(at('package.json'), ME));
console.log(${JSON.stringify(dir)}, rows.join(' | '));`;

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
    [`project/${dir}/sub/x.cjs`]: program(dir, before),
    [`project/${dir}/main.cjs`]: `require('./sub/x.cjs');`,
  });
}

export default mainHookCase(
  Object.keys(first).map((dir) => [`${dir}/main.cjs`]),
  files,
);
