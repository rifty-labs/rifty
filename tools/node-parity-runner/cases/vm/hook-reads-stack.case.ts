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
let kept;
const error = new Error('later');
console.log(hooked((e) => { kept = e; return 'returned'; }, () => error), kept.stack, typeof Object.getOwnPropertyDescriptor(error, 'stack').get);
console.log(hooked((e) => e.stack.split('\n')[0], () => Object.freeze(new Error('frozen'))));
console.log(hooked((e) => { throw new RangeError('hook'); }, () => { const e = new Error('x'); return { get stack() { try { return e.stack; } catch (x) { return x.message + typeof Object.getOwnPropertyDescriptor(e, 'stack').get; } } }; }));
`,
} satisfies ParityCase;
