import { sourceMapFiles } from './source-map-files.ts';

/** Every way to turn maps on and off from a program, over each kind of built file. */
export const SOURCE_MAPS_API = `
const m = require('node:module');
const again = () => { for (const file of Object.keys(require.cache)) if (file.includes('/mapped/')) delete require.cache[file]; };
(async () => {
  await require('./mapped/tsc/main.js').start('off');
  m.setSourceMapsSupport(true);
  await require('./mapped/tsc/main.js').start('loaded before');
  again();
  await require('./mapped/tsc/main.js').start('tsc');
  await require('./mapped/line/main.cjs').start('one line');
  await require('./mapped/inline/main.cjs').start('inline');
  await require('./mapped/node_modules/built/main.js').start('node_modules left out');
  process.setSourceMapsEnabled(true);
  again();
  await require('./mapped/node_modules/built/main.js').start('node_modules');
  process.setSourceMapsEnabled(false);
  await require('./mapped/node_modules/built/main.js').start('off again');
})();
`;
/** The same for ES modules: imported, required, with an error of a module body of its own. */
export const SOURCE_MAPS_ESM = `
import { createRequire, findSourceMap, setSourceMapsSupport } from 'node:module';
const start = async (dir, label = dir) => (await import('./mapped/' + dir + '/main.mjs')).start(label);
const kept = (dir) => findSourceMap(new URL('./mapped/' + dir + '/main.mjs', import.meta.url).href)?.payload.sources.length;
await start('esm', 'loaded before');
setSourceMapsSupport(true);
await start('esm-line');
await start('esm-inline');
await start('node_modules/built', 'node_modules left out');
await createRequire(import.meta.url)('./mapped/esm-required/main.mjs').start('required');
console.log(kept('esm'), kept('esm-line'), kept('esm-inline'), kept('node_modules/built'), kept('esm-required'));
process.setSourceMapsEnabled(false);
await start('esm-line', 'off again');
`;
export const SOURCE_MAPS_FATAL =
  "require('./mapped/tsc/service.js'); new (require('./mapped/tsc/service.js').Service)({ name: 'fatal' }).fail();";
/** The deployed `dist` without `src`, and a bundler's own scheme. */
export const schemeFiles = Object.fromEntries(
  Object.entries(sourceMapFiles)
    .filter(([name]) => name.includes('/tsc/service'))
    .map(([name, text]) => [
      name.replace('/tsc/', '/scheme/'),
      text.replace('../src/service.ts', 'webpack://app/./src/service.ts'),
    ]),
);
