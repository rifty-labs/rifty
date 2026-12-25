import type { ParityCase } from '../../src/types.ts';

/**
 * QuickJS engine: the prototype chain and the class name of a value a context returns, as a program (and
 * `util.format('%s')`) reads them. The chain is the context's: `instanceof` a host class is false.
 * Declared: the chain of a `Date`, `RegExp`, typed array or `Error` ends at its own classes (compat
 * modules.md, `backlog/runtime-js/vm-membrane-percent-s-branch`); a context function's `prototype` is
 * the host's own (`backlog/runtime-js/vm-host-new-of-context-function`).
 */
const c: ParityCase = {
  code: `globalThis.__RIFTY_VM_ENGINE = 'quickjs';
const vm = require('node:vm');
const util = require('node:util');
const names = (value) => {
  const chain = [];
  for (let p = Object.getPrototypeOf(value); p !== null; p = Object.getPrototypeOf(p))
    chain.push(Object.hasOwn(p, 'constructor') ? p.constructor.name : '-');
  return chain.join(' > ');
};
for (const src of [
  '[1, 2]', '[]', '({ a: 1 })', 'Object.create(null)', '(function f() {})', '() => 1', 'async () => 1',
  'class K { constructor() { this.x = 1 } }; new K()', 'class L extends Array {}; L.from([1])',
  'class P { m() { return 1 } }; class Q extends P {}; new Q()',
  'new Date(0)', '/a/g', 'new Uint8Array([1, 2])', 'new Float64Array(1)', 'new DataView(new ArrayBuffer(1))',
  'new Error("m")', 'new TypeError("m")',
]) {
  const value = vm.runInNewContext(src);
  const proto = Object.getPrototypeOf(value);
  const own = proto && Object.getOwnPropertyDescriptor(proto, 'constructor');
  console.log(src, '|', names(value), '|', value instanceof Object,
    own && [typeof own.value, own.enumerable, own.writable, own.configurable].join(),
    own && value.constructor === own.value,
    own && value instanceof own.value, /^(new (?!DataView)|\\/)/.test(src) && own.value.prototype === proto);
}
console.log(util.format('%s', vm.runInNewContext('new Date(0)')));
console.log(util.format('%s', vm.runInNewContext('new Error("m")')).split('\\n')[0]);
console.log(util.format('%s', vm.runInNewContext('/a/g')), vm.runInNewContext('({ d: new Date(0), r: /a/, k: new (class K {}) })'));
console.log(vm.runInNewContext('[[1, "a"], [], { a: [{}] }, function f() {}, () => 1]'), 1 instanceof vm.runInNewContext('Object'));
console.log(util.inspect(vm.runInNewContext('new RangeError("m")')).split('\\n')[0]);
for (const src of [
  'new Error("two\\\\nlines")', 'new RangeError()', 'class E extends Error { get name() { return "Own" } }; new E("m")',
  'const e = new Error("m"); e.stack = "mine"; e',
  'const e = new Error("m"); e.stack = ""; e', 'const e = new Error("m"); e.stack = "    at mine"; e',
  'try { JSON.parse("{") } catch (e) { e.name }', 'try { throw new SyntaxError("s") } catch (e) { e }',
  'const f = new Error("m"); f.name = "N"; f.toString()',
]) {
  const error = vm.runInNewContext(src);
  console.log(src, '|', typeof error === 'string' ? error : JSON.stringify(error.stack.split(/\\n +at /)[0]));
}
const ctx = vm.createContext();
const K = vm.runInContext('globalThis.K = class K {}; K', ctx);
const k = vm.runInContext('new K()', ctx);
console.log(K.name, k.constructor === K);
const F = vm.runInNewContext('(function F() {})');
F.prototype.own = () => 'added';
const added = new F().own();
console.log(Object.getOwnPropertyDescriptor(F, 'prototype').value === F.prototype);
F.prototype = { hi: () => 'replaced' };
console.log(added, new F().hi(), new F() instanceof F, Object.keys(F.prototype).join(), Object.freeze(F).prototype.hi());
console.log(typeof Object.freeze(vm.runInNewContext('(function G() {})')).prototype);
const S = vm.runInNewContext('(function S() {})');
const [one, two] = [new S(), new S()];
one.own = 1;
console.log(two.own, Object.keys(one).join(), 'own' in S.prototype);
require('node:util').inherits(S, require('node:events'));
const emitter = new S();
emitter.on('ping', () => console.log('ping'));
console.log(emitter.emit('ping'), emitter instanceof require('node:events'), new S().listenerCount('ping'));
class Base { static made = 0; m() { return this.tag; } get up() { return this.tag + 1; } }
const D = vm.runInNewContext('(function D() {})');
require('node:util').inherits(D, Base);
Base.prototype.late = () => 'late';
const derived = Object.assign(new D(), { tag: 4 });
console.log(derived instanceof Base, derived.m(), derived.up, derived.late(), 'm' in derived);
const [port, other] = vm.runInNewContext(
  'class P { set v(x) { this.w = Number(x) } get v() { return this.w } }; [new P(), new P()]',
);
const watched = new Proxy(port, {});
watched.v = '80';
watched.plain = 1;
console.log(watched.v, port.v, other.v, port.plain, Object.keys(port).join());
class Host { set v(x) { this.w = x; } }
Object.defineProperty(Host.prototype, 'early', { enumerable: true, get() { return this.w.toFixed(1); } });
const G = vm.runInNewContext('(function G() {})');
require('node:util').inherits(G, Host);
const [g1, g2] = [new G(), new G()];
g1.v = 5;
console.log(g1.w, g1.early, g2.w, Object.keys(g1).join());
console.log(Object.keys(vm.runInNewContext('[1]')).join(), Object.keys(vm.runInNewContext('() => 1')).length);
`,
  nodeDeclared: (stdout) =>
    stdout.replaceAll(
      /^(new Date|\/a|new \w+Array|new \w*Error)(.*?\| \w+(?: > TypedArray)?)(?: > Error)? > Object /gm,
      '$1$2 ',
    ),
};

export default c;
