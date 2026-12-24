import type { ParityCase } from '../../src/types.ts';

// Suspended code keeps running, in its store, beside intrinsics the program replaced: what the
// rewrite calls is not looked up on them. A `then` replaced before `AsyncLocalStorage` stays called.
const c: ParityCase = {
  patchesSharedRealm: true,
  setup: {
    files: {
      'late.js':
        'module.exports = async (g) => { await 1; for await (const x of [1]); return g(); };',
      'named.js': "/* ª */ module.exports = eval('42');",
    },
  },
  code: `
    const { then } = Promise.prototype;
    let calls = 0;
    Promise.prototype.then = function (...args) { calls++; return then.apply(this, args); };
    const polluted = (key, descriptor, run) => {
      Object.defineProperty(Object.prototype, key, { __proto__: null, configurable: true, ...descriptor });
      try { return run(); } finally { delete Object.prototype[key]; }
    };
    const boom = (key) => ({ get() { throw new Error('read ' + key); } });
    const { AsyncLocalStorage } = polluted('get', boom('get'), () => require('node:async_hooks'));
    const S = new AsyncLocalStorage();
    const g = () => S.getStore();
    const { log } = console;
    const { asyncIterator, asyncDispose } = Symbol;
    const names = {
      Symbol: [globalThis, 'Symbol'], Object: [globalThis, 'Object'], Reflect: [globalThis, 'Reflect'], Error: [globalThis, 'Error'], TypeError: [globalThis, 'TypeError'],
      'Reflect.apply': [Reflect, 'apply'], 'Object.defineProperty': [Object, 'defineProperty'], 'Object.getPrototypeOf': [Object, 'getPrototypeOf'],
      'Error.captureStackTrace': [Error, 'captureStackTrace'], 'Function.prototype.call': [Function.prototype, 'call'], 'Function.prototype.apply': [Function.prototype, 'apply'], 'Array.prototype[Symbol.iterator]': [Array.prototype, Symbol.iterator],
    };
    const { defineProperty, getOwnPropertyDescriptor } = Object;
    const agen = async function* () { yield 1; await 1; yield* agen2(); };
    const agen2 = async function* () { yield 2; };
    const once = () => { let n = 1; return { [asyncIterator]: () => ({ next: async () => ({ done: n-- === 0, value: 3 }) }) }; };
    const program = async () => {
      let out = '';
      for await (const x of agen()) out += x + g();
      for await (const x of once()) out += x + g();
      await { then(r) { r(); } };
      out += g();
      out += await Promise.resolve(4).then((x) => x + g());
      { await using a = { async [asyncDispose]() { out += 'd'; await 1; } }; await 1; out += g(); }
      try { for await (const x of 5); } catch (e) { out += e.constructor === TypeErrorNow ? 'T' : e; }
      return out + g();
    };
    const TypeErrorNow = TypeError;
    const outer = () => S.run('s', program);
    (async () => {
      calls = 0;
      const first = Promise.resolve(1).then(() => g()).then((s) => [s, g()]);
      log('own then', calls, await first);
      log('none', await outer());
      for (const name in names) {
        const owner = names[name][0], key = names[name][1];
        const saved = getOwnPropertyDescriptor(owner, key);
        defineProperty(owner, key, { ...saved, value: function replaced() { throw 'replaced ' + name; } });
        let result;
        try { const p = outer(); result = await p; } catch (e) { result = 'threw ' + e; }
        defineProperty(owner, key, saved);
        log(name, result);
      }
      // Not \`get\`: the runner's tsx names rifty's functions through a descriptor of its own.
      for (const key of ['value', 'message']) {
        let result;
        try {
          const { stack } = polluted(key, boom(key), () => {
            const e = defineProperty(new Error(), 'message', { __proto__: null, get: () => 'own getter' });
            return { stack: e.stack.split('\\n')[0] };
          });
          result = stack + ' ' + await polluted(key, boom(key), outer);
        } catch (e) { result = 'threw ' + e; }
        log('Object.prototype.' + key, result);
      }
      const ring = {};
      ring.ring = ring;
      const late = polluted('ring', { __proto__: null, value: ring, enumerable: true, writable: true }, () => require('./late.js'));
      log('loaded beside an enumerable Object.prototype.ring', await S.run('s', late, g));
      const { includes } = String.prototype;
      String.prototype.includes = function (...args) { return this.length > 10 && includes.apply(this, args); };
      let named;
      try { named = require('./named.js'); } catch (e) { named = 'threw ' + e; }
      String.prototype.includes = includes;
      log('loaded beside a replaced String.prototype.includes', named);
    })();
  `,
};

export default c;
