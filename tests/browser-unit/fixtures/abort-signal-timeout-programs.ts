/**
 * `AbortSignal.timeout` on the program's own timer, as in Node (`lib/internal/abort_controller.js`):
 * `node-file-programs.ts` runs them on every host. What it leaves for the collector:
 * `abort-signal-timeout-gc.spec.ts`; past the program's end on no-COI: `no-coi-shared-realm.spec.ts`.
 */
import type { NodeFileProgram } from './node-file-programs.ts';

const row = (
  name: string,
  code: string,
  more: Record<string, string> = {},
  options: readonly string[] = [],
): NodeFileProgram => ({
  name: `abort-signal-timeout${name}`,
  files: { 'main.js': code, ...more },
  argv: [...options, 'main.js'],
});
/** Its facts, in this realm. */
const FACTS = `const say = (name, read) => {
  let seen;
  try { seen = read(); } catch (e) { seen = [e, e.name, e.code, e.message].join(' '); }
  console.log(name, seen);
};
const { value, ...attributes } = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
say('property', () => [value.name, value.length, JSON.stringify(attributes)].join(' '));
say('any', () => [AbortSignal.any.name, AbortSignal.any.length].join(' '));
for (const delay of [-1, NaN, '5', 2 ** 32, 1.5, undefined, null, true, 5n, {}, Infinity, -0, 0])
  say(typeof delay + ' ' + String(delay), () => AbortSignal.timeout(delay).aborted);
say('none', () => AbortSignal.timeout());
say('new', () => new AbortSignal.timeout(1));
say('any of none', () => AbortSignal.any([]).aborted);
const { timeout } = AbortSignal;
const signal = timeout(5);
say('class', () => [signal instanceof AbortSignal, Object.prototype.toString.call(signal), signal.constructor === AbortSignal].join(' '));
const any = AbortSignal.any(new Set([new AbortController().signal, signal]));
const hold = setInterval(() => {}, 1000);
signal.addEventListener('abort', (event) => {
  const { reason } = signal;
  console.log(event.type, event.isTrusted, event.target === signal, signal.aborted);
  console.log(reason instanceof DOMException, reason.name, reason.code, reason.message);
  process.nextTick(() => {
    console.log('any', any.aborted, any.reason === reason);
    say('thrown', () => signal.throwIfAborted());
    clearInterval(hold);
  });
});
`;

/** What a consumer of the signal rejects with, and that it does on time. */
const TOLD = `const told = async (name, run) => {
  const from = performance.now();
  const error = await run().catch((e) => e);
  const { cause } = error;
  const ms = performance.now() - from;
  console.log(name, error.name, error.code, cause?.name, cause?.message, ms > 40 && ms < 5000);
};
`;

