import type { ParityCase } from '../../src/types.ts';

// `module.isPreloading` is true while `--require` preloads load (Node runs them through
// `Module._preloadModules`), false in the entry.
const c: ParityCase = {
  cwd: '/project',
  setup: {
    files: {
      'project/pre.cjs': "console.log('pre', module.isPreloading, require('./dep.cjs'));",
      'project/dep.cjs': 'module.exports = module.isPreloading;',
      'project/probe.cjs':
        "console.log('main', module.isPreloading, require('node:module').prototype.isPreloading);",
    },
  },
  code: `
    const { fork } = require('node:child_process');
    const child = fork(require('node:path').resolve('probe.cjs'), [], { silent: true, execArgv: ['-r', './pre.cjs'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('exit', (code) => setImmediate(() => console.log(code, JSON.stringify(out))));
  `,
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
};

export default c;
