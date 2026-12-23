import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** The `node` command line as Node 24 reads it: which tokens are options, what stays in
 * `process.execArgv`, what is the program, what is refused and in which words (exit 9),
 * `NODE_OPTIONS`, and the same line from `fork`. */
export default {
  setup: {
    files: {
      'project/show.js': `console.log(JSON.stringify([process.execArgv, process.argv.slice(2),
        globalThis.PRE, process.title === process.argv0 || process.title, Error.stackTraceLimit]));`,
      'project/pre.js': 'globalThis.PRE = (globalThis.PRE ?? 0) + 1;',
      'project/main.mjs': 'console.log("ran");',
      'project/-x.js': 'globalThis.PRE = "dash";',
      'project/cond.js': "console.log(require('pkg'));",
      'project/node_modules/pkg/package.json':
        '{"exports":{"custom":"./custom.js","default":"./main.js"}}',
      'project/node_modules/pkg/custom.js': "module.exports = 'custom';",
      'project/node_modules/pkg/main.js': "module.exports = 'default';",
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  // Accepted without effect here, and kept as spelled.
  await run(['--no-warnings', '--max_old_space_size=100', '--stack-size=2000', 'show.js', 'a', '--b']);
  await run(['--noopt', '--nolazy', '--no-flush-bytecode', '--max-lazy', '--dns-result-order=ipv4first', 'show.js']);
  await run(['--no-experimental-print-required-tla', '--experimental-strip-types', '--', 'show.js']);
  await run(['-r', './pre.js', '--require=./pre.js', '--title=x', '--stack-trace-limit=3', 'show.js']);
  await run(['-r', '\\\\-x.js', 'show.js'], { show: report });
  await run(['-p', '--no-warnings', 'show.js']);
  await run(['-p', '--', 'show.js', 'a']);
  // Options go on after a source, up to a word.
  await run(['-e', '1', '--no-warnings', '-p', 'x', '--y']);
  await run(['-p', 'process.execArgv.length', '--no-warnings', '--', '--y']);
  await run(['-r', './pre.js', '-p', 'PRE']);
  await run(['-r', './pre.js', '-'], { input: 'console.log(PRE)' });
  await run(['-e', 'console.log(1)', '-e', 'console.log(2)']);
  await run(['-C', 'custom', 'cond.js']);
  await run(['cond.js'], { env: { NODE_OPTIONS: '--conditions=custom' } });
  // What rifty names and runs without costs one line of its own, never the run.
  const own = { show: (err) => clean(err).replace(/^rifty: .*\\n/gm, '') };
  await run(['--enable-source-maps', '--trace-exit', '--cpu-prof', '--cpu-prof-dir=prof', 'show.js'], own);
  await run(['show.js'], { ...own, env: { NODE_OPTIONS: '--max-old-space-size=100 --enable-source-maps' } });
  await run(['-p', 'typeof require("vm").runInNewContext'], { ...own, env: { NODE_OPTIONS: '--experimental-vm-modules' } });
  await run(['--cpu-prof-dir=prof', 'show.js'], { ...own, env: { NODE_OPTIONS: '--cpu-prof' } });
  // A file's own format stands: a CommonJS one runs, an ES module is refused before it does
  // (the report's \`code:\` line: compat process.md "Fatal error stderr bytes").
  const inputType = { show: (err) => clean(err).match(/^\\S*Error.*$/gm) };
  await run(['--input-type=module', 'show.js'], inputType);
  await run(['--input-type=module', 'main.mjs'], inputType);
  await run(['main.mjs'], { ...inputType, env: { NODE_OPTIONS: '--input-type=commonjs' } });
  await run(['--input-type=module', '--check', 'main.mjs'], inputType);
  await run(['--input-type=commonjs', '--check', 'show.js'], inputType);
  // Refused.
  for (const args of [['--bogus=1', '-z', 'show.js'], ['-r'], ['-r', '-x', 'show.js'], ['--require='],
    ['-r=./pre.js', 'show.js'], ['--no-require', 'show.js'], ['-pe'], ['--bogus', '-r'], ['-v', '--bogus'],
    ['--max-old-space-size', '100', 'show.js'], ['--max-old-space-size=x', '--bogus', 'show.js'],
    ['--expose-gc=1', 'show.js'], ['-c', '-e', '1'], ['--input-type=foo', '-e', '1'],
    ['--unhandled-rejections=foo', 'show.js'], ['--trace-require-module=x', 'show.js'], ['--nobogus', 'show.js'], ['--experimental-default-type=module', 'show.js']])
    await run(args);
  await run(['-v', 'nope.js']);
  await run(['--no-warnings', '--version']);
  // NODE_OPTIONS: its own admissions and splitting; before the command line's, not in execArgv.
  for (const NODE_OPTIONS of ['--no-warnings  --require ./pre.js', '--require "./p\\\\re.js"', '--title="a b"',
    '--require "./pre.js', '--title "\\\\', '--bogus', '-e 1', '--check', '--env-file=a.env', '--stack-size=100',
    '-- show.js', 'show.js', '--require', '--max-old-space-size=100', ' '])
    await run(['-r', './pre.js', 'show.js', 'x'], { env: { NODE_OPTIONS } });
  // fork: the same line, its refusal over fork's stdio.
  for (const execArgv of [['--no-warnings', '--title=f'], ['--bogus'], ['-C']])
    await new Promise((resolve) => {
      const child = cp.fork('./show.js', ['z'], { execArgv, silent: true });
      let text = '';
      child.stdout.on('data', (d) => { text += d; });
      child.stderr.on('data', (d) => { text += d; });
      child.on('close', (code) => { console.log('fork', execArgv, code, JSON.stringify(report(text))); resolve(); });
    });
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 40,
} satisfies ParityCase;
