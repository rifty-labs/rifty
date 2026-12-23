/**
 * rifty's inspect is Node v24.16.0's `lib/internal/util/inspect.js` over JS bindings (ADR-XXXX): each
 * value prints what this Node's own `util.inspect` prints, except the rows declared below (compat
 * process.md `util.inspect`): what only V8 knows.
 */
import nodeUtil from 'node:util';
import { Buffer as RiftyBuffer } from '@riftydev/io';
import { type InspectOptions, format, inspect, proxyIdentity } from '@riftydev/io/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { notePromiseState } from '../builtins/print-promise.ts';

beforeAll(() => void proxyIdentity());

const keyed = <T extends object>(value: T): T => Object.assign(value, { k: 1 });
const throwing = (target: object, trap: string): object =>
  new Proxy(target, {
    [trap]() {
      throw new Error(trap);
    },
  });
const revoked = (): object => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};
const stacked = (error: Error): Error => Object.assign(error, { stack: 'STACK' });
class Sub extends Error {}
class MyMap extends Map<unknown, unknown> {}
class MyArray extends Array<unknown> {}
class MyDate extends Date {}
class Foo {}
class StaticName {
  static get name() {
    return 'dyn';
  }
  readonly field = 1;
}
class NumberName {
  static name = 5;
  readonly field = 1;
}
const nullProto = () => Object.create(null) as object;

/** Value makers by label. */
const VALUES: Readonly<Record<string, (buffer: typeof Buffer) => unknown>> = {
  undefined: () => undefined,
  null: () => null,
  number: () => 1.5,
  'negative zero': () => -0,
  bigint: () => 3n,
  string: () => "a'b",
  symbol: () => Symbol('s'),
  function: () => function app() {},
  'function keyed': () => keyed(function app() {}),
  'class keyed': () => keyed(class A {}),
  'async function keyed': () => keyed(async function f() {}),
  'class static get name': () => StaticName,
  'class static name 5': () => NumberName,
  'function accessor name': () => Object.defineProperty(() => {}, 'name', { get: () => 'dyn' }),
  date: () => new Date(0),
  'date keyed': () => keyed(new Date(0)),
  'date invalid': () => new Date(Number.NaN),
  'date invalid keyed': () => keyed(new Date(Number.NaN)),
  'date subclass keyed': () => keyed(new MyDate(0)),
  'Date.prototype object': () => Object.create(Date.prototype),
  error: () => stacked(new Error('m')),
  'error keyed': () => keyed(stacked(new Error('m'))),
  'error subclass coded': () => Object.assign(stacked(new Sub('m')), { code: 1 }),
  'error numeric stack': () => Object.assign(new Error('m'), { stack: 5 }),
  'error no stack': () => Object.assign(new Error('m'), { stack: undefined }),
  regexp: () => /x/,
  'regexp keyed': () => keyed(/x/),
  array: () => Object.assign([1], { 2: 'a' }),
  'array empty': () => [],
  'array keyed': () => keyed([]),
  'array subclass': () => MyArray.from([1]),
  'array null prototype': () => Object.setPrototypeOf([1], null),
  map: () => new Map([[1, 2]]),
  'map empty': () => new Map(),
  'map keyed': () => keyed(new Map()),
  'map subclass keyed': () => keyed(new MyMap()),
  'map 40': () => new Map(Array.from({ length: 40 }, (_, i) => [i, i])),
  set: () => new Set([1]),
  'set keyed': () => keyed(new Set()),
  'set 40': () => new Set(Array.from({ length: 40 }, (_, i) => i)),
  buffer: (buffer) => buffer.from('ab'),
  'buffer keyed': (buffer) => keyed(buffer.from('ab')),
  uint8array: () => new Uint8Array(2),
  'uint8array empty': () => new Uint8Array(0),
  arraybuffer: () => new ArrayBuffer(2),
  object: () => ({ a: 1 }),
  'object empty': () => ({}),
  'object getter': () => ({
    get g() {
      return 1;
    },
  }),
  'object symbol key': () => ({ [Symbol('a')]: 1 }),
  'object circular': () => {
    const o: Record<string, unknown> = {};
    o.self = o;
    return o;
  },
  'object 40 keys': () => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i])),
  instance: () => keyed(new Foo()),
  'instance empty': () => new Foo(),
  'anonymous instance': () => keyed(new (class {})()),
  'null prototype': nullProto,
  'null prototype keyed': () => keyed(nullProto()),
  'own constructor': () => ({ constructor: Array, x: 1 }),
  'prototype object': () => {
    function Old() {}
    Old.prototype = { constructor: Old, x() {} };
    return Old.prototype;
  },
  'boxed number': () => new Number(5),
  'boxed string': () => new String('ab'),
  weakmap: () => new WeakMap(),
  generator: () => (function* () {})(),
  arguments: () => new Function('return arguments')(1),
  Math: () => Math,
  toStringTag: () => keyed({ [Symbol.toStringTag]: 'Tag' }),
  'proxy object': () => new Proxy({ x: 1 }, {}),
  'proxy empty': () => new Proxy({}, {}),
  'proxy array': () => new Proxy([1], {}),
  'proxy function': () => new Proxy(function f() {}, {}),
  'proxy revoked': revoked,
  ...Object.fromEntries(
    ['getPrototypeOf', 'getOwnPropertyDescriptor', 'ownKeys', 'get'].flatMap((trap) => [
      [`proxy throwing ${trap}`, () => throwing({ a: 1 }, trap)],
      [`proxy array throwing ${trap}`, () => throwing([1], trap)],
      [`proxy function throwing ${trap}`, () => throwing(function f() {}, trap)],
      [`proxy Map throwing ${trap}`, () => throwing(new Map(), trap)],
    ]),
  ),
};

