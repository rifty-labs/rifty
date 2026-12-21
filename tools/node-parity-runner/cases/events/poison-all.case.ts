/**
 * Unit E (ADR-0580), node-cli-eval and isolate only. First poison everything, then spare
 * Node's live reads. The capture row reads the synchronous error from the poisoned `then`
 * before restore. Hold both promises without handling them (laverdet/isolated-vm#589).
 * Print every delivery in order, including extras. A timer can beat the reports (#789).
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const program = `// The MaxListeners warning is not driven: its text is \`inspect\`'s, and Node's internal inspect
// reads intrinsics live (\`ctx.seen.includes\`, a symbol getter, …) where rifty's events names
// the emitter itself (\`emitterName\`, ADR-0580); that path is \`events/inspect-intrinsics-replaced\`'s.
// Nor is an unhandled non-Error: its text is \`inspect\`'s too (rifty's reads live; declared).
// Every own method and accessor of every ECMAScript constructor, its prototype and namespace
// (enumerated by reflection), and every writable such global, replaced with a throwing one after
// load; the whole node:events surface then driven, each first lazy access included. Results are
// kept in a captured array and printed after everything is restored.
const EE = require('events');
const { apply, ownKeys, getOwnPropertyDescriptor: gopd, defineProperty: dp } = Reflect;
const log = console.log;
const out = [];
let n = 0;
const push = (line) => { out[n++] = line; };
const NAMES = ['Object', 'Function', 'Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Promise',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Error', 'TypeError', 'RangeError',
  'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'RegExp', 'Date', 'ArrayBuffer',
  'SharedArrayBuffer', 'DataView', 'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array',
  'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Uint8ClampedArray',
  'Reflect', 'JSON', 'Math', 'Atomics', 'Proxy'];
const TypedArray = Object.getPrototypeOf(Uint8Array);
const targets = [];
for (const name of NAMES) {
  const v = globalThis[name];
  if (v === undefined) continue;
  targets.push(v);
  if (typeof v === 'function' && v.prototype) targets.push(v.prototype);
}
targets.push(TypedArray, TypedArray.prototype, Object.getPrototypeOf(function* () {}).prototype,
  Object.getPrototypeOf(async function () {}), Object.getPrototypeOf([][Symbol.iterator]()),
  Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())),
  Object.getPrototypeOf(Object.getPrototypeOf((async function* () {}).prototype)));
const saved = [];
const TE = TypeError;
const Err = Error;
const thrower = (label) => function () { throw new TE('poisoned ' + label); };
const poison = (spare) => {
  for (let t = 0; t < targets.length; t++) {
    const target = targets[t];
    const keys = ownKeys(target);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (key === 'prototype' || key === 'constructor' || key === 'length' || key === 'name') continue;
      const d = gopd(target, key);
      if (!d.configurable) continue;
      if (spare && ((target === Function.prototype && (key === 'call' || key === 'apply' || key === 'bind')) || (target === Array.prototype && (key === 'push' || key === 'pop' || key === 'shift' || key === 'unshift')))) continue;
      const label = typeof key === 'symbol' ? 'symbol' : key;
      if (typeof d.value === 'function') { saved[saved.length] = [target, key, d]; dp(target, key, { value: thrower(label), writable: true, configurable: true }); }
      else if (d.get || d.set) { saved[saved.length] = [target, key, d]; dp(target, key, { get: thrower('get ' + label), set: thrower('set ' + label), configurable: true }); }
    }
  }
  for (let i = 0; i < NAMES.length; i++) {
    const d = gopd(globalThis, NAMES[i]);
    if (d && d.writable && d.configurable) { saved[saved.length] = [globalThis, NAMES[i], d]; dp(globalThis, NAMES[i], { value: thrower(NAMES[i]), writable: true, configurable: true }); }
  }
};
const restore = () => { for (let i = saved.length - 1; i >= 0; i--) dp(saved[i][0], saved[i][1], saved[i][2]); };
const row = (name, f) => { try { push(\`\${name}: \${f()}\`); } catch (e) { push(\`\${name}: throws \${e && e.message}\`); } };
process.removeAllListeners('warning');
const warnings = [];
let firstRejection = true;
process.on('warning', (x) => {
  if (firstRejection) warnings[warnings.length] = x.name;
  else log('warning', x.name);
});
process.on('unhandledRejection', (r) => {
  const message = r && r.message;
  if (firstRejection) {
    firstRejection = false;
    log('warnings', warnings.join(','));
    process.stdout.write('unhandled rejections ' + message);
  } else {
    log(',' + message);
  }
});
const held = globalThis.held = [];
const hold = (p) => (held[held.length] = p);
const et = new EventTarget();
const ac = new AbortController();
const drive = (label) => {
row(label + ' new + on + emit', () => { const e = new EE(); let c = 0; e.on('x', () => { c++; }); e.on('x', () => { c++; }); e.emit('x', 1); return c; });
row(label + ' once + removeListener', () => { const e = new EE(); const f = () => {}; e.once('y', f); e.removeListener('y', f); return e.listenerCount('y'); });
row(label + ' EventEmitterAsyncResource', () => { const R = EE.EventEmitterAsyncResource; const r = new R({ name: 'r' }); return typeof r.emit; });
row(label + ' addAbortListener', () => typeof EE.addAbortListener(ac.signal, () => {}));
row(label + ' setMaxListeners(n, EventTarget)', () => { EE.setMaxListeners(3, et); return EE.getMaxListeners(et); });
row(label + ' getEventListeners', () => EE.getEventListeners(new EE().on('z', () => {}), 'z').length);
row(label + ' events.on', () => typeof EE.on(new EE(), 'q').next);
row(label + ' events.once', () => typeof hold(EE.once(new EE(), 'q')).then);
row(label + ' unhandled error', () => { new EE().emit('error', new Err('boom')); });
row(label + ' captured rejection', () => {
  const e = new EE({ captureRejections: true });
  let got = 'none';
  e.on('error', (err) => { got = err.message; });
  const reject = async () => { throw new Err('r'); };
  e.on('c', () => hold(reject()));
  e.emit('c');
  return got;
});
row(label + ' invalid listener', () => { new EE().on('x', 1); });
};
poison(false);
drive('all:');
restore();
saved.length = 0;
poison(true);
drive('but Node’s live reads:');
restore();
for (let i = 0; i < n; i++) log(out[i]);
`;

const invocations: readonly NodeCliEvalInvocation[] = [
  { label: 'poison-all', nodeArgv: ['-e', program] },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: invocations.length,
  nodeCliEval: { sequential: invocations },
};

export default c;
