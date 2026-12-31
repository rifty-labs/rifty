import type { ParityCase } from '../../src/types.ts';

// A top-level declaration over every kind of property of a given sandbox (data and accessor, fixed or
// not, enumerable or not, a getter alone, inherited, on a Proxy) and of a `DONT_CONTEXTIFY` global: what
// the name is afterwards, which setter ran, what a refusal says. jsdom 22–26's window has fixed
// enumerable accessors (`top`, `document`, `window`, `location`) a page script may declare a function of.
export default {
  code: `
    const vm = require('node:vm');
    const { defineProperty, setPrototypeOf } = Object;
    const bits = (w, e, c) => ({ writable: !!w, enumerable: !!e, configurable: !!c });
    const props = { nothing: () => {} };
    for (const w of [0, 1]) for (const e of [0, 1]) for (const c of [0, 1])
      props['data w' + w + 'e' + e + 'c' + c] = (g) => defineProperty(g, 'f', { value: 1, ...bits(w, e, c) });
    for (const e of [0, 1]) for (const c of [0, 1]) {
      const { enumerable, configurable } = bits(0, e, c);
      props['accessor e' + e + 'c' + c] = (g, log) => defineProperty(g, 'f', { get: () => 'got', set: (v) => log.push(typeof v), enumerable, configurable });
      props['getter e' + e + 'c' + c] = (g) => defineProperty(g, 'f', { get: () => 'got', enumerable, configurable });
      props['setter e' + e + 'c' + c] = (g, log) => defineProperty(g, 'f', { set: (v) => log.push(typeof v), enumerable, configurable });
    }
    const inherit = (make) => (g, log) => setPrototypeOf(g, defineProperty({}, 'f', make(log)));
    props['inherited data'] = inherit(() => ({ value: 1, ...bits(1, 1, 1) }));
    props['inherited fixed readonly'] = inherit(() => ({ value: 1, enumerable: true }));
    props['inherited fixed accessor'] = inherit((log) => ({ get: () => 'got', set: (v) => log.push(typeof v), enumerable: true }));
    props['inherited getter'] = inherit(() => ({ get: () => 'got', enumerable: true }));
    const functions = { function: 'function f() {}', 'async function': 'async function f() {}', generator: 'function* f() {}', 'async generator': 'async function* f() {}' };
    const others = { var: 'var f;', 'var =': 'var f = 2;', let: 'let f = 2;', const: 'const f = 2;', class: 'class f {}' };
    const ways = { script: (code) => code, eval: (code) => 'eval(' + JSON.stringify(code) + ')', 'indirect eval': (code) => '(0, eval)(' + JSON.stringify(code) + ')' };
    const makes = {
      given: () => { const g = {}; return [g, g]; },
      proxy: () => { const t = {}; return [new Proxy(t, {}), t]; },
      'proxy with traps': () => { const t = {}; return [new Proxy(t, { getOwnPropertyDescriptor: Reflect.getOwnPropertyDescriptor, has: Reflect.has }), t]; },
      plain: () => { const g = vm.createContext(vm.constants.DONT_CONTEXTIFY); return [g, g]; },
    };
    const show = (d) => d ? (d.get || d.set ? 'accessor' : typeof d.value) + ' ' + ['writable', 'enumerable', 'configurable'].filter((k) => d[k]).map((k) => k[0]).join('') : '-';
    const run = (make, name, kind, way, code) => {
      const log = [];
      const [g, target] = makes[make]();
      props[name](target, log);
      if (make !== 'plain') vm.createContext(g);
      let result = 'ok';
      try { vm.runInContext(ways[way](code) + '; globalThis.ran = 1', g); } catch (e) { result = e.name + ': ' + e.message; }
      let now;
      try { now = vm.runInContext('typeof f', g); } catch (e) { now = e.name; }
      console.log(make, '|', name, '|', kind, '|', way, '=>', result, '| ran', g.ran, '|', now, '|', show(Object.getOwnPropertyDescriptor(target, 'f')), '|', log.join());
    };
    for (const make of Object.keys(makes))
      for (const name of Object.keys(props)) {
        for (const [kind, code] of Object.entries(functions)) for (const way of Object.keys(ways)) run(make, name, kind, way, code);
        for (const [kind, code] of Object.entries(others)) run(make, name, kind, 'script', code);
      }
    // What the context itself has put on its global: V8 finds it behind a Proxy too, as its own NaN.
    const inside = { nothing: '', 'read-only': '{ value: 1, enumerable: true }', hidden: '{ value: 1, writable: true }', data: '{ value: 1, writable: true, enumerable: true }', 'loose data': '{ value: 1, configurable: true }', 'hidden accessor': '{ get() { return 1; }, set() {} }', accessor: '{ get() { return 1; }, set() {}, enumerable: true }', getter: '{ get() { return 1; }, enumerable: true }' };
    for (const make of ['given', 'proxy', 'proxy with traps'])
      for (const way of Object.keys(ways)) {
        const say = (label, name, before) => {
          const [g] = makes[make]();
          vm.createContext(g);
          vm.runInContext(before, g);
          let result = 'ok';
          try { vm.runInContext(ways[way]('function ' + name + '() {}'), g); } catch (e) { result = e.name + ': ' + e.message; }
          console.log('inside |', make, '|', label, '|', way, '=>', result, '|', vm.runInContext('typeof ' + name, g));
        };
        for (const [label, own] of Object.entries(inside)) say(label, 'f', own && 'Object.defineProperty(globalThis, "f", ' + own + ')');
        for (const name of ['NaN', 'Infinity', 'undefined']) say(name, name, '');
      }
    // A Proxy's traps a declaration calls: V8 asks for the descriptor of a function's name first and
    // drops what that throws.
    const TRAPS = ['getOwnPropertyDescriptor', 'has', 'defineProperty', 'get', 'set', 'deleteProperty'];
    for (const name of ['accessor e0c0', 'accessor e1c0', 'setter e1c0'])
      for (const code of ['function f() {}', 'var f;', 'let f = 1;']) {
        const calls = [];
        const target = {};
        props[name](target, []);
        const handler = {};
        for (const trap of TRAPS)
          handler[trap] = (...args) => {
            if (args[1] !== 'f') return Reflect[trap](...args);
            calls.push(trap);
            if (calls.length === 1 && trap === 'getOwnPropertyDescriptor') throw new Error('trap');
            return Reflect[trap](...args);
          };
        const g = vm.createContext(new Proxy(target, handler));
        calls.length = 0;
        let result = 'ok';
        try { vm.runInContext(code, g); } catch (e) { result = e.name + ': ' + e.message; }
        console.log('traps |', name, '|', code, '=>', result, '|', calls.join());
      }
  `,
} satisfies ParityCase;
