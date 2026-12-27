/**
 * An uncaught error's report as Node's (ADR-0445 2026-12-26): where the error comes from, what it is
 * made of, what stands around it. One program a row; `node-file-programs.ts` runs them on every host.
 */
import type { NodeFileProgram } from './node-file-programs.ts';

const row = (name: string, code: string, more: Partial<NodeFileProgram> = {}): NodeFileProgram => ({
  name: `report-${name}`,
  files: { 'main.js': code, ...more.files },
  argv: more.argv ?? ['main.js'],
});

const evalRow = (name: string, code: string): NodeFileProgram => ({
  name: `report-eval-${name}`,
  files: {},
  argv: ['-e', code],
  line: `-e "${code}"`,
});

export const fatalReportPrograms: readonly NodeFileProgram[] = [
  // The value.
  row(
    'aggregate-error',
    `const e = new AggregateError([new Error('a'), new TypeError('b', { cause: 7 })], 'many');
e.code = 'E_MANY';
throw e;
`,
  ),
  row('frozen-error', "throw Object.freeze(new Error('frozen'));\n"),
  row('undefined', 'throw undefined;\n'),
  row('proxy-object', 'throw new Proxy({ a: 1 }, {});\n'),
  row(
    'proxy-traps-throw',
    `const t = () => { throw new Error('trap'); };
throw new Proxy(new Error('x'), { get: t, has: t, ownKeys: t, getPrototypeOf: t, getOwnPropertyDescriptor: t });
`,
  ),
  row(
    'proxy-traps-never-return',
    `const loop = () => { for (;;); };
const H = { has: loop, ownKeys: loop, getOwnPropertyDescriptor: loop, defineProperty: loop, set: loop };
const e = new Proxy(new Error('x'), { ...H, getPrototypeOf: loop });
setTimeout(() => { throw e; }, 1);
process.on('exit', () => { console.log('exit'); });
`,
  ),
  row(
    'stack-getter-counted',
    `const e = new Error('x');
let n = 0;
Object.defineProperty(e, 'stack', { get() { console.log('read', n++); return 'Error: x\\n    at here'; } });
throw e;
`,
  ),
  // A program's own `Error.prepareStackTrace`.
  row(
    'hook-text',
    `Error.prepareStackTrace = (e, s) => 'mine ' + e.message + ' ' + s[0].getLineNumber();
setTimeout(() => {
  throw new Error('x');
}, 1);
`,
  ),
  row(
    'hook-throws',
    `Error.prepareStackTrace = () => { throw new Error('no'); };
throw new Error('x');
`,
  ),
  row(
    'hook-returns-the-error',
    `Error.prepareStackTrace = (e) => e;
throw new Error('x');
`,
  ),
  // The place: of the `throw`, of a rejection's or a microtask's error where it was made.
  row('operand-fails', 'throw new Error(\n  null.foo,\n);\n'),
  row(
    'operand-calls-none',
    "const list = { get: null };\nthrow new Error('no ' +\n  list.get());\n",
  ),
  row('operand-assign-fails', "throw Object.assign(new Error('a'), {\n  code: null.x });\n"),
  row('operand-not-defined', 'throw new Error(\n  missing(),\n);\n'),
  row('message-is-not-a', "throw new Error('x is not a function');\n"),
  row('assigned-error', "throw Object.assign(new Error('a'), { code: 1 });\n"),
  row(
    'kept-error',
    `const e = new Error('kept');
const later = 1;
throw e;
`,
  ),
  row(
    'kept-error-in-microtask',
    `const e = new Error('kept');
queueMicrotask(() => {
  throw e;
});
`,
  ),
  row(
    'kept-error-rejects',
    `const e = new Error('kept');
const later = 1;
Promise.reject(e);
`,
  ),
  row(
    'event-target-listener',
    `const t = new EventTarget();
t.addEventListener('x', () => { throw new Error('listener'); });
t.dispatchEvent(new Event('x'));
console.log('after');
`,
  ),
  row(
    'module-through-finally',
    `const { log } = console;
try {
  require('./lib/a.js');
} finally {
  log('main');
}
`,
    {
      files: {
        'lib/a.js': "try {\n  require('./b.js');\n} finally {\n  console.log('a');\n}\n",
        'lib/b.js': "function f() {\n\tthrow new RangeError('deep');\n}\nf();\n",
      },
    },
  ),
  row('crlf', "const a = 1;\r\n\tthrow new Error('crlf');\r\n"),
  row('hashbang', "#!/usr/bin/env node\nconst a = 1; throw new Error('bang');\n"),
  row('typescript', '', {
    files: {
      'main.ts':
        "const n: number = 1;\nfunction f(a: string): never { throw new Error(a as string); }\nf('ts');\n",
    },
    argv: ['main.ts'],
  }),
  // What the program printed stands whole ahead of the report; the status is its `'exit'` listeners'.
  row(
    'after-output-and-exit',
    `process.exitCode = 4;
process.on('exit', (code) => {
  console.log('exit', code, process.exitCode);
  process.exitCode = 9;
});
for (let i = 0; i < 20; i++) console.log('line', i);
process.stdout.write('no line feed');
setTimeout(() => {
  throw new Error('last');
}, 1);
`,
  ),
  row(
    'stderr-replaced',
    `process.stderr.write = () => true;
throw new Error('told');
`,
  ),
  // `-e`.
  evalRow('object', 'throw { code: 7 }'),
  evalRow('object-in-timer', 'setTimeout(() => { throw { code: 7 } }, 1)'),
  evalRow('type-error', 'const o = undefined; o.x'),
  evalRow(
    'kept-error',
    "const e = new Error('two\\nlines');\nfunction f() { [1].map(() => { throw e }) }\nf()",
  ),
  evalRow('frames', "function a() { throw new RangeError('n') }\n[1].map(() => a())"),
  evalRow('rejection', "(async () => { await 1; throw new Error('late') })()"),
  evalRow(
    'proxy',
    "const f = () => { for (;;); };\nthrow new Proxy(new Error('x'), { getPrototypeOf: f, getOwnPropertyDescriptor: f })",
  ),
  evalRow('missing-module-in-timer', "setTimeout(() => require('./nope'), 1)"),
];

