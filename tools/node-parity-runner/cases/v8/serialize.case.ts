import type { ParityCase } from '../../src/types.ts';

// V8's bytes from `serialize`, their reading back, and every refusal's words.
const c: ParityCase = {
  code: `
const v8 = require('node:v8');
const { Buffer } = require('node:buffer');
const text = (value, seen = []) => {
  if (Object.is(value, -0)) return '-0';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return value + 'n';
  if (value === null || typeof value !== 'object') return String(value);
  if (seen.includes(value)) return '^' + seen.indexOf(value);
  seen.push(value);
  const name = Buffer.isBuffer(value) ? 'Buffer' : Object.getPrototypeOf(value).constructor.name;
  const own = () => Reflect.ownKeys(value).map((key) => {
    const d = Object.getOwnPropertyDescriptor(value, key);
    return (d.enumerable ? '' : '~') + String(key) + ':' + text(value[key], seen);
  }).join(' ');
  if (value instanceof Map) return 'Map' + text([...value], seen);
  if (value instanceof Set) return 'Set' + text([...value], seen);
  if (value instanceof ArrayBuffer) return name + value.maxByteLength + '<' + Buffer.from(value).toString('hex') + '>';
  if (ArrayBuffer.isView(value)) return name + '<' + Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') + '>';
  if (value instanceof Error) return [name, value.message, value.stack, Object.keys(value), 'cause' in value ? text(value.cause, seen) : ''].join('|');
  if (value instanceof Date) return 'Date ' + value.getTime();
  if (/^(Number|String|Boolean|BigInt)$/.test(name)) return name + '(' + value.valueOf() + ')';
  if (name === 'RegExp') return String(value) + value.lastIndex;
  return name + '{' + own() + '}';
};
const hex = (label, value) => {
  let bytes;
  try { bytes = v8.serialize(value); }
  catch (e) { console.log(label, 'refused', e.name, e.code, e.message); return; }
  console.log(label, bytes.toString('hex'));
  console.log(text(v8.deserialize(bytes)));
};
hex('primitives', [undefined, null, true, false, 0, -0, 1, -1, 2147483647, -2147483648, 2147483648, 1.5, NaN, Infinity, 'x']);
hex('integers', [1, 2, 300]); hex('doubles', [1.5, 2, -3]);
hex('bigints', [0n, 1n, -1n, 2n ** 64n, -(2n ** 200n) + 7n]);
hex('strings', ['', 'ascii', 'caf\\u00e9', '\\u0431\\u0443\\u043a\\u0432\\u044b', '\\ud83d\\ude00', '\\0', 'a'.repeat(200), '\\u044f'.repeat(100)]);
hex('objects', { a: 1, 2: 'two', '-1': 'neg', b: { c: [] }, [Symbol('s')]: 1, u: undefined, __proto__: { hidden: 1 } });
hex('big index', { 4294967294: 1, 4294967295: 2, 3000000000: 3 });
hex('sparse', [1, , 3]); hex('all holes', new Array(4)); hex('empty', []);
hex('array with names', Object.assign([1, 'b'], { name: 'n' }));
hex('map', new Map([['k', { v: 1 }], [{ o: 1 }, 'x']])); hex('set', new Set([1, 'two', [3]]));
hex('dates', [new Date(0), new Date(NaN), new Date(1700000000000)]);
const tag = Symbol.toStringTag;
for (const name of ['Date', 'Map', 'Set', 'RegExp', 'ArrayBuffer']) {
  hex('spoof ' + name, [{ [tag]: name, id: 1 }, { __proto__: { [tag]: name }, id: 2 }]);
}
hex('disguised weak map', Object.defineProperty(new WeakMap(), tag, { value: 'Map' }));
hex('non-string tag', Object.defineProperty(new Map([[1, 2]]), tag, { value: 3 }));
class Stamp extends Date { getTime() { throw new Error('guest getTime'); } }
class Index extends Map { get size() { throw new Error('guest size'); } }
class Group extends Set { forEach() { throw new Error('guest forEach'); } }
const stamp = new Stamp(42), index = new Index(), group = new Group();
index.set(stamp, group); group.add(index); group.add(group);
hex('subclass cycle', [stamp, index, group, stamp]);
const types = require('node:util/types');
const original = types.isMap;
try {
  types.isMap = () => { throw new Error('guest isMap'); };
  hex('captured map check', [index, { [tag]: 'Map', id: 3 }]);
} finally { types.isMap = original; }
Object.defineProperty(Stamp.prototype, tag, { value: 'Map' });
Object.defineProperty(index, tag, { value: 'Set' });
Object.defineProperty(group, tag, { value: 'Object' });
hex('disguised cycle', [stamp, index, group, stamp]);
let reads = 0;
const trap = { get() { reads++; throw new Error('read tag'); } };
hex('own accessor', Object.defineProperty({ x: 1 }, tag, trap));
hex('inherited accessor', Object.create(Object.defineProperty({}, tag, trap)));
hex('date accessor', Object.defineProperty(new Date(3), tag, trap));
class Bytes extends Uint8Array { get [tag]() { reads++; return 'Uint8Array'; } }
const bytes = new Bytes([1, 2]);
hex('delegate tag', [bytes, bytes]);
console.log('tag reads', reads);
hex('regexps', [/a+/gimsuy, /[x]/v, /q/d, new RegExp('')]);
hex('boxed', [Object(true), Object(false), Object(5), Object('str'), Object(9n)]);
const shared = { s: 1 }; const loop = { shared, again: shared }; loop.self = loop;
hex('references', loop);
hex('null prototype', Object.assign(Object.create(null), { z: 1 }));
class Point { constructor() { this.x = 1; } get y() { return 2; } }
hex('class instance', new Point()); hex('empty instances', [new (class Empty {})(), new (class { #hidden = 1; })()]);
hex('hidden element', Object.defineProperty([1, 2], 1, { enumerable: false }));
hex('getter', { get g() { return 'read'; } });
hex('deleting getter', { get first() { delete this.second; return 1; }, second: 2 });
hex('buffer', Buffer.from('hello'));
hex('views', [new Uint8Array([1, 2, 3]), new Uint8ClampedArray([255]), new Int8Array([-1]), new Uint16Array([1, 65535]), new Int16Array([-2]),
  new Uint32Array([1]), new Int32Array([-5]), new Float32Array([1.5]), new Float64Array([Math.PI]), new BigInt64Array([-9n]), new BigUint64Array([9n]), new DataView(new ArrayBuffer(3), 1)]);
hex('window', new Uint8Array(new Uint8Array([9, 8, 7, 6]).buffer, 1, 2));
hex('array buffer', new Uint8Array([1, 2]).buffer);
hex('resizable', new ArrayBuffer(2, { maxByteLength: 8 }));
for (const E of [Error, TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError]) {
  const e = new E('boom'); e.stack = 'STACK'; hex(E.name, e);
}
const cause = new Error('outer', { cause: { why: 1 } }); cause.stack = 'S'; cause.extra = 1; hex('cause', cause);
const named = new Error('m'); named.name = 'Custom'; named.stack = undefined; hex('named', named);
const detached = new ArrayBuffer(4); structuredClone(detached, { transfer: [detached] });
for (const [label, value] of Object.entries({
  fn: function f() {}, arrow: () => 1, symbol: Symbol('no'), boxedSymbol: Object(Symbol('b')), nested: { deep: [() => 2] },
  promise: Promise.resolve(1), weakmap: new WeakMap(), weakset: new WeakSet(), weakref: new WeakRef({}), proxy: new Proxy({}, {}),
  args: (function () { return arguments; })(1), gen: (function* g() {})(), iterator: new Map().entries(), arrayIterator: [][Symbol.iterator](),
  detached, klass: class K {},
  // The isolate host's corpus also runs without the global.
  ...(typeof SharedArrayBuffer === 'function' && { sab: new SharedArrayBuffer(1) }),
})) hex(label, value);
hex('throwing getter', { get g() { throw new RangeError('from guest'); } });
`,
};

export default c;
