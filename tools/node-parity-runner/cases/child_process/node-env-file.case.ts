import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** `--env-file`, `process.loadEnvFile` and the options that change how warnings print. */
export default {
  setup: {
    files: {
      'project/show.js': `console.log(JSON.stringify([process.execArgv, process.argv.slice(2),
        globalThis.PRE, process.env.A, process.env.B]));`,
      'project/pre.js': 'globalThis.PRE = (globalThis.PRE ?? 0) + 1;',
      'project/a.env':
        'A=from-a\nB="quoted # value"\nexport C=3\nNODE_OPTIONS="--require ./pre.js"\n',
      'project/b.env': '# second\nA=from-b\n',
      'project/bad.env': 'NODE_OPTIONS=--bogus\n',
      'project/warn.js': `// Each on its own line.
        process.emitWarning('one', 'DeprecationWarning', 'DEP1');
        process.emitWarning('two', 'ExperimentalWarning');
        console.log(process.noDeprecation, process.noProcessWarnings, process.throwDeprecation,
          process.traceDeprecation, process.traceProcessWarnings, process.listenerCount('warning'));`,
      // What libraries deprecate with: once a code, \`this\` and \`new\` kept.
      'project/deprecate.js': `const { deprecate } = require('util');
        class Old { constructor(x) { this.x = x; } }
        const Wrapped = deprecate(Old, 'old class', 'DEP2');
        const object = { own: deprecate(function (a) { return this === object && a; }, 'old call') };
        const made = new Wrapped(3);
        console.log(made.x, made instanceof Old, made instanceof Wrapped, object.own(4), object.own(5));
        deprecate(() => {}, 'same code', 'DEP2')();
        for (const args of [[() => {}, 'm', 5], [() => {}, 5]])
          try { deprecate(...args)(); } catch (e) { console.log(e.code, e.message); }`,
      'project/load.js': `process.env.A = 'mine';
        process.loadEnvFile('a.env');
        console.log(process.env.A, process.env.B, process.env.C, process.loadEnvFile.length);
        for (const path of [undefined, 'nope', '.', 5]) {
          try { process.loadEnvFile(path); } catch (e) {
            console.log(e.name, e.message, JSON.stringify(Object.entries(e)));
          }
        }`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  // Env files.
  await run(['--env-file=a.env', 'show.js']);
  await run(['--env-file', 'a.env', '--env-file=b.env', '-p', 'process.env.A + process.env.C']);
  await run(['--env-file=a.env', 'show.js'], { env: { A: 'set', NODE_OPTIONS: '' } });
  await run(['--env-file=nope', 'show.js']);
  await run(['--env-file=.', 'show.js']);
  await run(['--env-file=bad.env', 'show.js']);
  await run(['--env-file-if-exists=nope', 'show.js']);
  await run(['show.js', '--env-file=b.env']);
  await run(['show.js', '--env-file=a.env']);
  await run(['--env-file-if-exists=b.env', 'show.js', '--env-file=a.env']);
  await run(['show.js', '--env-file=nope']);
  await run(['load.js']);
  // Warnings.
  for (const args of [[], ['--no-warnings'], ['--no-deprecation'], ['--disable-warning=DEP1'],
    ['--disable-warning=ExperimentalWarning', '--disable-warning=DeprecationWarning']])
    await run([...args, 'warn.js']);
  await run(['warn.js'], { env: { NODE_OPTIONS: '--disable-warning=DEP1' } });
  for (const args of [[], ['--no-warnings'], ['--no-deprecation'], ['--disable-warning=DEP2']])
    await run([...args, 'deprecate.js']);
  await run(['--throw-deprecation', 'deprecate.js'], { show: () => '' });
  // Its report: backlog runtime-js/browser-host-realm-uncaught-fatal-report.
  await run(['--throw-deprecation', 'warn.js'], { show: () => '' });
  await run(['--trace-warnings', 'warn.js'], { show: (err) => clean(err).match(/^\\(node.*$|^    at .*warn.js.*$/mg) });
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 25,
} satisfies ParityCase;
