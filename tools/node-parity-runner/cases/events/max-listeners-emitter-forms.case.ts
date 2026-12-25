import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

/**
 * node:events messages that print a value: `inspect`'s forms by type, tag, Proxy, altered built-in
 * prototypes and endless chains; a symbol key; intrinsics replaced where Node's inspect reads them live
 * or not (ADR-0663).
 */
const invocations: readonly NodeCliEvalInvocation[] = [
  {
    label: 'unhandled-error-symbol-key',
    nodeArgv: [
      '-e',
      "const E = require('events');\ntry { new E().emit('error', { [Symbol('a')]: 1 }); } catch (e) { console.log(e.message); }\n",
    ],
  },
  {
    label: 'max-listeners-includes-replaced',
    nodeArgv: [
      '-e',
      "const EE = require('events');\nconst e = new EE().setMaxListeners(1);\ne.on('x', () => {});\nprocess.emitWarning = () => {};\nconst saved = Array.prototype.includes;\nArray.prototype.includes = () => { throw new Error('guest includes'); };\nlet out = 'ok';\ntry { e.on('x', () => {}); } catch (x) { out = 'throws ' + x.message; }\nArray.prototype.includes = saved;\nconsole.log(out);\n",
    ],
  },
  {
    label: 'unhandled-error-includes-replaced',
    nodeArgv: [
      '-e',
      "const EE = require('events');\nconst saved = String.prototype.includes;\nString.prototype.includes = () => { throw new Error('guest includes'); };\nlet out;\ntry { new EE().emit('error', 'str'); } catch (e) { out = e.message; }\nString.prototype.includes = saved;\nconsole.log(out);\n",
    ],
  },
  {
    label: 'max-listeners-emitter-forms',
    nodeArgv: [
      '-e',
      "const EE = require('events');\nconst lines = [];\nprocess.emitWarning = (w) => lines.push(/added to (.*?)\\. MaxListeners/s.exec(w.message)[1].split('\\n')[0]);\nconst mix = (o) => {\n  for (const k of Reflect.ownKeys(EE.prototype)) {\n    const d = Object.getOwnPropertyDescriptor(EE.prototype, k);\n    if (k !== 'constructor') Object.defineProperty(o, k, { ...d, configurable: true, enumerable: false });\n  }\n  EE.call(o);\n  return o;\n};\nconst row = (name, f) => {\n  lines.length = 0;\n  let out = 'ok';\n  try {\n    const e = f();\n    e.setMaxListeners(1);\n    e.on('x', () => {});\n    e.on('x', () => {});\n  } catch (x) { out = 'throws ' + x.message; }\n  console.log(name + ':', out, lines.join());\n};\nrow('static name throws', () => new (class A extends EE { static get name() { throw new Error('nm'); } })());\nrow('toStringTag', () => new (class A extends EE { get [Symbol.toStringTag]() { return 'Tag'; } })());\nrow('RegExp', () => mix(/x/));\nrow('Map subclass', () => mix(new (class M2 extends Map {})()));\nrow('Set subclass', () => mix(new (class S2 extends Set {})()));\nrow('Promise subclass', () => mix(new (class P2 extends Promise {})(() => {})));\nrow('Buffer', () => mix(Buffer.from('ab')));\nrow('generator', () => mix((function* () {})()));\nrow('Math', () => mix(Object.create(Math)));\nrow('null-prototype Array', () => mix(Object.setPrototypeOf([1], null)));\nrow('null-prototype Map', () => mix(Object.setPrototypeOf(new Map(), null)));\nrow('null-prototype Date', () => mix(Object.setPrototypeOf(new Date(0), null)));\nrow('null-prototype RegExp', () => mix(Object.setPrototypeOf(/x/, null)));\nrow('null-prototype Error', () => mix(Object.setPrototypeOf(new Error('m'), null)));\nrow('null-prototype function', () => mix(Object.setPrototypeOf(function f() {}, null)));\nrow('RegExp subclass', () => mix(new (class R2 extends RegExp {})('x')));\nrow('Map iterator', () => mix(new Map().entries()));\nrow('Set iterator', () => mix(new Set().values()));\nrow('Array iterator', () => mix([][Symbol.iterator]()));\nrow('JSON', () => mix(Object.create(JSON)));\nrow('Reflect', () => mix(Object.create(Reflect)));\nrow('Atomics', () => mix(Object.create(Atomics)));\nrow('EventTarget', () => mix(new EventTarget()));\nrow('Event', () => mix(new Event('e')));\nrow('name.toString throws', () => new (class A extends EE { static name = { toString() { throw new Error('ts'); } }; })());\nconst cyclic = (target) => { const p = new Proxy(target, { getPrototypeOf: () => p }); return p; };\nconst endless = (target) => new Proxy(target, { getPrototypeOf: () => endless({}) });\nrow('own constructor, a bound function', () => Object.assign(new EE(), { constructor: EE.bind(null) }));\nrow('a bound function as F.prototype.constructor', () => {\n  function F() { EE.call(this); }\n  Object.setPrototypeOf(F.prototype, EE.prototype);\n  F.prototype.constructor = F.bind(null);\n  return new F();\n});\nrow('a bound class as K.prototype.constructor', () => {\n  class K extends EE {}\n  K.prototype.constructor = K.bind();\n  return new K();\n});\nrow('own constructor, another class bound', () => {\n  class K extends EE {}\n  class L extends EE {}\n  return Object.assign(new L(), { constructor: K.bind(null) });\n});\nrow('Proxy, its own prototype', () => cyclic(new (class K extends EE {})()));\nrow('Proxy, its own prototype, own constructor', () => cyclic(Object.assign(new EE(), { constructor: EE })));\nrow('Proxy, an endless chain', () => endless(new (class K extends EE {})()));\nlet traps = 0;\nrow('Proxy, throwing getPrototypeOf', () => new Proxy(new (class K extends EE {})(), { getPrototypeOf() { traps++; throw new Error('t'); } }));\nrow('Proxy, throwing constructor descriptor', () => new Proxy(new (class K extends EE {})(), { getOwnPropertyDescriptor(t, k) { if (k === 'constructor') { traps++; throw new Error('t'); } return Reflect.getOwnPropertyDescriptor(t, k); } }));\nconsole.log('traps', traps);\ntry { new EE().on('x', Object.create(null)); } catch (e) { console.log(e.message.slice(60)); }\n",
    ],
  },
  {
    label: 'max-listeners-well-known-prototypes',
    nodeArgv: [
      '-e',
      "const EE = require('events');\nconst lines = [];\nprocess.emitWarning = (w) => lines.push(/added to (.*?)\\. MaxListeners/s.exec(w.message)[1].split('\\n')[0]);\nconst mix = (o) => {\n  for (const k of Reflect.ownKeys(EE.prototype)) {\n    const d = Object.getOwnPropertyDescriptor(EE.prototype, k);\n    if (k !== 'constructor') Object.defineProperty(o, k, { ...d, configurable: true, enumerable: false });\n  }\n  EE.call(o);\n  return o;\n};\nconst row = (name, f) => {\n  lines.length = 0;\n  let out = 'ok';\n  try {\n    const e = f();\n    e.setMaxListeners(1);\n    e.on('x', () => {});\n    e.on('x', () => {});\n  } catch (x) { out = 'throws ' + x.message; }\n  console.log(name + ':', out, lines.join());\n};\nconst around = (o, k, value, f) => {\n  const d = Object.getOwnPropertyDescriptor(o, k);\n  if (value === undefined) delete o[k];\n  else Object.defineProperty(o, k, { value, configurable: true, writable: true });\n  try { f(); } finally { if (d) Object.defineProperty(o, k, d); else delete o[k]; }\n};\nlet calls = 0;\nconst o1 = mix({}), o2 = mix({}), o3 = mix(new Map());\naround(Object, Symbol.hasInstance, () => { calls++; return false; }, () => row('Object[Symbol.hasInstance] replaced', () => o1));\nconsole.log('calls', calls);\naround(Object.prototype, 'constructor', undefined, () => row('Object.prototype.constructor deleted', () => o2));\naround(Map.prototype, 'constructor', function Guest() {}, () => row('Map.prototype.constructor replaced', () => o3));\n",
    ],
  },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: invocations.length,
  nodeCliEval: { sequential: invocations },
};

export default c;
