import type { ParityCase } from '../../src/types.ts';

/** `error.stack` read inside `Error.prepareStackTrace` is the default text: Vitest finds the file that calls `vi.mock` by it. */
export default {
  code: String.raw`
const vm = require('node:vm');
const hooked = (hook, make = () => new Error('M')) => {
  const before = Error.prepareStackTrace;
  Error.prepareStackTrace = hook;
  try { return make().stack; } finally { Error.prepareStackTrace = before; }
};
globalThis.hooked = hooked;
const top = (text) => String(text).split('\n').slice(0, 2);
const code = '\n  hooked((e) => e.stack, () => new Error("M"))';
for (const columnOffset of [0, -60]) {
  console.log(top(vm.runInThisContext(code, { filename: '/x/this' + columnOffset + '.js', columnOffset })));
  console.log(top(vm.runInContext(code, vm.createContext({ hooked, Error }), { filename: '/x/context' + columnOffset + '.js', columnOffset })));
}
console.log(top(vm.runInThisContext('hooked((e) => e.stack, () => new Error("M"))', { filename: '/x/first.js', columnOffset: -20 })));
// A module's own frames, behind an await the loader rewrites.
const file = (text) => top(text).join().replace(/at .*[/]/, 'at ');
(async () => { await 0; await 0; const text = hooked((e) => e.stack, () => new Error('module')); console.log(file(text), text.includes('rifty-vm')); })();
const named = Object.assign(new TypeError('m'), { name: 'N', code: 'E' });
console.log(top(hooked((e) => e.stack, () => named))[0]);
console.log(top(hooked((e) => e.stack, () => { const o = {}; Error.captureStackTrace(o); return o; }))[0]);
console.log(hooked((e) => { e.stack = 'set'; return e.stack + '!'; }));
console.log(hooked((e) => { e.stack = 'set'; }));
console.log(hooked((e, sites) => [Object.getOwnPropertyNames(e).join(), e.stack === e.stack, sites.length > 0].join()));
console.log(hooked((e) => { Object.defineProperty(e, 'stack', { value: 'own' }); return 'returned'; }));
class HttpError extends Error { constructor(m) { super(); this.message = m; this.name = 'HttpError'; } }
const heads = [() => new HttpError('boom'), () => Object.assign(new Error('a'), { message: 'b' }), () => new DOMException('x', 'AbortError'), () => Object.defineProperty(new Error('x'), 'message', { get() { throw new Error('boom'); } })];
for (const make of heads) console.log(hooked((e) => e.stack.split('\n')[0], make));
const offset = (hook, make) => { globalThis.made = make; globalThis.given = hook; return vm.runInThisContext('hooked(given, () => made())', { filename: '/x/offset.js', columnOffset: -9 }); };
const whole = (text) => [text.split('\n').length > 3, text.includes('/x/offset.js:1:'), text.includes('rifty-vm')].join();
for (const change of [(s) => s.shift(), (s) => s.reverse(), (s) => { s.length = 0; }, (s) => s.splice(0, 2)])
  console.log(whole(offset((e, sites) => { change(sites); return e.stack; }, () => new Error('q'))));
for (const lock of [Object.freeze, Object.seal]) {
  console.log(whole(offset((e) => e.stack, () => lock(new Error('q')))));
  const locked = new Error('q');
  console.log(offset((e) => { lock(e); return 'R'; }, () => locked), locked.stack);
}
const wrapped = new Error('x');
const native = Object.getOwnPropertyDescriptor(wrapped, 'stack').get;
Object.defineProperty(wrapped, 'stack', { get() { return '<' + native.call(this) + '>'; } });
console.log(hooked((e) => e.stack.split('\n')[0], () => wrapped).slice(0, 14));
const mine = new Error('q');
mine.stack = 'mine';
console.log(hooked((e) => e.stack, () => ({ stack: [Error.prepareStackTrace(mine, []), Error.prepareStackTrace(mine)].join() })));
const thrower = new Error('thrower');
console.log(hooked((e) => { e.stack; throw new Error('hook'); }, () => ({ get stack() { try { return thrower.stack; } catch (e) { return e.message; } } })), thrower.stack.split('\n')[0]);
let kept;
const error = new Error('later');
console.log(hooked((e) => { kept = e; return 'returned'; }, () => error), kept.stack, typeof Object.getOwnPropertyDescriptor(error, 'stack').get);
console.log(hooked((e) => e.stack.split('\n')[0], () => Object.freeze(new Error('frozen'))));
console.log(hooked((e) => { throw new RangeError('hook'); }, () => { const e = new Error('x'); return { get stack() { try { return e.stack; } catch (x) { return x.message + typeof Object.getOwnPropertyDescriptor(e, 'stack').get; } } }; }));
// The header is as of the first read in the hook, the hook's own calls as many as Node's.
const inOffset = (hook, make) => String(offset(hook, make)).split('\n')[0];
console.log(inOffset((e) => { e.name += ' [' + e.code + ']'; return e.stack; }, () => Object.assign(new Error('x'), { code: 'E1' })));
console.log(inOffset((e) => { const text = e.stack; e.name = 'Late'; return text === e.stack && text; }, () => new Error('x')));
let copy;
console.log(inOffset((e) => { copy = Object.defineProperty({}, 'stack', Object.getOwnPropertyDescriptor(e, 'stack')); return [copy.stack, Object.create(e).stack === e.stack].join(); }, () => new Error('x')), copy.stack);
const shown = new Error('x');
console.log(inOffset((e) => { Object.defineProperty(e, 'stack', { enumerable: true }); return e.stack; }, () => shown), Object.keys(shown));
let reads = 0;
console.log(inOffset(() => reads, () => Object.defineProperty(new Error('x'), 'name', { get() { reads++; return 'N'; } })), reads);
let calls = 0;
const unread = new Error('unread');
console.log(inOffset((e) => { calls++; throw new Error('no ' + calls); }, () => ({ get stack() { const seen = []; for (let i = 0; i < 2; i++) try { seen.push(unread.stack); } catch (e) { seen.push(e.message); } return seen.join(); } })));
let made = 0;
const byHand = new Error('by hand');
console.log(inOffset(() => 'H' + ++made, () => ({ get stack() { return [Error.prepareStackTrace(byHand, []), byHand.stack].join(); } })));
`,
} satisfies ParityCase;
