// pnpm -s test:parity repro docs/backlog/runtime-js/reference/package-json-written-after-first-request
import { mainHookCase } from '../../../../../tools/node-parity-runner/cases/modules/main-hook-programs.ts';

/**
 * A module's directory had no package.json when it first asked; the module writes one, then asks again.
 * Node keeps the miss where its first request read the asking package by the module's file (`#` name,
 * `require.resolve` with `paths`, the module's own filename); a relative or plain first request does not.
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

const runs = [...Object.keys(FIRST), 'type'].map((dir) => [`${dir}/main.cjs`]);
export default mainHookCase(runs, files);
