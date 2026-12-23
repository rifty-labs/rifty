const { registerHooks } = require('node:module');
const sources = {
  'virtual:esm': [
    'module',
    "import { x } from 'virtual:cjs'; import j from 'virtual:json' with { type: 'json' }; export default [x, j, import.meta.url, Object.keys(import.meta).join()];",
  ],
  'virtual:cjs': ['commonjs', 'exports.x = [typeof require, module.id, __filename, __dirname];'],
  'virtual:req': ['commonjs', "exports.x = require('virtual:dep');"],
  'virtual:dep': ['commonjs', "module.exports = 'dep';"],
  'virtual:from': [
    'commonjs',
    "exports.x = [require('./f.cjs'), require('dual'), require.resolve('./f.cjs').endsWith('/f.cjs')];",
  ],
  'virtual:json': ['json', '{"j":2}'],
  'virtual:ts': ['module-typescript', 'export default 3 as number;'],
  'virtual:cts': ['commonjs-typescript', 'module.exports = 4 as number;'],
  'virtual:rel': ['module', "import './f.cjs';"],
  'virtual:bare': ['module', "import d from 'dual'; export default d;"],
};
registerHooks({
  resolve: (s, c, next) =>
    sources[s] ? { url: s, format: sources[s][0], shortCircuit: true } : next(s, c),
  load: (u, c, next) =>
    sources[u]
      ? { format: sources[u][0], source: Buffer.from(sources[u][1]), shortCircuit: true }
      : next(u, c),
});
const got = async (name, fn) => {
  try {
    console.log(name, JSON.stringify(await fn()).replaceAll(process.cwd(), '~'));
  } catch (e) {
    console.log(name, e.name, e.code, e.message.split('\n')[0].replaceAll(process.cwd(), '~'));
  }
};
(async () => {
  for (const s of Object.keys(sources))
    if (s !== 'virtual:req') await got(`import ${s}`, async () => (await import(s)).default);
  for (const s of Object.keys(sources))
    await got(`require ${s}`, () => {
      const m = require(s);
      return m.default ?? m;
    });
  await got('relative', () => require('virtual:from').x);
  await got('resolve', () => require.resolve('virtual:cjs'));
  console.log(
    Object.keys(require.cache)
      .filter((k) => k.startsWith('virtual'))
      .join(),
  );
})();
