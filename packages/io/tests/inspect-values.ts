/**
 * Seeded random values and options for the inspect differential (`inspect-differential.test.ts`):
 * nesting, cycles, accessors, Proxies, symbols, subclasses, tampered prototypes, custom inspect
 * functions, errors with causes and own fields.
 */
export type Random = () => number;

/** mulberry32. */
export function random(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const custom = Symbol.for('nodejs.util.inspect.custom');
const STRINGS = [
  '',
  'a',
  "it's",
  `it's "both"`,
  'it\'s "all" `three`',
  'a\nb',
  'line one\nline two that is quite a bit longer\nthree',
  '\x1b[31mred\x1b[39m',
  '\u0000\u007f\u009f',
  '\ud800 lone',
  '日本語',
  '👩‍👩‍👧 family',
  'x'.repeat(90),
  `${'long word '.repeat(12)}\n${'second '.repeat(14)}`,
  'back\\slash',
  '${x} \' "',
];
const KEYS = [
  'a',
  'b',
  'key',
  'a-b',
  '',
  '1',
  '01',
  '__proto__',
  'constructor',
  'x y',
  'é',
  'name',
];
const NUMBERS = [
  0,
  -0,
  1,
  -1,
  1.5,
  123456789,
  -1234567.891,
  1e21,
  1e-7,
  Number.NaN,
  1 / 0,
  0.1 + 0.2,
];

class Plain {
  x = 1;
}
class Child extends Plain {
  #hidden = 1;
  y = this.#hidden;
}
class Tagged {
  get [Symbol.toStringTag]() {
    return 'Tag';
  }
}
class TagThrows {
  z = 1;
  get [Symbol.toStringTag](): string {
    throw new Error('tag');
  }
}
class MyMap extends Map {}
class MySet extends Set {}
class MyArray extends Array {}
class MyDate extends Date {}
class MyBytes extends Uint8Array {}
class MyError extends Error {}
class NamedError extends RangeError {
  override name = 'Named';
  code = 'E_NAMED';
}
class StaticName {
  static override readonly name = 'other';
  own = 1;
}
const FUNCTIONS = [
  () => 1,
  function named() {},
  async function later() {},
  function* gen() {},
  async function* agen() {},
  class {},
  class Klass {},
  class Sub extends Map {},
  StaticName,
  Plain,
  Math.max,
  Object.defineProperty(() => 0, 'name', { value: 5 }),
];

export interface Values {
  value(): unknown;
  options(): Record<string, unknown> | undefined;
}

export function values(rand: Random): Values {
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)] as T;
  const chance = (p: number): boolean => rand() < p;
  /** Objects already made: a later reference to one makes cycles and repeats. */
  let made: object[] = [];

  const primitive = (): unknown =>
    [
      () => pick(STRINGS),
      () => pick(NUMBERS),
      () => int(1e6),
      () => BigInt(pick([0, 7, -123456789])),
      () => chance(0.5),
      () => undefined,
      () => null,
      () => Symbol(pick(['s', '', "q'q", 'new\nline'])),
      () => Symbol.iterator,
    ][int(9)]?.();

  const props = <T extends object>(target: T, depth: number, count = int(4)): T => {
    for (let i = 0; i < count; i++) {
      const key: PropertyKey = chance(0.15) ? Symbol(pick(['k', 'a\nb'])) : pick(KEYS);
      const enumerable = chance(0.85);
      const kind = int(12);
      const descriptor: PropertyDescriptor = { configurable: true, enumerable };
      if (kind === 0) descriptor.get = () => 'got';
      else if (kind === 1) descriptor.set = () => {};
      else if (kind === 2) {
        const inner = make(depth - 1);
        descriptor.get = () => inner;
        descriptor.set = () => {};
      } else if (kind === 3) {
        const thrown = pick<unknown>([new TypeError('getter'), 'text', undefined]);
        descriptor.get = () => {
          throw thrown;
        };
      } else descriptor.value = make(depth - 1);
      try {
        Object.defineProperty(target, key, descriptor);
      } catch {
        // A fixed key of the target.
      }
    }
    return target;
  };

  const list = (depth: number, max = 9): unknown[] =>
    Array.from({ length: int(max) }, () => make(depth - 1));

  const error = (depth: number): Error => {
    const text = pick(['m', '', 'two\nlines', 'Error', "it's"]);
    const options = chance(0.4) ? { cause: make(depth - 1) } : undefined;
    const e = pick<() => Error>([
      () => new Error(text, options),
      () => new TypeError(text, options),
      () => new MyError(text, options),
      () => new NamedError(text, options),
      () => new AggregateError(list(depth, 4), text, options),
    ])();
    const tamper = int(14);
    if (tamper === 0) e.name = 'Renamed';
    else if (tamper === 1) e.stack = undefined;
    else if (tamper === 2)
      e.stack = pick(['mine', 'Error: m\n    at mine (/a/node_modules/p/x.js:1:2)']);
    else if (tamper === 3) (e as { stack: unknown }).stack = make(0);
    else if (tamper === 4) Object.defineProperty(e, 'message', { get: () => 'accessor' });
    else if (tamper === 5) (e as { name: unknown }).name = make(0);
    else if (tamper === 6) Object.assign(e, { code: 'ENOENT', errno: -2, message: 'later' });
    return chance(0.3) ? props(e, depth) : e;
  };

  const array = (depth: number): unknown[] => {
    const a = chance(0.15) ? MyArray.from(list(depth)) : list(depth, chance(0.2) ? 130 : 9);
    if (chance(0.1)) a.push(a, { up: a });
    if (chance(0.2)) a.length += int(4);
    if (chance(0.2) && a.length > 1) delete a[int(a.length)];
    return chance(0.2) ? props(a, depth) : a;
  };
  const numbers = (): unknown[] => {
    const scale = 10 ** int(7);
    return Array.from({ length: int(140) }, () => (chance(0.02) ? -0 : int(scale)));
  };
  const words = (): unknown[] => Array.from({ length: int(40) }, () => pick(STRINGS).slice(0, 12));

  const bytes = (): object => {
    const T = pick<new (n: number) => ArrayBufferView>([
      Uint8Array,
      Int16Array,
      Float64Array,
      BigInt64Array,
      Uint8ClampedArray,
      MyBytes,
    ]);
    const view = new T(int(chance(0.2) ? 130 : 6)) as Uint8Array;
    if (!(view instanceof BigInt64Array)) for (let i = 0; i < view.length; i++) view[i] = int(300);
    return pick<() => object>([
      () => view,
      () => view.buffer,
      () => new DataView(view.buffer),
      () => new SharedArrayBuffer(int(5)),
    ])();
  };

  const proxy = (depth: number): object => {
    const target = made.length > 0 && chance(0.3) ? pick(made) : (object(depth) as object);
    const boom = () => {
      throw new Error('trap');
    };
    const handler: ProxyHandler<object> = chance(0.5)
      ? {}
      : { get: boom, ownKeys: boom, getOwnPropertyDescriptor: boom, getPrototypeOf: boom };
    if (chance(0.1)) {
      const { proxy: revoked, revoke } = Proxy.revocable(target, handler);
      revoke();
      return revoked;
    }
    return new Proxy(target, handler);
  };

  const hooked = (depth: number): object => {
    const inner = make(depth - 1);
    const result = pick<(...args: never[]) => unknown>([
      () => 'custom text',
      () => 'custom\ntext',
      () => inner,
      (d: number, options: Record<string, unknown>) =>
        `depth ${d} ${Object.keys(options).sort().join()}`,
      (d: number, options: object, inspect: (v: unknown, o: object) => string) =>
        `<${inspect(inner, { ...options, depth: d === null ? null : d - 1 })}>`,
      (_: number, options: { stylize(text: string, style: string): string }) =>
        options.stylize('styled', 'special'),
    ]);
    return chance(0.5)
      ? { [custom]: result }
      : new (class Hooked {
          [custom] = result;
        })();
  };

  /** Prototypes of another kind. Those of an ordinary object hide a Map: a declared row. */
  const tampered = (): object => {
    const none = Object.create(null) as object;
    const plain = [Plain.prototype, { constructor: 'none' }];
    const any = [null, none, Object.create(Map.prototype) as object];
    const base = pick<() => object>([
      () => new Map([[1, 2]]),
      () => new Set(['a']),
      () => new Date(0),
      () => /x/g,
      () => new ArrayBuffer(2),
      () => new Number(1),
      () => new String('abc'),
      () => [1, 2],
      () => new Uint8Array(2),
      () => () => 0,
      () => new Error('m'),
    ])();
    const open = Array.isArray(base) || ArrayBuffer.isView(base) || typeof base === 'function';
    return Object.setPrototypeOf(base, pick(open ? [...any, ...plain] : any)) as object;
  };

  const object = (depth: number): unknown =>
    pick<() => unknown>([
      () => props({}, depth, 1 + int(5)),
      () => props({}, depth, 1 + int(12)),
      () => props(Object.create(null) as object, depth),
      () => array(depth),
      () => array(depth),
      numbers,
      words,
      () => (chance(0.2) ? new MyMap() : new Map(list(depth, 5).map((v) => [make(depth - 1), v]))),
      () => (chance(0.2) ? new MySet([1]) : new Set(list(depth))),
      () => pick(FUNCTIONS),
      () => props(function own() {}, depth),
      () => error(depth),
      bytes,
      () => pick([new Date(0), new Date(Number.NaN), new MyDate(1e12)]),
      () => pick([/a/g, /x\/y/, props(/b/, depth)]),
      () =>
        pick([new Plain(), new Child(), new Tagged(), new TagThrows(), props(new Plain(), depth)]),
      () => Object.create(pick([Plain.prototype, Date.prototype, Error.prototype, { p: 1 }])),
      () => pick([Object(1), Object('text'), Object(true), Object(5n), Object(Symbol('b'))]),
      () => proxy(depth),
      () => hooked(depth),
      tampered,
      () => pick([Math, JSON, Reflect, Intl, Atomics]),
      () => [1][Symbol.iterator](),
      () =>
        ((..._: unknown[]) => {
          // biome-ignore lint/style/noArguments: the value printed.
          return arguments;
        })(1, make(depth - 1)),
    ])();

  const make = (depth: number): unknown => {
    if (depth < 0 || chance(0.3)) return primitive();
    if (made.length > 0 && chance(0.12)) return pick(made);
    const value = object(depth);
    if (typeof value === 'object' && value !== null) made.push(value);
    return value;
  };

  return {
    value() {
      made = [];
      return make(1 + int(4));
    },
    options() {
      if (chance(0.25)) return undefined;
      const options: Record<string, unknown> = {};
      const maybe = (key: string, from: readonly unknown[]): void => {
        if (chance(0.25)) options[key] = pick(from);
      };
      maybe('showHidden', [true, false]);
      maybe('depth', [0, 1, 3, 5, -1, null]);
      maybe('colors', [true, false]);
      maybe('customInspect', [false]);
      maybe('showProxy', [true, 1]);
      maybe('maxArrayLength', [0, 1, 3, 101, null]);
      maybe('maxStringLength', [0, 5, 80, null]);
      maybe('breakLength', [1, 40, 120, Number.POSITIVE_INFINITY]);
      maybe('compact', [true, false, 0, 1, 5]);
      maybe('sorted', [true, (a: string, b: string) => (a < b ? 1 : -1)]);
      maybe('getters', [true, 'get', 'set']);
      maybe('numericSeparator', [true]);
      maybe('extra', ['user option']);
      return options;
    },
  };
}
