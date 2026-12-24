/**
 * Seeded random values and `util.inspect` options, as program text: the same bytes run in Node, in
 * rifty and in `packages/runtime-js/src/repl/inspect-node.test.ts`.
 * `randomInspect(seed, { Buffer, custom, foreign })` → `{ value(), options(), reads }`; `foreign`
 * makes an object of another realm with a custom inspector; `reads` lists the getters and Proxy
 * traps the printing ran, in order. Print with `Error.stackTraceLimit = 0`: a throwing getter shows
 * the frames of inspect itself.
 */
export const RANDOM_INSPECT = String.raw`function randomInspect(start, { Buffer, custom, foreign }) {
  let seed = start;
  const next = (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pick = (list) => list[next(list.length)];
  const list = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const reads = [];
  const WORDS = ['', 'a', 'two words', "it's", '"q" \'\x60', 'line\nbreak\n', '漢字', '👩‍👩‍👧', 'é',
    '\x1b[31mred\x1b[39m', '\ud800', '0', '-1', '__proto__', 'constructor', 'x-y', 'long '.repeat(30)];
  class Foo {}
  class Bar extends Foo { constructor() { super(); this.own = 1; } get late() { return 1; } }
  class List extends Array {}
  class Dict extends Map {}
  const number = () => pick([0, -0, 1, NaN, next(100), next(1e9), -next(1e6) / 7, 1e21, 1e-7, Infinity]);
  const primitive = () => pick([number, number, () => pick(WORDS), () => pick(WORDS), () => true,
    () => null, () => undefined, () => BigInt(next(1e9)) * 10n, () => Symbol(pick(WORDS))])();
  const leaf = () => pick([
    primitive, primitive, primitive,
    () => new Date(pick([0, NaN, next(1e9) * 1000])),
    () => pick([/x/g, /[/\n]/u, Object.assign(/k/, { k: 1 })]),
    () => pick([Foo, Bar, class {}, function named() {}, () => {}, async () => {}, function* gen() {}, Math.max]),
    () => pick([Object(number()), Object(pick(WORDS)), Object(true), Object(1n), Object(Symbol('b'))]),
    () => new (pick([Uint8Array, Int16Array, Float64Array, BigInt64Array]))(next(9)),
    () => pick([new ArrayBuffer(next(60)), new DataView(new ArrayBuffer(4), 1), new Uint8Array(200)]),
    () => Buffer.from(pick(WORDS)),
    () => pick([Math, JSON, Atomics, Object.create(null), new (class {})()]),
    () => pick([new Array(next(200)), new Array(4e9), Array.from({ length: 5000 }, () => number())]),
  ])();
  const getter = (key, make) => {
    const value = make();
    let count = 0;
    return { enumerable: true, configurable: true, get() {
      reads.push(key + ++count);
      if (count > 1 && typeof value === 'symbol') throw new Error('read twice');
      return value;
    } };
  };
  const make = (depth) => {
    if (depth === 0 || next(3) === 0) return leaf();
    const n = pick([0, 1, 3, 6, 7, 16, 30, 101, 130]);
    const few = n % 8;
    const inner = () => make(depth - 1);
    return pick([
      () => list(n, number),
      () => list(n, () => pick(WORDS)),
      () => list(few, inner),
      () => Object.assign(list(few, inner), { length: few + 2, extra: 1 }),
      () => Object.fromEntries(list(few, (i) => [pick(WORDS) + (i % 2 ? i : ''), inner()])),
      () => new Map(list(few, () => [inner(), inner()])),
      () => new Set(list(few, inner)),
      () => Object.assign(new Foo(), { v: inner() }),
      () => Object.assign(new Bar(), { [Symbol(pick(WORDS))]: inner() }),
      () => List.from(list(few, inner)),
      () => new Dict([[inner(), 1]]),
      () => Object.assign(Object.create(pick([null, new Foo(), {}])), { v: inner() }),
      () => ({ [Symbol.toStringTag]: pick(WORDS), v: inner() }),
      () => Object.assign(new RangeError(pick(WORDS), { cause: inner() }), { stack: 'RangeError: s\n    at f (/x/a.js:1:1)', v: inner() }),
      () => Object.assign(new AggregateError([inner()], 'all'), { stack: pick(['AggregateError: all', '', undefined]) }),
      () => { const loop = { v: inner() }; loop.again = [loop, new Map([[loop, new Set([loop])]])]; return loop; },
      () => Object.defineProperties({ a: 1 }, { g: getter('g', inner), h: { enumerable: true, set() {} },
        t: { enumerable: true, get() { throw new TypeError('no'); }, set() {} }, hidden: { value: inner() } }),
      () => ({ [custom]: (levels, options) => { reads.push('custom ' + levels + Object.keys(options).length); return inner(); }, v: 1 }),
      () => ({ [custom](levels, options, inspect) { return 'C<' + inspect(this.v, { ...options, depth: 0 }) + '\n>'; }, v: inner() }),
      () => foreign(pick(WORDS)),
      () => new Proxy(pick([{ v: inner() }, [inner()], function f() {}, new Map([[1, inner()]]), new Foo()]),
        Object.fromEntries(['get', 'has', 'ownKeys', 'getPrototypeOf', 'getOwnPropertyDescriptor'].filter(() => next(2)).map((trap) =>
          [trap, (...args) => { reads.push(trap); return Reflect[trap](...args); }]))),
      () => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); return proxy; },
    ])();
  };
  const maybe = (key, value) => (next(4) === 0 ? { [key]: value } : {});
  const options = () => ({
    ...maybe('colors', true), ...maybe('depth', pick([0, 1, 5, null])), ...maybe('compact', pick([true, false, 1])),
    ...maybe('breakLength', pick([20, 120, Infinity])), ...maybe('sorted', true), ...maybe('maxArrayLength', pick([0, 3, null, 200])),
    ...maybe('maxStringLength', pick([0, 5])), ...maybe('numericSeparator', true), ...maybe('getters', pick([true, 'get', 'set'])),
    ...maybe('showProxy', true), ...pick([{}, {}, { showHidden: true }, { customInspect: false }]),
  });
  return { value: () => make(3), options, reads };
}`;

/** The generator bound to a program's own modules; no lone surrogate, which only a pipe's UTF-8 rewrites. */
export const RANDOM_INSPECT_PROGRAM = `Error.stackTraceLimit = 0;
${RANDOM_INSPECT.replace(String.raw`'\ud800'`, "'\u{10fffd}'")}
const randomOf = (seed) => randomInspect(seed, {
  Buffer: require('node:buffer').Buffer,
  custom: require('node:util').inspect.custom,
  foreign: (word) => ({ word, [Symbol.for('nodejs.util.inspect.custom')]: () => word }),
});
`;
