/** `util.callbackify`: `this` reaches the original and the callback; its name, length and own properties. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  stdin: [],
  code: `
    const { callbackify } = require('node:util');
    const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 5));
    class Counter {
      constructor(base) { this.base = base; }
      async add(n) { return this.base + n; }
      async refuse() { throw new Error('no ' + this.base); }
      async nothing() { throw null; }
    }
    Counter.prototype.addCb = callbackify(Counter.prototype.add);
    Counter.prototype.refuseCb = callbackify(Counter.prototype.refuse);
    class Heir extends Counter {}
    (async () => {
      const one = new Counter(1);
      const seen = [];
      one.addCb(4, function (e, v) { seen.push(['method', e, v, this === one]); });
      await nextTurn();
      one.addCb.call({ base: 10 }, 4, function (e, v) { seen.push(['call', e, v, this.base]); });
      await nextTurn();
      new Heir(2).addCb(4, function (e, v) { seen.push(['extends', e, v, this instanceof Heir]); });
      await nextTurn();
      one.refuseCb(function (e) { seen.push(['refused', e.message, arguments.length, this === one]); });
      await nextTurn();
      callbackify(one.nothing)(function (e) { seen.push(['falsy', e.name, e.code, e.message, e.reason]); });
      await nextTurn();
      const late = () => ({ then(done) { done('at once'); } });
      callbackify(late)((e, v) => seen.push(['thenable', v]));
      seen.push(['after the call']);
      await nextTurn();
      const { AsyncLocalStorage } = require('node:async_hooks');
      const als = new AsyncLocalStorage();
      const inside = async () => { als.enterWith('the original'); await null; };
      const asks = (name) => () => seen.push(['store', name, als.getStore()]);
      als.run('the call', () => {
        callbackify(inside)(asks('async'));
        callbackify(late)(asks('thenable'));
        callbackify(() => Promise.reject(new Error('no')))(asks('refused'));
      });
      await nextTurn();
      seen.push(['store', 'after', als.getStore() ?? 'none']);
      const own = Object.assign((e, v) => seen.push(['own bind', v]), { bind: null });
      callbackify(async () => 'called')(own);
      await nextTurn();
      for (const line of seen) console.log(JSON.stringify(line));

      async function original(a, b) {}
      original.own = 1;
      Object.defineProperty(original, 'hidden', { value: 2, configurable: true });
      const dressed = callbackify(original);
      const all = Object.getOwnPropertyDescriptors(dressed);
      console.log(Reflect.ownKeys(all).sort().map((key) =>
        [key, typeof all[key].value === 'object' ? 'object' : all[key].value, all[key].enumerable, all[key].writable, all[key].configurable].join(' ')).join('; '));
      console.log(Object.getPrototypeOf(dressed) === Function.prototype);
      const odd = Object.defineProperties(async () => {}, { name: { value: 5 }, length: { value: 'long' } });
      console.log(callbackify(odd).name, callbackify(odd).length);
      const without = (key) => { const f = async () => {}; delete f[key]; return () => callbackify(f); };
      for (const call of [without('name'), without('length'), () => callbackify(1), () => dressed(1), () => dressed()])
        try { call(); } catch (e) { console.log(e.name, e.code, e.message); }
    })();
  `,
};

export default c;