/** Told once: by the child or the thread, or by who started it. */
export const fatalReportCoiPrograms: readonly NodeFileProgram[] = [
  row(
    'child-process',
    `const { spawn } = require('child_process');
const child = spawn(process.execPath, ['child.js']);
let text = '';
child.stderr.on('data', (chunk) => { text += chunk; });
child.on('close', (code) => {
  console.log(code, text.split('Error: child').length - 1, /^throw|\\n  throw/.test(text), text.split('Node.js v').length - 1);
});
`,
    { files: { 'child.js': "setTimeout(() => {\n  throw new Error('child');\n}, 1);\n" } },
  ),
  row(
    'child-process-inherits',
    `require('child_process').spawn(process.execPath, ['child.js'], { stdio: 'inherit' }).on('close', (code) => console.log(code));
`,
    { files: { 'child.js': "process.nextTick(() => {\n  throw new TypeError('child');\n});\n" } },
  ),
  row(
    'thread-with-listener',
    `const { Worker } = require('worker_threads');
const worker = new Worker('./thread.js');
worker.on('error', (error) => console.log(error.name, error.message));
worker.on('exit', (code) => console.log('exit', code));
`,
    { files: { 'thread.js': "setTimeout(() => {\n  throw new RangeError('thread');\n}, 1);\n" } },
  ),
  row(
    'thread-without-listener',
    `const { Worker } = require('worker_threads');
new Worker('./thread.js').on('exit', (code) => console.log('exit', code));
`,
    { files: { 'thread.js': "throw new RangeError('thread');\n" } },
  ),
];
