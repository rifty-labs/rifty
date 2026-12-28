import type { ParityCase } from '../../src/types.ts';

/** From when to when a file `require` found stays found: `kept('…')` finds one, removes it, asks again. */
const probe = `const fs = require('node:fs');
let n = 0;
const own = __dirname + '/' + process.pid + '-';
globalThis.kept = (when) => {
  const file = own + n++;
  fs.writeFileSync(file + '.js', ''); fs.writeFileSync(file + '.json', '1');
  require(file); fs.rmSync(file + '.js');
  console.log(when, require.resolve(file.replace(/[^/]*$/, './$&')).endsWith('.js') ? 'kept' : 'looked for');
};`;
const programs = {
  'main.cjs': `require('./probe.cjs'); kept('body'); process.nextTick(kept, 'tick'); Promise.resolve().then(() => kept('job')); setTimeout(kept, 0, 'timer');`,
  'main.ts': `require('./probe.cjs'); const when: string = 'body'; kept(when); setTimeout(kept, 0, 'timer');`,
  'main.mjs': `import './probe.cjs'; kept('body'); await import('./body.cjs'); kept('after import()'); await import('./body.cts'); kept('after import() of TypeScript');`,
  'module-threw.cjs': `require('./probe.cjs'); try { require('./throws.cjs'); } catch {} kept('body'); setTimeout(kept, 0, 'timer');`,
  'main-threw.cjs': `require('./probe.cjs');
process.once('uncaughtException', () => { kept('handler'); setTimeout(async () => { kept('timer'); require('./body.cjs'); kept('after require'); await import('./body2.cjs'); kept('after import()'); }); });
throw new Error('main');`,
  'import-threw.cjs': `require('./probe.cjs'); setTimeout(async () => { await import('./throws.cjs').catch(() => {}); kept('after it'); setTimeout(kept, 0, 'timer'); });`,
  'import-threw-twice.cjs': `require('./probe.cjs'); const fs = require('node:fs'); fs.writeFileSync('a.js', ''); fs.writeFileSync('a.json', '1');
setTimeout(async () => { await import('./finds-a.cjs').catch(() => {}); fs.rmSync('a.js'); await import('./asks-a.cjs'); });`,
  'import-broken.cjs': `require('./probe.cjs'); setTimeout(async () => { await import('./broken.cjs').catch(() => console.log('refused')); kept('after it'); });`,
  'accessor.cjs': `require('./probe.cjs'); const Module = require('node:module'), m = new Module(__filename); let read = 0;
setTimeout(() => { Object.defineProperty(m, 'exports', { get() { if (read++ === 0) kept('read before the body'); return {}; } }); m._compile('', __filename); });`,
  'compile.cjs': `require('./probe.cjs'); const Module = require('node:module'), m = new Module(__dirname + '/m.js'); m._compile("kept('compiled')", __dirname + '/m.js'); kept('body after it');`,
  'load.cjs': `require('./probe.cjs'); const Module = require('node:module'); Module._load(__dirname + '/body.cjs', null, false); kept('body after it'); setTimeout(() => { Module._load(__dirname + '/body2.cjs', null, false); kept('timer after it'); });`,
  'method.cjs': `require('./probe.cjs'); setTimeout(() => { module.require('./body.cjs'); require('node:module').createRequire(__filename)('./body2.cjs'); });`,
  // What an `import` looks for is not this cache's.
  'import-gone.cjs': `require('./gone.js'); require('node:fs').rmSync(__dirname + '/gone.js'); console.log(require.resolve('./../project/gone.js').slice(-7));
try { require('./asks-gone.mjs'); } catch (e) { console.log(e.code); }`,
  'require-esm.cjs': `require('./probe.cjs'); setTimeout(() => { require('./esm.mjs'); kept('after it'); });`,
  'hooks.cjs': `require('./probe.cjs'); require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c), load: (u, c, next) => next(u, c) });
kept('body'); require('./body.cjs'); setTimeout(async () => { kept('timer'); require('./body2.cjs'); });`,
};
const preloaded = ['-r', './probe.cjs'];
const runs: (readonly string[])[] = [
  ...Object.keys(programs).map((file) => [file]),
  [...preloaded, '-r', './body.cjs', 'nothing.cjs'],
  [...preloaded, '-e', `kept('eval'); require('./body.cjs');`],
];

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: {
    files: {
      'project/package.json': '{}',
      'project/probe.cjs': probe,
      ...Object.fromEntries(Object.entries(programs).map(([k, v]) => [`project/${k}`, v])),
      'project/body.cjs': `kept('  body.cjs')`,
      'project/body2.cjs': `kept('  body2.cjs')`,
      'project/body.cts': `const when: string = '  body.cts'; kept(when)`,
      'project/esm.mjs': `import './body.cjs';`,
      'project/throws.cjs': `kept('  throws.cjs'); throw new Error('module');`,
      'project/broken.cjs': 'const = 1;',
      'project/finds-a.cjs': `require('./a'); throw new Error('module');`,
      'project/asks-a.cjs': `console.log(require.resolve('././a').slice(-6));`,
      'project/nothing.cjs': '',
      'project/gone.js': '',
      'project/asks-gone.mjs': `import './gone.js';`,
    },
  },
  code: `const { execFile } = require('node:child_process');
const run = (args) => new Promise((done) => execFile('node', args, (error, out, err) => done([args.join(' '), out, err.replace(/.*Warning.*\\n|\\(Use .*\\n/g, ''), error?.code].join('\\n'))));
Promise.all(${JSON.stringify(runs)}.map(run)).then((all) => console.log(all.join('\\n')));`,
} satisfies ParityCase;
