const { trace } = require('./trace.cjs');
const one = trace('1');
(async () => {
  const m = await import('./a.mjs');
  console.log(JSON.stringify(m.default));
  await import('./a.mjs');
  await import('./a.mjs?x');
  console.log('dual', require('dual'), (await import('dual')).default);
  console.log('esm', require('./e.mjs').default === (await import('./e.mjs')).default);
  console.log('js', JSON.stringify(require('./t.js')), JSON.stringify(require('./m.js')));
  console.log(typeof require('node:util').inspect, typeof (await import('node:util')).inspect);
  one.deregister();
  require('./after.cjs');
  await import('./after.cjs');
  console.log('done');
})();
