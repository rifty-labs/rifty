import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** `console._stdout` and `_stderr`: the streams a console writes to, read by `consola` 2 for the
 * width of a line; one put in their place gets the lines. */
export default {
  setup: {
    files: {
      'project/global.cjs': `const show = (text) => process.stdout.write(text + '\\n');
show([console._stdout === process.stdout, console._stderr === process.stderr, Object.keys(console).includes('_stdout')].join());
const { get, set, ...flags } = Object.getOwnPropertyDescriptor(console, '_stdout');
show([typeof get, typeof set, JSON.stringify(flags)].join());
const { Writable } = require('node:stream');
const lines = [];
const own = new Writable({ write(chunk, encoding, done) { lines.push(String(chunk)); done(); } });
const { _stdout } = console;
console._stdout = own;
console.log('to %s', 'own'); console.group('g'); console.info({ a: 1 }); console.groupEnd();
console.error('to stderr');
console._stdout = _stdout;
console.log(JSON.stringify(lines));`,
      'project/class.cjs': `const { Console } = require('node:console');
const { Writable } = require('node:stream');
const sink = (name) => new Writable({ write(chunk, encoding, done) { process.stdout.write(name + ' ' + chunk); done(); } });
const [a, b, c] = ['a', 'b', 'c'].map(sink);
const made = new Console(a, b);
console.log(made._stdout === a, made._stderr === b, new Console(a)._stderr === a, Object.keys(made).includes('_stdout'));
made.log('one'); made.error('two'); made._stdout = c; made.log('three'); made.error('four');`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => { await run(['global.cjs']); await run(['class.cjs']); })();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
} satisfies ParityCase;