export const abortSignalTimeoutPrograms: readonly NodeFileProgram[] = [
  row('', FACTS),
  row(
    '-worker',
    `const { Worker } = require('worker_threads');
const worker = new Worker('./facts.js', { stdout: true });
let text = '';
worker.stdout.on('data', (chunk) => { text += chunk; });
worker.on('exit', (code) => console.log(text + code));
`,
    { 'facts.js': `${FACTS}AbortSignal.timeout(1e6).onabort = () => {};\n` },
  ),
  row(
    '-warning',
    `process.on('warning', (w) => console.log(w.name, w.message));
const hold = setInterval(() => {}, 1000);
AbortSignal.timeout(2 ** 32 - 1).onabort = () => { console.log('at once'); clearInterval(hold); };
`,
    {},
    ['--no-warnings'],
  ),
  // Unref'd, also with a listener, on what follows it and under an \`await\`-ed one.
  row(
    '-holds-nothing',
    `const say = () => console.log('aborted');
AbortSignal.timeout(300).onabort = say;
AbortSignal.any([AbortSignal.timeout(300)]).addEventListener('abort', say);
require('events').once(AbortSignal.timeout(300), 'abort').then(say);
process.on('exit', (code) => console.log('exit', code));
`,
  ),
  // One per request, nobody left to hear them.
  row(
    '-many',
    `for (let i = 0; i < 100000; i++) AbortSignal.timeout(3600000);
process.on('exit', (code) => console.log('exit', code));
`,
  ),
  row(
    '-consumers',
    `const { once, EventEmitter } = require('events');
const timers = require('timers/promises');
${TOLD}const signal = () => AbortSignal.timeout(50);
const hold = setInterval(() => {}, 1000);
(async () => {
  await told('once', () => once(new EventEmitter(), 'x', { signal: signal() }));
  await told('timers', () => timers.setTimeout(1e5, 0, { signal: signal() }));
  await told('stream', () => require('stream/promises').finished(new (require('stream').PassThrough)(), { signal: signal() }));
  clearInterval(hold);
})();
`,
  ),
  // The isolate has no HTTP server.
  row(
    '-http',
    `const http = require('http');
const { once } = require('events');
${TOLD}const server = http.createServer(() => {}).listen(0, async () => {
  const url = 'http://localhost:' + server.address().port;
  const signal = () => AbortSignal.timeout(50);
  await told('fetch', () => fetch(url, { signal: signal() }));
  await told('fetch any', () => fetch(url, { signal: AbortSignal.any([new AbortController().signal, signal()]) }));
  await told('request', () => fetch(new Request(url, { signal: signal() })));
  await told('http', () => once(http.get(url, { signal: signal() }), 'response'));
  server.closeAllConnections();
  server.close();
});
`,
  ),
  row(
    '-replaced-clock',
    `AbortSignal;
const { setTimeout: real, clearTimeout: stop } = globalThis;
const hold = real(() => console.log('never'), 10000);
const owners = [globalThis, require('timers')];
const names = ['setTimeout', 'clearTimeout', 'setInterval', 'setImmediate'];
const were = owners.map((owner) => names.map((name) => owner[name]));
const { timeout } = AbortSignal;
AbortSignal.timeout = () => 'own';
console.log(AbortSignal.timeout(20));
AbortSignal.timeout = timeout;
for (const owner of owners) for (const name of names) owner[name] = () => console.log('fake', name);
AbortSignal.timeout(20).onabort = () => {
  console.log('aborted');
  stop(hold);
  // The no-COI SDK keeps \`timers\` for the next program.
  owners.forEach((owner, i) => names.forEach((name, j) => { owner[name] = were[i][j]; }));
};
`,
  ),
  row(
    '-context',
    `const als = new (require('async_hooks').AsyncLocalStorage)();
const hold = setInterval(() => {}, 1000);
als.run('made', () => { globalThis.signal = AbortSignal.timeout(20); });
als.run('heard', () => signal.addEventListener('abort', () => {
  console.log(als.getStore());
  Promise.resolve().then(() => console.log('promise', als.getStore()));
  process.nextTick(() => console.log('tick', als.getStore()));
}));
signal.addEventListener('abort', () => { console.log('second'); clearInterval(hold); });
`,
  ),
  // Before the signal's other listeners, as every one of the browser's `EventTarget`s: compat/process.md.
  row(
    '-listener-throws',
    `const hold = setInterval(() => {}, 1000);
process.on('uncaughtException', (e, origin) => { console.log(e.message, origin); clearInterval(hold); });
AbortSignal.timeout(20).addEventListener('abort', () => { throw new Error('first'); });
`,
  ),
  // Its reason is an error to the program's last handlers, as every one with a `stack`.
  row(
    '-uncaught',
    `const hold = setInterval(() => {}, 1000);
const signal = AbortSignal.timeout(20);
let again = false;
process.on('uncaughtException', (e, origin) => {
  console.log(origin, e === signal.reason, e.name, e.code, String(e.stack).split('\\n')[0]);
  if (again) clearInterval(hold);
  else setTimeout(() => { throw signal.reason; });
  again = true;
});
signal.onabort = () => { Promise.reject(signal.reason); };
`,
  ),
  row(
    '-unhandled',
    `setInterval(() => {}, 1000);
const signal = AbortSignal.timeout(20);
signal.onabort = () => { Promise.reject(signal.reason); };
`,
  ),
  // The isolate has no HTTP server.
  row(
    '-unhandled-fetch',
    `const server = require('http').createServer(() => {}).listen(0, () => {
  fetch('http://localhost:' + server.address().port, { signal: AbortSignal.timeout(50) });
});
`,
  ),
];
