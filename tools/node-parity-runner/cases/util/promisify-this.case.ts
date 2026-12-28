/** `util.promisify`: the wrapper passes `this` on and is dressed as the original, as Node's own. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { callbackify, promisify } = require('node:util');
    class Counter {
      constructor(base) { this.base = base; }
      add(n, cb) { cb(null, this.base + n); }
      static make(base, cb) { cb(null, new this(base)); }
    }
    Counter.prototype.addAsync = promisify(Counter.prototype.add);
    Counter.makeAsync = promisify(Counter.make);
    class Loud extends Counter {
      add(n, cb) { super.add(n, (e, v) => cb(e, v + '!')); }
      async twice(n) { return [await super.addAsync(n), await this.addAsync(n)]; }
    }
    Loud.prototype.loudAsync = promisify(Loud.prototype.add);

    const show = (fn) => {
      const all = Object.getOwnPropertyDescriptors(fn);
      return Reflect.ownKeys(all).map((key) => {
        const { value, get, enumerable, writable, configurable } = all[key];
        const shown = value === fn ? 'self' : value === undefined ? typeof get : typeof value === 'object' ? 'object' : typeof value === 'function' ? 'function ' + value.name : value;
        return [String(key), shown, enumerable, writable, configurable].join(' ');
      }).sort().join('; ');
    };

    (async () => {
      const one = new Counter(1);
      console.log('method', await one.addAsync(4));
      console.log('call', await promisify(one.add).call(one, 5), await one.addAsync.apply({ base: 20 }, [1]));
      console.log('bind', await promisify(one.add).bind(one)(6), await promisify(one.add.bind(one))(7));
      console.log('static', (await Counter.makeAsync(3)).base, (await Loud.makeAsync(3)) instanceof Loud);
      const loud = new Loud(1);
      console.log('extends', await loud.addAsync(1), await loud.loudAsync(1), await loud.twice(2));
      console.log('bare', await promisify(function (cb) { 'use strict'; cb(null, this === undefined); })());
      console.log('throw', await promisify(one.add)(1).catch((e) => e.name));
      const thrown = promisify(() => { throw new Error('at the call'); });
      console.log('sync throw', await thrown().catch((e) => e.message));
      console.log('error', await promisify((cb) => cb('no'))().catch((e) => e), await promisify((cb) => cb(null, 1, 2))());

      function original(a, b, cb) { cb(null, [a, b]); }
      original.own = 1;
      original[Symbol('mark')] = 'symbol';
      Object.defineProperty(original, 'hidden', { get: () => 'read', enumerable: false, configurable: true });
      const dressed = promisify(original);
      console.log('own', show(dressed));
      console.log('own values', dressed.own, dressed.hidden, dressed.prototype === original.prototype, promisify(dressed) === dressed);
      console.log('arrow', show(promisify((a, cb) => cb(null, a))));
      console.log('class', show(promisify(Counter)));
      const proto = Object.setPrototypeOf(function () {}, async function () {}.__proto__);
      console.log('prototype', Object.getPrototypeOf(promisify(proto)) === Object.getPrototypeOf(proto));
      const lengthless = function (a, cb) {};
      delete lengthless.length;
      delete lengthless.name;
      const bare = promisify(lengthless);
      console.log('no name', JSON.stringify([bare.name, bare.length, typeof bare]));

      const base = function base() {};
      base[promisify.custom] = async () => 'from the prototype';
      const heir = Object.setPrototypeOf(() => {}, base);
      console.log('custom inherited', await promisify(heir)());
      let reads = 0;
      const custom = () => 'custom';
      const getter = Object.defineProperty(() => {}, promisify.custom, { get() { reads += 1; return custom; } });
      const got = promisify(getter);
      const mark = Object.getOwnPropertyDescriptor(custom, promisify.custom);
      console.log('custom', got === custom, reads, mark.value === custom, mark.enumerable, mark.writable, mark.configurable);
      for (const make of [promisify, callbackify])
        for (const configurable of [true, false])
          try { make(Object.defineProperty(() => {}, 'prototype', { get: () => ({}), configurable })); console.log('taken'); } catch (e) { console.log(e.name, e.message); }
      const Native = Promise;
      globalThis.Promise = class Other extends Native {};
      const answer = promisify((cb) => cb(null))();
      globalThis.Promise = Native;
      console.log('own Promise', Object.getPrototypeOf(answer) === Native.prototype);
      for (const bad of [undefined, null, 1, {}])
        try { promisify(bad); } catch (e) { console.log(e.name, e.code, e.message); }
    })();
  `,
};

export default c;
