/**
 * A typed array longer than the dense limit (2^16 elements) is never asked for its string keys: V8
 * lists them only with one string per index. Enumerators are counted from before `inspect.ts` loads
 * (its load-time captures included); what no counter sees is held by `inspect-typed-array-cost.test.ts`.
 */
import { inspect as nodeInspect } from 'node:util';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const spy = vi.hoisted(() => {
  const state = {
    watched: new Set<unknown>(),
    calls: [] as string[],
    restore: [] as (() => void)[],
  };
  const wrap = (holder: object, name: string) => {
    const bag = holder as Record<string, (...args: unknown[]) => unknown>;
    const real = bag[name] as (...args: unknown[]) => unknown;
    bag[name] = function (this: unknown, ...args: unknown[]) {
      if (args.some((a) => state.watched.has(a))) state.calls.push(name);
      return Reflect.apply(real, this, args);
    };
    state.restore.push(() => {
      bag[name] = real;
    });
  };
  for (const name of [
    'keys',
    'values',
    'entries',
    'getOwnPropertyNames',
    'getOwnPropertyDescriptors',
    'assign',
  ])
    wrap(Object, name);
  wrap(Reflect, 'ownKeys');
  wrap(JSON, 'stringify');
  return state;
});

const { Buffer } = await import('@riftydev/io');
const { inspect } = await import('./inspect.ts');
const { format } = await import('@riftydev/io/internal');

afterAll(() => {
  for (const restore of spy.restore) restore();
});
beforeEach(() => {
  spy.watched.clear();
  spy.calls.length = 0;
});

const LIMIT = 2 ** 16;
const watch = <T>(value: T): T => {
  spy.watched.add(value);
  return value;
};

type Kind = readonly [name: string, make: (length: number) => ArrayBufferView];
const globals = globalThis as unknown as Record<string, new (length: number) => ArrayBufferView>;
const KINDS: Kind[] = [
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float16Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
]
  .filter((name) => name in globals)
  .map((name) => [
    name,
    (length) => new (globals[name] as new (length: number) => ArrayBufferView)(length),
  ]);

const bufferLine = (length: number): string => nodeInspect(globalThis.Buffer.alloc(length));

describe('longer than the limit: no string key is read', () => {
  it.each(KINDS)('%s: every position', (_, make) => {
    for (const length of [LIMIT + 1, 2 ** 20]) {
      const value = watch(make(length));
      for (const each of [
        value,
        { v: value },
        [value],
        new Map([['k', value]]),
        new Map([[value, 1]]),
        new Set([value]),
        { a: { b: value } },
      ]) {
        const line = nodeInspect(each);
        spy.calls.length = 0;
        expect(inspect(each)).toBe(line);
        expect(format(each)).toBe(line);
      }
      expect(inspect(value, { customInspect: false, getters: true })).toBe(nodeInspect(value));
      expect(spy.calls).toEqual([]);
    }
  });

  it('Buffer: every position, Node’s hex', () => {
    for (const length of [LIMIT + 1, 2 ** 20]) {
      const value = watch(Buffer.alloc(length));
      const host = globalThis.Buffer.alloc(length);
      const holders = [
        (v: unknown) => v,
        (v: unknown) => ({ v }),
        (v: unknown) => [v],
        (v: unknown) => new Map([['k', v]]),
        (v: unknown) => ({ a: { b: v } }),
      ];
      for (const hold of holders) {
        expect(inspect(hold(value))).toBe(nodeInspect(hold(host)));
        expect(format(hold(value))).toBe(nodeInspect(hold(host)));
      }
    }
    expect(spy.calls).toEqual([]);
  });

  it('another realm’s, a subclass’s, and one whose own or inherited `length` lies: as Node', () => {
    class Sub extends Uint8Array {
      override get length(): never {
        throw new Error('length read');
      }
    }
    const lying = Object.defineProperty(new Uint8Array(LIMIT + 1), 'length', { value: 2 });
    const buffer = Object.defineProperty(Buffer.alloc(LIMIT + 1), 'length', { value: 2 });
    const foreign = runInNewContext(`new Uint8Array(${LIMIT + 1})`) as Uint8Array;
    expect(() => nodeInspect(new Sub(LIMIT + 1))).toThrow('length read');
    expect(() => inspect(watch(new Sub(LIMIT + 1)))).toThrow('length read');
    for (const value of [lying, foreign]) {
      const line = nodeInspect(value);
      expect(inspect(watch(value))).toBe(line);
    }
    expect(inspect(watch(buffer))).toBe('<Buffer 00 00>');
    expect(spy.calls).toEqual([]);
  });

  it('a guest’s replaced `%TypedArray%.prototype` `@@toStringTag` changes no key listing', () => {
    const proto = Object.getPrototypeOf(Uint8Array.prototype) as object;
    const saved = [Symbol.toStringTag].map(
      (key) => [key, Object.getOwnPropertyDescriptor(proto, key) as PropertyDescriptor] as const,
    );
    const value = watch(new Uint8Array(LIMIT + 1));
    let text = '';
    try {
      for (const [key] of saved)
        Object.defineProperty(proto, key, { configurable: true, get: () => undefined });
      text = inspect(value);
    } finally {
      for (const [key, d] of saved) Object.defineProperty(proto, key, d);
    }
    expect(text).toBe(nodeInspect(value));
    expect(spy.calls).toEqual([]);
  });

  // Declared: compat process.md / isolate-host.md, `backlog/runtime-js/inspect-long-typed-array-extra-keys`.
  it('declared: own extra string keys are not printed (Node prints them)', () => {
    const buffer = Object.assign(Buffer.alloc(LIMIT + 1), { foo: 1 });
    const array = Object.assign(new Uint8Array(LIMIT + 1), { foo: 1 });
    const host = Object.assign(globalThis.Buffer.alloc(LIMIT + 1), { foo: 1 });
    spy.calls.length = 0;
    expect(inspect(watch(buffer))).toBe(bufferLine(LIMIT + 1));
    expect(inspect(watch(array))).toBe(nodeInspect(new Uint8Array(LIMIT + 1)));
    expect(nodeInspect(array)).toContain('more items,\n  foo: 1\n]');
    expect(nodeInspect(host)).toBe(bufferLine(LIMIT + 1).replace(/>$/u, ', foo: 1>'));
  });
});