const text = (run: () => string): string => {
  try {
    return run();
  } catch (error) {
    return `throws ${(error as Error).message}`;
  }
};
const OPTIONS: readonly (InspectOptions | undefined)[] = [
  undefined,
  { depth: -1 },
  { depth: 0 },
  { depth: null, colors: true },
  { showProxy: true },
  { compact: false, sorted: true, getters: true },
  { customInspect: false, maxArrayLength: 3, breakLength: 30 },
];

describe('inspect prints what Node prints', () => {
  it.each(Object.entries(VALUES))('%s', (_label, make) => {
    for (const options of OPTIONS)
      for (const wrap of [(v: unknown) => v, (v: unknown) => ({ v })]) {
        const ours = text(() =>
          inspect(wrap(make(RiftyBuffer as unknown as typeof Buffer)), options),
        );
        expect(ours).toBe(text(() => nodeUtil.inspect(wrap(make(Buffer)), options as object)));
      }
  });

  it('declared: a promise state, an iterator’s and a weak collection’s items are V8’s alone', async () => {
    const promise = Promise.resolve(1);
    const map = new Map([[1, 2]]);
    expect(inspect([promise, map.entries(), new Set([1]).values()])).toBe(
      '[\n  Promise { <state unknown> },\n  [Map Iterator] { <items unknown> },\n  [Set Iterator] { <items unknown> }\n]',
    );
    expect(inspect(new WeakSet([map]), { showHidden: true })).toBe('WeakSet { <items unknown> }');
    // Told by the runtime (`node -p`, a rejection it reports): Node's text.
    await notePromiseState(promise);
    const rejected = Promise.reject(new Error('no'));
    await notePromiseState(rejected).then(() => rejected.catch(() => {}));
    const pending = new Promise(() => {});
    await notePromiseState(pending);
    for (const each of [promise, rejected, pending, { a: [promise] }])
      expect(inspect(each)).toBe(nodeUtil.inspect(each));
  });

  it('random values, seeded', () => {
    const { value, options } = random(20_261_224);
    for (let i = 0; i < 4000; i++) {
      const [make, opts] = [value(), options()];
      expect(inspect(make, opts)).toBe(nodeUtil.inspect(make, opts as object));
      const args = ['%s %o %O %d %i %f %j %%', make, make, make, make, make, make, i, make];
      expect(text(() => format(...args))).toBe(text(() => nodeUtil.format(...args)));
    }
  });
});

/** Numbers, strings, plain and class objects, Map, Set, arrays of them; options as the console's. */
function random(start: number) {
  let seed = start;
  const next = (n: number): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pick = <T>(list: readonly T[]): T => list[next(list.length)] as T;
  const list = <T>(n: number, make: (i: number) => T): T[] =>
    Array.from({ length: n }, (_, i) => make(i));
  const WORDS = [
    '',
    'a',
    'two words',
    "it's",
    '"q" \'`',
    'line\nbreak\n',
    '漢字',
    '👩‍👩‍👧',
    'é',
    '\x1b[31mred\x1b[39m',
    '\ud800',
    '0',
    '-1',
    '__proto__',
    'x-y',
    'long '.repeat(30),
  ];
  const number = () =>
    pick([0, -0, 1, Number.NaN, next(100), next(1e9), -next(1e6) / 7, 1e21, 1e-7]);
  const primitive = (): unknown =>
    pick<() => unknown>([
      number,
      number,
      () => pick(WORDS),
      () => pick(WORDS),
      () => true,
      () => null,
      () => undefined,
      () => BigInt(next(1e9)) * 10n,
      () => Symbol(pick(WORDS)),
    ])();
  const make = (depth: number): unknown => {
    if (depth === 0 || next(3) === 0) return primitive();
    const n = pick([0, 1, 3, 6, 7, 16, 30, 101, 130]);
    const few = n % 8;
    return pick<() => unknown>([
      () => list(n, number),
      () => list(n, () => pick(WORDS)),
      () => list(few, () => make(depth - 1)),
      () =>
        Object.assign(
          list(few, () => make(depth - 1)),
          { length: few + 2, extra: 1 },
        ),
      () => Object.fromEntries(list(few, (i) => [pick(WORDS) + (i % 2 ? i : ''), make(depth - 1)])),
      () => new Map(list(few, () => [make(depth - 1), make(depth - 1)])),
      () => new Set(list(few, () => make(depth - 1))),
      () => Object.assign(new Foo(), { v: make(depth - 1) }),
      () => stacked(new RangeError(pick(WORDS), { cause: make(depth - 1) })),
      () => {
        const loop: Record<string, unknown> = { v: make(depth - 1) };
        loop.again = [loop];
        return loop;
      },
    ])();
  };
  const maybe = <T>(value: T): T | undefined => (next(4) === 0 ? value : undefined);
  const options = (): InspectOptions =>
    Object.fromEntries(
      Object.entries({
        colors: maybe(true),
        depth: maybe(pick([0, 1, 5, null])),
        compact: maybe(pick([true, false, 1])),
        breakLength: maybe(pick([20, 120, Number.POSITIVE_INFINITY])),
        sorted: maybe(true),
        maxArrayLength: maybe(pick([0, 3, null])),
        maxStringLength: maybe(pick([0, 5])),
        numericSeparator: maybe(true),
      }).filter(([, value]) => value !== undefined),
    );
  return { value: () => make(3), options };
}
