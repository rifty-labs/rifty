/**
 * `'beforeExit'`: when the loop drains, with the exit code so far, again after the work a listener
 * started; not after `exit()` or a fatal error.
 */
import type { ParityCase } from '../../src/types.ts';

const OUT = "const out = (...a) => process.stdout.write(a.join(' ') + '\\n');";
const EXIT_ROW = "process.on('exit', (c) => out('exit', c, process.exitCode));";

const children: Readonly<Record<string, string>> = {
  'plain.cjs': `${EXIT_ROW}
process.on('beforeExit', function (c) { out('beforeExit', c, this === process, arguments.length); });
setTimeout(() => out('main'), 1);`,
  'again.cjs': `${EXIT_ROW}
let n = 0;
process.on('beforeExit', (c) => {
  n++;
  out('beforeExit', n, c);
  if (n === 1) setImmediate(() => out('immediate'));
  if (n === 2) Promise.resolve().then(() => process.nextTick(() => setTimeout(() => { out('timer'); process.exitCode = 4; }, 1)));
  if (n === 3) require('node:fs').readFile(__filename, () => out('read'));
  if (n === 4) (async () => { for (let i = 0; i < 9; i++) await null; setTimeout(() => out('awaited'), 1); })();
  if (n === 5) { clearTimeout(setTimeout(() => out('never'), 1)); process.nextTick(() => out('tick')); }
});`,
  'patched-emit.cjs': `const { emit } = process;
process.emit = function (name, ...args) { if (/xit$/.test(name)) out('emit', name, ...args); return emit.call(this, name, ...args); };`,
  'exits.cjs': `${EXIT_ROW}
process.on('beforeExit', () => { out('beforeExit'); process.exit(3); });
process.on('beforeExit', () => out('never'));`,
  'after-exit.cjs': `${EXIT_ROW}
process.on('beforeExit', () => out('never'));
process.exit(2);`,
  'fatal.cjs': `${EXIT_ROW}
process.on('beforeExit', () => out('never'));
setTimeout(() => { throw new Error('fatal'); }, 1);`,
  'throws.cjs': `${EXIT_ROW}
process.on('beforeExit', () => { out('beforeExit'); throw new Error('thrown'); });`,
  'throws-handled.cjs': `${EXIT_ROW}
let n = 0;
process.on('uncaughtException', (e) => out('uncaught', e.message));
process.on('beforeExit', () => { out('beforeExit', ++n); if (n < 3) throw new Error('thrown'); });`,
  'rejects.cjs': `${EXIT_ROW}
process.once('beforeExit', () => { out('beforeExit'); Promise.reject(new Error('rejected')); });`,
  'top-level-await.mjs': `${EXIT_ROW}
let settle;
process.on('beforeExit', (c) => { out('beforeExit', c); settle(); });
await new Promise((resolve) => { settle = resolve; });
out('after');`,
  'code-set.cjs': `${EXIT_ROW}
process.on('beforeExit', (c) => { out('beforeExit', c); process.exitCode = 5; });
process.on('beforeExit', (c) => out('second', c, process.exitCode));`,
  'server-closed.cjs': `${EXIT_ROW}
let n = 0;
const server = require('node:net').createServer();
process.on('beforeExit', (c) => {
  out('beforeExit', ++n, c);
  if (n === 1) server.listen(0, () => setTimeout(() => server.close(() => out('closed')), 1));
});`,
  'store.cjs': `const { AsyncLocalStorage } = require('node:async_hooks');
const store = new AsyncLocalStorage();
let n = 0;
process.on('exit', () => out('exit', store.getStore()));
process.on('beforeExit', () => {
  out('beforeExit', ++n, store.getStore());
  if (n === 1) store.run('run', () => setTimeout(() => out('timer', store.getStore()), 1));
  if (n === 2) {
    store.enterWith('entered');
    Promise.resolve().then(() => out('job', store.getStore()));
    setTimeout(() => out('timer', store.getStore()), 1);
  }
});
store.enterWith('main');
setTimeout(() => store.enterWith('timer'), 1);`,
  'code-string.cjs': `${EXIT_ROW}
process.on('beforeExit', (c) => out('beforeExit', c, typeof c));
process.exitCode = '7';`,
};

const lines: readonly (readonly string[])[] = [
  ...Object.keys(children).map((name) => [name]),
  ['-p', "process.on('beforeExit', (c) => console.log('beforeExit', c)); 42"],
  [
    '-e',
    "process.once('beforeExit', (c) => { console.log('beforeExit', c); setTimeout(() => console.log('late'), 1); })",
  ],
];

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: lines.length,
  cwd: '/project',
  setup: {
    files: Object.fromEntries(
      Object.entries(children).map(([name, source]) => [`project/${name}`, `${OUT}\n${source}`]),
    ),
  },
  code: `
const { execFile } = require('node:child_process');
const one = (args) => new Promise((resolve) =>
  execFile('node', args, (error, stdout) => resolve([args.join(' '), stdout + (error?.code ?? 0)].join('\\n'))));
Promise.all(${JSON.stringify(lines)}.map(one)).then((all) => console.log(all.join('\\n--\\n')));
`,
} satisfies ParityCase;
