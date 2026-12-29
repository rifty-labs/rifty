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

/** Its `throw` is line 3 of the source, column 2; `new Error` column 8. */
const BUILT = `const a = 1; throw new Error('built' + a);\n//# sourceMappingURL=`;
const SOURCE = "\n\n  throw new Error('built' + (a as number));\n";
const mapOf = (source: string, text?: string): string =>
  JSON.stringify({
    version: 3,
    sources: [source],
    ...(text !== undefined && { sourcesContent: [text] }),
    names: [],
    mappings: 'aAEE,MAAM',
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
  row(
    'stack-getter-exits',
    `const e = new Error('oops');
Object.defineProperty(e, 'stack', { get() { process.exit(5); } });
throw e;
`,
  ),
  row(
    'stack-getter-exits-once',
    `const e = new Error('oops');
let n = 0;
Object.defineProperty(e, 'stack', { get() { console.log('read', ++n); process.exit(n); } });
throw e;
`,
  ),
  row(
    'hook-exits-once',
    `let n = 0;
Error.prepareStackTrace = () => { console.log('read', ++n); process.exit(n); };
setTimeout(() => { throw new Error('oops'); }, 1);
`,
  ),
  row(
    'hook-of-fs-error',
    `Error.prepareStackTrace = (e, sites) => 'custom ' + sites.length;
require('fs').stat('/no/such', (e) => { console.log(e.stack); });
`,
  ),
  // A program's end comes before what it queued.
  row(
    'entry-before-queued-tick',
    "process.nextTick(() => process.exit(0));\nthrow new Error('failed');\n",
  ),
  row(
    'entry-before-queued-microtask',
    "queueMicrotask(() => { console.log('ran'); process.exit(0); });\nthrow new Error('failed');\n",
  ),
  row(
    'timer-before-queued-microtask',
    `setTimeout(() => {
  queueMicrotask(() => console.log('ran'));
  process.nextTick(() => console.log('tick'));
  throw new Error('failed');
}, 1);
`,
  ),
  row(
    'exit-before-queued-microtask',
    "queueMicrotask(() => console.log('ran'));\nprocess.exit(3);\n",
  ),
  row(
    'entry-caught-then-queued',
    `process.on('uncaughtException', (e) => console.log('heard', e.message));
process.nextTick(() => console.log('tick'));
queueMicrotask(() => console.log('microtask'));
throw new Error('failed');
`,
  ),
  row(
    'deep-requires',
    `const fs = require('fs');
for (let i = 0; i < 60; i++)
  fs.writeFileSync(__dirname + '/' + i + '.cjs', i === 59 ? "throw new Error('deep');\\n" : "require('./" + (i + 1) + ".cjs');\\n");
try {
  require('./0.cjs');
} catch (e) {
  console.log(e.message);
}
require('./40.cjs');
`,
  ),
  // The place: of the `throw`, of a rejection's or a microtask's error where it was made.
  row(
    'rejection-thrown-on',
    `process.on('unhandledRejection', (e) => {
  throw e;
});
Promise.reject(new Error('old'));
`,
  ),
  row('operand-fails', 'throw new Error(\n  null.foo,\n);\n'),
  row(
    'operand-calls-none',
    "const list = { get: null };\nthrow new Error('no ' +\n  list.get());\n",
  ),
  row('operand-assign-fails', "throw Object.assign(new Error('a'), {\n  code: null.x });\n"),
  row('operand-not-defined', 'throw new Error(\n  missing(),\n);\n'),
  row('message-cannot-convert', "throw new TypeError('Cannot convert a to b');\n"),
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
  // Node throws it on from a tick: what dispatched goes on, however long, and may still take it.
  row(
    'event-target-listener-held',
    `const t = new EventTarget();
t.addEventListener('x', () => { throw new Error('listener'); });
t.dispatchEvent(new Event('x'));
for (const until = Date.now() + 600; Date.now() < until; );
console.log('after');
`,
  ),
  row(
    'event-target-listener-taken-after',
    `const abort = new AbortController();
abort.signal.addEventListener('abort', () => { throw new Error('listener'); });
abort.abort();
process.on('uncaughtException', (e, origin) => console.log(e.message, origin));
console.log('after');
setTimeout(() => console.log('timer'), 1);
`,
  ),
  row(
    'event-target-listeners-order',
    `const t = new EventTarget();
t.addEventListener('x', () => { console.log(1); throw new Error('one'); });
t.addEventListener('x', () => { console.log(2); throw new Error('two'); });
process.on('exit', (code) => console.log('exit', code));
process.nextTick(() => console.log('tick before'));
t.dispatchEvent(new Event('x'));
process.nextTick(() => console.log('tick after'));
console.log('after');
`,
  ),
  row(
    'event-target-listeners-heard',
    `process.on('uncaughtException', (e, origin) => console.log('caught', e.message, origin));
const t = new EventTarget();
const bad = (name) => { console.log(name); throw new Error(name); };
t.addEventListener('x', () => bad('one'));
t.addEventListener('x', () => bad('two'));
process.nextTick(() => console.log('tick before'));
Promise.resolve().then(() => console.log('job before'));
t.dispatchEvent(new Event('x'));
process.nextTick(() => console.log('tick after'));
Promise.resolve().then(() => console.log('job after'));
console.log('end');
`,
  ),
  row(
    'event-target-listeners-async',
    `process.on('uncaughtException', (e, origin) => console.log('caught', e.message, origin));
process.on('unhandledRejection', (e) => console.log('rejection', e.message));
const t = new EventTarget();
t.addEventListener('x', { async handleEvent() { throw new Error('async object'); } });
t.addEventListener('x', { handleEvent() { throw new Error('object'); } });
t.addEventListener('x', async () => { throw new Error('async'); });
t.dispatchEvent(new Event('x'));
console.log('after');
`,
  ),
  row(
    'event-target-listener-async',
    `const t = new EventTarget();
t.addEventListener('x', async () => { throw new Error('async'); });
t.dispatchEvent(new Event('x'));
console.log('after');
`,
  ),
  row(
    'event-target-listener-then-exit',
    `const t = new EventTarget();
t.addEventListener('x', () => { throw new Error('listener'); });
t.dispatchEvent(new Event('x'));
console.log('after');
process.exit(5);
`,
  ),
  row(
    'event-target-listener-then-throw',
    `const t = new EventTarget();
t.addEventListener('x', () => { throw new Error('listener'); });
t.dispatchEvent(new Event('x'));
throw new Error('own');
`,
  ),
  // `then` of what a listener returned is read and called where the listener is.
  row(
    'event-target-listener-then-throws',
    `const t = new EventTarget();
t.addEventListener('x', () => ({ then() { throw new Error('call'); } }));
t.addEventListener('x', () => ({ get then() { throw new Error('getter'); } }));
queueMicrotask(() => {
  t.dispatchEvent(new Event('x'));
  console.log('after');
  process.on('uncaughtException', (e) => console.log('caught', e.message));
});
`,
  ),
  // Chromium tells no error of a listener dispatched to while it tells another one.
  row(
    'event-target-listener-in-handler',
    `const t = new EventTarget();
t.addEventListener('x', () => { throw new Error('inner'); });
process.on('uncaughtException', (e) => {
  console.log('caught', e.message);
  if (e.message !== 'outer') return;
  t.dispatchEvent(new Event('x'));
  console.log('after');
});
setTimeout(() => { throw new Error('outer'); }, 1);
setTimeout(() => { throw new Error('next'); }, 20);
`,
  ),
  {
    // The place it was thrown from later, and caught, is not told.
    name: 'report-event-target-listener-same-error',
    files: {
      'main.js': `globalThis.e = new Error('same');
const t = new EventTarget();
t.addEventListener('x', () => { throw e; });
t.dispatchEvent(new Event('x'));
try { require('./other.js'); } catch {}
`,
      'other.js': 'throw e;\n',
    },
    argv: ['main.js'],
  },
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
  row(
    'microtask-queued-before-a-throw',
    `const made = () => {
  throw (
    new Error('job'));
};
process.once('uncaughtException', (e) => console.log(e.message));
setTimeout(() => {
  queueMicrotask(made);
  throw new Error('a');
}, 1);
`,
  ),
  row('long-line', `/*${'-'.repeat(1015)}*/throw new Error('x');\n`),
  row('longer-line', `/*${'-'.repeat(1016)}*/throw new Error('x');\n`),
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
  row(
    'thrown-on-in-its-file',
    `function read() {
  throw new Error('bad');
}
try {
  read();
} catch (e) {
  console.log('cleanup');
  throw e;
}
`,
  ),
  row(
    'engine-error-thrown-on',
    `const o = {};
try {
  o.a.b;
} catch (e) {
  throw e;
}
`,
  ),
  row(
    'engine-error-beside-a-check',
    `function check(err) { if (err) throw err; }
handleError('bad');
`,
  ),
  row(
    'engine-error-beside-an-own-throw',
    `function check(n) { if (n > 1) throw new RangeError('n'); }
check(1);
handleError('bad');
`,
  ),
  row(
    'class-without-new-beside-a-check',
    `class ConfigError extends Error {}
function check(err) { if (err) throw err; }
ConfigError('bad');
`,
  ),
  row(
    'log-not-defined-in-a-catch',
    `function save(x) {
  try {
    return x.a.b;
  } catch (err) {
    logError(err);
    throw err;
  }
}
save({});
`,
  ),
  row(
    'class-without-new',
    `const HttpError = class extends Error {};
setTimeout(() => {
  if (globalThis.process) throw HttpError(404);
}, 1);
`,
  ),
  row(
    'operand-constructor-fails',
    `throw (
  new AggregateError(null, 'failed')
);
`,
  ),
  row('operand-message-fails', "throw (\n  new TypeError(Symbol('failed'))\n);\n"),
  row(
    'thrown-into-a-generator',
    `const run = require('./co.js');
function check(e) {
  if (e.code) {
    throw e;
  }
}
run(function* () {
  yield new Error('x');
});
module.exports = check;
`,
    {
      files: {
        'co.js': 'module.exports = (f) => {\n  const g = f();\n  g.throw(g.next().value);\n};\n',
      },
    },
  ),
  // Classes of the program's own.
  row(
    'class-captures-stack',
    `class AppError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AppError';
    Error.captureStackTrace(this);
  }
}
function find() {
  throw new AppError('own');
}
find();
`,
  ),
  row(
    'class-captures-from-itself',
    `class AppError extends Error {
  constructor(message) {
    super(message);
    Error.captureStackTrace(this, AppError);
  }
}
const make = () => new AppError('made');
if (process.argv.length > 9) throw new Error('other');
throw make();
`,
  ),
  row(
    'class-compiled-to-es5',
    `var AppError = (function (_super) {
  AppError.prototype = Object.create(_super.prototype);
  AppError.prototype.constructor = AppError;
  function AppError(message) {
    var _this = _super.call(this, message) || this;
    Object.setPrototypeOf(_this, AppError.prototype);
    return _this;
  }
  return AppError;
})(Error);
setTimeout(function () {
  throw new AppError('es5');
}, 1);
`,
  ),
  row(
    'class-of-inherits',
    `function AppError(message) {
  Error.captureStackTrace(this, AppError);
  this.message = message;
}
require('util').inherits(AppError, Error);
AppError.prototype.name = 'AppError';
throw new AppError('inherits');
`,
  ),
  row(
    'class-calls-a-native',
    `function ValidationError(m) {
  return TypeError.call(this, m);
}
throw new ValidationError('bad');
`,
  ),
  row(
    'class-gives-an-error-from-before',
    `const kept = new Error('kept');
function Again() {
  return kept;
}
throw new Again();
`,
  ),
  row(
    'class-gives-a-native',
    `function ArgError(m) {
  const e = new TypeError(m);
  Error.captureStackTrace(e);
  return e;
}
throw new ArgError('bad');
`,
  ),
  row(
    'class-beside-another',
    `class NotFound extends Error {}
class Denied extends Error { name = 'Denied'; }
function open(path) {
  if (path === '') throw new NotFound('none');
  throw new Denied(path);
}
open('/etc');
`,
  ),
  row(
    'object-with-stack',
    `const e = { code: 7 };
Error.captureStackTrace(e);
throw e;
`,
  ),
  evalRow(
    'class-captures-stack',
    `class E extends Error { constructor(m) { super(m); Error.captureStackTrace(this) } }
throw new E('own')`,
  ),
  // Callbacks of a host's completion.
  row(
    'http-response',
    `const http = require('http');
const server = http.createServer((req, res) => res.end('ok')).listen(0, () => {
  http.get({ port: server.address().port }, (res) => {
    if (res.statusCode === 200) throw new Error('response');
  });
});
`,
  ),
  row(
    'http-request-handler',
    `const http = require('http');
const server = http.createServer((req, res) => {
  if (req.url === '/x') throw new Error('handler');
}).listen(0, () => {
  http.get({ port: server.address().port, path: '/x' }).on('error', () => {});
});
`,
  ),
  row(
    'random-bytes',
    `require('crypto').randomBytes(4, (error, bytes) => {
  if (bytes.length === 4) throw new Error('random');
});
`,
  ),
  row(
    'pbkdf2',
    `require('crypto').pbkdf2('a', 'b', 1, 8, 'sha1', () => {
  throw new Error('derived');
});
`,
  ),
  row(
    'dns-lookup',
    `require('dns').lookup('127.0.0.1', (error, address) => {
  if (address) throw new Error(address);
});
`,
  ),
  // `-e`.
  evalRow('object', 'throw { code: 7 }'),
  evalRow('object-in-timer', 'setTimeout(() => { throw { code: 7 } }, 1)'),
  evalRow('own-fields', "throw Object.assign(new Error('x', { cause: 1 }), { code: 7 })"),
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
  row(
    'text-of-a-replaced-module',
    `const fs = require('fs');
const file = __dirname + '/dep.js';
const old = require(file);
delete require.cache[file];
fs.writeFileSync(file, "module.exports = () => {\\n  throw new Error('new');\\n};\\n");
require(file);
old();
`,
    { files: { 'dep.js': "module.exports = () => {\n  throw new Error('old');\n};\n" } },
  ),
  // No `--enable-source-maps`: the built file's own place and frames.
  row(
    'built-beside-its-map',
    `${BUILT}data:application/json;base64,${btoa(mapOf('source.ts', SOURCE))}`,
  ),
  // A `dist` without its `src`: the frames are named by a file that is not there.
  row('mapped-source-absent', '', {
    files: { 'dist/app.js': `${BUILT}app.js.map`, 'dist/app.js.map': mapOf('../src/app.ts') },
    argv: ['--enable-source-maps', 'dist/app.js'],
  }),
  row('mapped-source-in-the-map', '', {
    files: {
      'dist/app.js': `${BUILT}app.js.map`,
      'dist/app.js.map': mapOf('../src/app.ts', SOURCE),
    },
    argv: ['--enable-source-maps', 'dist/app.js'],
  }),
  row('module-body-reported-later', "import('./dep.mjs');\nsetTimeout(() => {}, 5);\n", {
    files: { 'dep.mjs': "await null;\nthrow new Error('body');\n" },
  }),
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
    'thread-message-listener',
    `const { Worker } = require('worker_threads');
const worker = new Worker('./thread.js');
worker.on('message', (told) => {
  throw new Error(told);
});
`,
    { files: { 'thread.js': "require('worker_threads').parentPort.postMessage('hello');\n" } },
  ),
  row(
    'thread-exit-listener',
    `const { Worker } = require('worker_threads');
const worker = new Worker('./thread.js');
worker.on('exit', (code) => {
  throw new Error('ended ' + code);
});
`,
    { files: { 'thread.js': '' } },
  ),
  row(
    'thread-without-listener',
    `const { Worker } = require('worker_threads');
new Worker('./thread.js').on('exit', (code) => console.log('exit', code));
`,
    { files: { 'thread.js': "throw new RangeError('thread');\n" } },
  ),
];
