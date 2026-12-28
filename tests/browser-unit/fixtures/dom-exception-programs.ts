/** A `DOMException` has Node's `stack` and class wherever it is made: `node-file-programs.ts` runs them on every host. */
import type { NodeFileProgram } from './node-file-programs.ts';

const row = (name: string, code: string): NodeFileProgram => ({
  name: `dom-exception-${name}`,
  files: { 'main.js': code },
  argv: ['main.js'],
});
/** Its text and first frame; the maker's own is Node's alone. */
const TOP = `const own = (l) => !l.includes('at new DOMException (node:');
const top = ({ stack }) => typeof stack === 'string' ? stack.split('\\n').filter(own).slice(0, 2).join(' |') : stack;
const say = (name, read) => {
  let seen;
  try { seen = read(); } catch (e) { seen = ['threw', e.name, e.message]; }
  console.log(name, JSON.stringify(seen));
};
const caught = (run) => { try { run(); } catch (e) { return e; } };
`;

export const domExceptionPrograms: readonly NodeFileProgram[] = [
  row(
    'stack',
    `${TOP}const make = () => new DOMException('m', 'AbortError');
class Heir extends DOMException { constructor() { super('m', 'Heir'); } }
class Taken extends DOMException { constructor() { super('m', 'Taken'); Error.captureStackTrace(this, Taken); } }
const about = (e) => {
  const { enumerable, configurable } = Object.getOwnPropertyDescriptor(e, 'stack') ?? {};
  return [top(e), Object.getOwnPropertyNames(e), enumerable, configurable];
};
say('new', () => about(make()));
say('no arguments', () => top(new DOMException()));
say('heir', () => about(new Heir()));
say('heir that takes it', () => about(new Taken()));
say('Reflect.construct', () => { const e = Reflect.construct(DOMException, ['m'], Map); return [top(e), e instanceof Map]; });
const limit = Error.stackTraceLimit;
Error.stackTraceLimit = 0;
say('limit 0', () => about(make()));
Error.stackTraceLimit = 1;
const one = make();
delete Error.stackTraceLimit;
say('no limit', () => about(make()));
Error.stackTraceLimit = limit;
say('limit 1', () => one.stack.split('\\n').length);
let calls = 0;
const hook = Error.prepareStackTrace;
Error.prepareStackTrace = (e, sites) => { calls++; return [e instanceof DOMException, e.name, sites.some((s) => s.getFunctionName() === 'make')]; };
say('hook', () => { const e = make(); const before = calls; return [before, e.stack, calls]; });
Error.prepareStackTrace = hook;
`,
  ),
  row(
    'class',
    `${TOP}const { inspect, types } = require('util');
const mine = new DOMException('m', 'X');
const facts = (e) => [e.name, e instanceof DOMException, e.constructor === DOMException, e instanceof Error, typeof e.stack, Object.prototype.toString.call(e)];
say('new', () => facts(mine));
say('structuredClone', () => facts(caught(() => structuredClone(() => {}))));
say('abort', () => { const c = new AbortController(); c.abort(); return facts(c.signal.reason); });
say('atob', () => facts(caught(() => atob('***'))));
say('measure', () => facts(caught(() => performance.measure('x', 'none'))));
say('clone', () => { const e = structuredClone(mine); return [e.name, e instanceof DOMException, e.constructor === DOMException]; });
say('class', () => [DOMException.name, DOMException.length, types.isProxy(DOMException), DOMException.ABORT_ERR, inspect(mine).split('\\n')[0], typeof DOMException]);
for (const [owner, key] of [[globalThis, 'DOMException'], [DOMException.prototype, 'constructor'], [DOMException, 'prototype']])
  say(key, () => { const { value, ...rest } = Object.getOwnPropertyDescriptor(owner, key); return [value === owner[key], rest]; });
fetch('http://localhost:1', { signal: AbortSignal.abort() }).catch((e) => say('fetch', () => facts(e)));
`,
  ),
  // Node's own second argument.
  row(
    'options',
    `${TOP}const { inspect } = require('util');
const about = (e) => [e.name, e.message, e.code, 'cause' in e, Object.getOwnPropertyDescriptor(e, 'cause'), Object.getOwnPropertyNames(e), top(e)];
class Heir extends DOMException { constructor(options) { super('m', options); } }
const second = {
  both: { name: 'AbortError', cause: 1 }, name: { name: 'N' }, cause: { cause: 'c' }, none: {}, 'no cause': { name: 'N', cause: undefined },
  inherited: Object.create({ name: 'N', cause: 2 }), 'null name': { name: null }, 'symbol name': { name: Symbol('s') }, array: ['x'],
  function: function f() {}, null: null, undefined, number: 5, boxed: new String('AbortError'),
};
for (const [name, value] of Object.entries(second)) {
  say(name, () => about(new DOMException('m', value)));
  say('heir ' + name, () => about(new Heir(value)));
}
say('no message', () => about(new DOMException(undefined, { name: 'N' })));
say('order', () => {
  const seen = [];
  const text = (at) => ({ toString() { seen.push(at); return at; } });
  const e = new DOMException(text('message'), { get name() { seen.push('get name'); return text('name'); }, get cause() { seen.push('cause'); return 1; } });
  return [seen, e.name, e.message];
});
say('has', () => {
  const seen = [];
  new DOMException('m', new Proxy({ name: 'N' }, { has(target, key) { seen.push(key); return key in target; } }));
  return seen;
});
say('inspect', () => inspect(new DOMException('m', { name: 'N', cause: 1 })).split('\\n').slice(-2));
`,
  ),
  // The text of a port's stays Chromium's.
  row(
    'of-a-message',
    `${TOP}const { MessageChannel, markAsUncloneable } = require('worker_threads');
const { port1 } = new MessageChannel();
const tagged = {};
markAsUncloneable(tagged);
const at = ({ name, message, stack }) => [name, message, stack.includes('main.js')];
say('function', () => at(caught(() => port1.postMessage(() => {}))));
say('tagged', () => at(caught(() => structuredClone(tagged))));
port1.close();
`,
  ),
  // Of ports' lists and of streams: rifty's own, by their many ways.
  row(
    'of-a-list',
    `${TOP}const { MessageChannel, markAsUntransferable } = require('worker_threads');
const is = (run) => { const e = caught(run); return [e?.name, e?.constructor === DOMException, typeof e?.stack]; };
const { port1, port2 } = new MessageChannel();
const moved = new MessageChannel().port1;
const buffer = new ArrayBuffer(1);
const marked = new ArrayBuffer(1);
markAsUntransferable(marked);
port1.postMessage(0, [moved]);
say('twice', () => is(() => port1.postMessage(0, [buffer, buffer])));
say('itself', () => is(() => port1.postMessage(0, [port1])));
say('untransferable', () => is(() => port1.postMessage(0, [marked])));
say('not listed', () => is(() => port1.postMessage(port2)));
say('detached', () => is(() => port1.postMessage(0, [moved])));
say('cloned twice', () => is(() => structuredClone(0, { transfer: [buffer, buffer] })));
say('no object of a list', () => is(() => structuredClone(0, { transfer: [{}] })));
const locked = [new ReadableStream(), new WritableStream(), new TransformStream()];
locked[0].getReader(); locked[1].getWriter(); locked[2].readable.getReader();
for (const stream of locked) {
  say(stream.constructor.name, () => is(() => structuredClone(stream, { transfer: [stream] })));
  say('posted', () => is(() => port1.postMessage(stream, [stream])));
}
port1.close();
`,
  ),
  row(
    'of-a-worker',
    `${TOP}const { Worker } = require('worker_threads');
const worker = new Worker('setInterval(() => {}, 1000)', { eval: true });
const buffer = new ArrayBuffer(1);
const is = (run) => { const e = caught(run); return [e?.name, e?.message, e?.constructor === DOMException, typeof e?.stack]; };
say('function', () => is(() => worker.postMessage(() => {})));
say('twice', () => is(() => worker.postMessage(0, [buffer, buffer])));
worker.terminate();
`,
  ),
  // compat/process.md: what stays Chromium's.
  row(
    'left',
    `${TOP}const mine = new DOMException('m', 'X');
say('clone', () => structuredClone(mine).stack === mine.stack);
say('called', () => DOMException('m'));
say('symbol message', () => new DOMException(Symbol('s')));
say('symbol name', () => new DOMException('m', Symbol('s')));
say('inspect', () => require('util').inspect(DOMException).split('\\n')[0]);
`,
  ),
  row(
    'unhandled',
    `Promise.reject(new DOMException('mine', 'X'));
`,
  ),
  row(
    'uncaught',
    `process.on('uncaughtException', (e, origin) => console.log(origin, e.name, e.message, e instanceof DOMException));
Promise.reject(new DOMException('mine', 'X'));
`,
  ),
  row(
    'thrown',
    `const make = () => new DOMException('mine', 'X');
throw make();
`,
  ),
  // The place of its stack is in the heir's constructor.
  row(
    'thrown-heir',
    `class AbortError extends DOMException { constructor(m) { super(m, 'AbortError'); } }
throw new AbortError('mine');
`,
  ),
  row(
    'thrown-at-once',
    `throw new DOMException('mine', 'X');
`,
  ),
];
