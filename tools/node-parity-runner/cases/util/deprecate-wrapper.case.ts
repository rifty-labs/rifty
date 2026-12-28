/** `util.deprecate`: the wrapper passes `this` and `new` on, and is dressed as the original. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  stdin: [],
  code: `
    const { deprecate, promisify } = require('node:util');
    process.on('warning', (w) => console.log('warned', w.name, w.code, w.message));
    class Old {
      constructor(v) { this.v = v; this.target = new.target.name; }
      read(cb) { cb(null, this.v); }
      static of(v) { return new this(v); }
    }
    Old.prototype.readOld = deprecate(Old.prototype.read, 'read is old', 'DEP_READ');
    Old.prototype.readOldAsync = promisify(Old.prototype.readOld);
    const Wrapped = deprecate(Old, 'Old is old', 'DEP_OLD');
    class Heir extends Wrapped {}
    (async () => {
      const a = new Wrapped(1);
      const b = new Heir(2);
      console.log(a.v, a.target, a instanceof Old, a instanceof Wrapped, b.v, b.target, b instanceof Old);
      console.log(Wrapped.of(3).v, Wrapped.prototype === Old.prototype, Object.getPrototypeOf(Wrapped) === Old);
      a.readOld(function (e, v) { console.log(v); });
      console.log(await a.readOldAsync());
      const two = deprecate(function two(a, b) { return this; }, 'two');
      const mine = {};
      console.log(two.call(mine) === mine, two.name, two.length);
      console.log(JSON.stringify(Object.getOwnPropertyDescriptor(two, 'length')));
      const plain = deprecate(Old, 'plain', undefined, { modifyPrototype: false });
      console.log(plain.length, plain.name, Object.getPrototypeOf(plain) === Function.prototype, new plain(4).v);
      const wide = Object.defineProperty((a) => a, 'length', { value: 7, writable: true, enumerable: true });
      console.log(JSON.stringify(Object.getOwnPropertyDescriptor(deprecate(wide, 'wide'), 'length')));
      const bound = (get, configurable) => Object.defineProperty(Old.bind(null), 'prototype', { get, configurable });
      const Bound = deprecate(bound(() => Old.prototype, false), 'bound', 'DEP_BOUND');
      console.log(new Bound(5) instanceof Old, new Bound(5).v, Bound.prototype === Old.prototype);
      for (const configurable of [true, false])
        try { deprecate(bound(() => { throw new RangeError('own'); }, configurable), 'throws'); } catch (e) { console.log(e.name, e.message); }
      for (const name of ['one', 'two']) deprecate(() => {}, 'experimental ' + name, 'ExperimentalWarning')();
      await new Promise(setImmediate);
    })();
  `,
};

export default c;
