import type { ParityCase } from '../../src/types.ts';

/** A program that replaced or deleted the intrinsics a formatter would reach for still prints as Node. */
const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const util = require('node:util');
    class Item { constructor() { this.id = 1; this.tags = ['a', 'b']; } }
    const wide = { name: 'x'.repeat(40), list: Array.from({ length: 40 }, (_, i) => i), item: new Item() };
    const values = [
      wide, [1, , 'a\\nb'], new Map([[{ k: 1 }, new Set([1])]]), new Date(0), /a/g, Symbol('s'), 10n, null,
      new Uint8Array(3), Object.create(null), new Proxy({ a: 1 }, {}), () => 1, class K {}, Buffer.from('hi'),
      Object.assign(new RangeError('m'), { stack: 'RangeError: m', code: 'E' }), [[[[1]]]],
    ];
    const calls = [];
    const saved = [];
    for (const target of [
      Array.prototype, String.prototype, RegExp.prototype, Map.prototype, Set.prototype, Number.prototype,
      Date.prototype, Function.prototype, Error.prototype, WeakMap.prototype, Object.getPrototypeOf(Uint8Array.prototype),
      Object.getPrototypeOf([][Symbol.iterator]()), Object, Reflect, JSON, Math, Array, Number, String,
    ]) {
      for (const key of Reflect.ownKeys(target)) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (typeof descriptor.value === 'function' && descriptor.configurable && key !== 'constructor')
          saved.push([target, key, descriptor]);
      }
    }
    const define = Object.defineProperty;
    const run = (print) => {
      const out = [];
      const count = saved.length;
      for (let i = 0; i < count; i++)
        define(saved[i][0], saved[i][1], { value() { calls[0] = saved[i][1]; throw 'replaced'; }, configurable: true, writable: true });
      try {
        for (let i = 0; i < values.length; i++) out[i] = print(values[i]);
      } catch (error) {
        out[out.length] = error;
      } finally {
        for (let i = 0; i < count; i++) define(saved[i][0], saved[i][1], saved[i][2]);
      }
      return out;
    };
    for (const print of [
      (v) => util.inspect(v),
      (v) => util.inspect(v, { colors: true, depth: 0 }),
      (v) => util.format('%o %O', v, v),
    ]) {
      for (const text of run(print)) console.log(text);
      console.log('called', calls.splice(0).map(String));
    }
  `,
};

export default c;
