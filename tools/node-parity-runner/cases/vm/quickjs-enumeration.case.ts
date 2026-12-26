import type { ParityCase } from '../../src/types.ts';

export default {
  code: `
    globalThis.__RIFTY_VM_ENGINE = 'quickjs';
    const vm = require('node:vm');
    const ctx = vm.createContext({});
    const obj = vm.runInContext(\`
      const events = [];
      const sym = Symbol('token');
      let version = 0;
      const target = { a: 1, [sym]: 2, get b() { events.push('getter'); return 3 } };
      new Proxy(target, {
        ownKeys() { events.push('keys'); return ['b', sym, 'gone', 'a'] },
        isExtensible() { events.push('ext'); return true },
        getOwnPropertyDescriptor(t, k) {
          events.push('desc:' + String(k));
          if (k === 'virtual') return { configurable: true, value: ++version };
          return Reflect.getOwnPropertyDescriptor(t, k);
        }
      })
    \`, ctx);
    function log(result) {
      console.log(result, vm.runInContext("events.splice(0).join(',')", ctx));
    }
    const keys = Reflect.ownKeys(obj);
    log(keys.map(String).join(','));
    log(Object.keys(obj).join(','));
    log(({ ...obj })[keys[1]]);
    log(JSON.stringify(obj));
    log(Object.getOwnPropertyDescriptor(obj, keys[1])?.value);
    log(Object.hasOwn(obj, 'gone'));
    log(Object.getOwnPropertyDescriptor(obj, 'virtual')?.value);
    log(Object.getOwnPropertyDescriptor(obj, 'virtual')?.value);

    const fixed = vm.runInContext(\`
      const fixed = Object.freeze({
        x: 1, [sym]: 2, get y() { events.push('fixed getter'); return 3 }
      });
      fixed
    \`, ctx);
    log(Object.keys(fixed).join(','));
    log(Object.isFrozen(fixed));
    const all = Object.getOwnPropertyDescriptors(fixed);
    log([all.x.writable, all[keys[1]].value, all.y.get === Object.getOwnPropertyDescriptor(fixed, 'y').get].join(','));
    log(JSON.stringify(fixed));

    const mixed = vm.runInContext(\`
      const mixed = { a: 1, b: 2, [sym]: 3, c: 6, d: 7 };
      Object.defineProperty(mixed, 'x', { value: 4, writable: true, enumerable: true });
      Object.preventExtensions(mixed)
    \`, ctx);
    console.log(Object.isExtensible(mixed), Reflect.ownKeys(mixed).map(String).join(','));
    vm.runInContext("delete mixed.a; delete mixed.c; delete mixed.d; Object.defineProperty(mixed, 'x', { value: 5, writable: false }); void 0", ctx);
    console.log('c' in mixed, Object.hasOwn(mixed, 'd'));
    console.log(Object.keys(mixed).join(','), JSON.stringify(Object.getOwnPropertyDescriptor(mixed, 'x')));
    console.log(delete mixed.b, Object.hasOwn(mixed, 'b'), Reflect.ownKeys(mixed).map(String).join(','));

    const sealed = vm.runInContext("Object.seal({ z: 1 })", ctx);
    console.log(Object.keys(sealed).join(','));
    Object.defineProperty(sealed, 'z', { writable: false });
    console.log(Object.isFrozen(sealed), sealed.z);

    const fault = vm.runInContext(\`
      let pass = 0;
      new Proxy({ ok: 1, [sym]: 2 }, {
        ownKeys(t) {
          if (++pass === 1) throw 'keys failed';
          return Reflect.ownKeys(t);
        },
        getOwnPropertyDescriptor(t, k) {
          if (pass === 2) throw 'descriptor failed';
          return Reflect.getOwnPropertyDescriptor(t, k);
        }
      })
    \`, ctx);
    for (let i = 0; i < 3; i++) {
      try { console.log(Object.keys(fault).join(',')); }
      catch (e) { console.log(typeof e, String(e)); }
    }

    const patched = vm.runInNewContext(\`
      Object.getOwnPropertyDescriptor = Reflect.ownKeys = () => { throw 'patched' };
      ({ value: 1 })
    \`);
    console.log(Object.keys(patched).join(','));
  `,
} satisfies ParityCase;