describe('at and below the limit: own extra keys print', () => {
  it.each([1, 3, 1000, LIMIT - 1, LIMIT])('a Buffer of %i: Node’s line', (length) => {
    for (const extras of [{ foo: 1 }, { foo: 1, bar: 'b' }])
      expect(inspect(Object.assign(Buffer.alloc(length), extras))).toBe(
        nodeInspect(Object.assign(globalThis.Buffer.alloc(length), extras)),
      );
  });

  it.each(KINDS)('%s: Node’s text', (_, make) => {
    for (const length of [0, 2, 1000, LIMIT]) {
      const value = Object.assign(make(length), { foo: 1 });
      expect(inspect(value)).toBe(nodeInspect(value));
      expect(inspect(make(length))).toBe(nodeInspect(make(length)));
    }
  });
});

describe('other views and buffers: Node’s text', () => {
  const resizable = (length: number, max: number): ArrayBuffer =>
    Reflect.construct(ArrayBuffer, [length, { maxByteLength: max }]) as ArrayBuffer;
  const resize = (buffer: ArrayBuffer, length: number): void =>
    (buffer as unknown as { resize(n: number): void }).resize(length);
  const same = (value: unknown): void => expect(inspect(value)).toBe(nodeInspect(value));

  it('DataView, ArrayBuffer, SharedArrayBuffer of 2^20 bytes', () => {
    same(new DataView(new ArrayBuffer(2 ** 20)));
    same(new ArrayBuffer(2 ** 20));
    same(new SharedArrayBuffer(2 ** 20));
    same({ view: Object.assign(new DataView(new ArrayBuffer(2 ** 20)), { foo: 1 }) });
  });

  it('a detached, an out-of-bounds and a length-tracking view, one of shared memory', () => {
    const detached = Object.assign(new Uint8Array(LIMIT + 1), { foo: 1 });
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    same(detached);
    same(detached.buffer);
    const buffer = resizable(LIMIT, LIMIT + 1);
    const fixed = Object.assign(new Uint8Array(buffer, 0, LIMIT), { foo: 1 });
    const tracking = Object.assign(new Uint8Array(buffer), { foo: 1 });
    same(tracking);
    resize(buffer, 2);
    same(fixed);
    same(tracking);
    same(Object.assign(new Uint8Array(new SharedArrayBuffer(1)), { foo: 1 }));
  });
});
