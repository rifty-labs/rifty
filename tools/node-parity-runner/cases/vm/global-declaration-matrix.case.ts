import type { ParityCase } from '../../src/types.ts';

// Every kind of declaration, in a script and in `eval`, over everything the name may be on the global object:
// what the name is afterwards, which setter ran, what a refusal says. `plain`: `DONT_CONTEXTIFY`; `given`: an object.
export default {
  code: `
    const vm = require('node:vm');
    const { defineProperty, setPrototypeOf, preventExtensions, getOwnPropertyDescriptor } = Object;
    const own = (more) => (g) => defineProperty(g, 'f', more);
    const inherited = (more) => (g) => setPrototypeOf(g, defineProperty({ __proto__: Object.prototype }, 'f', more));
    const accessor = (g, more) => ({ get: () => 'got', set: (v) => { g.log.push(typeof v); }, configurable: true, ...more });
    const there = {
      nothing: () => {},
      data: own({ value: 1, writable: true, enumerable: true, configurable: true }),
      hidden: own({ value: 1, writable: true, configurable: true }),
      readonly: own({ value: 1, enumerable: true, configurable: true }),
      'fixed data': own({ value: 1, writable: true, enumerable: true }),
      'fixed hidden': own({ value: 1, writable: true }),
      'fixed readonly': own({ value: 1, enumerable: true }),
      accessor: (g) => own(accessor(g))(g),
      'fixed accessor': (g) => own(accessor(g, { configurable: false }))(g),
      getter: own({ get: () => 'got', configurable: true }),
      'inherited data': inherited({ value: 1, writable: true, configurable: true }),
      'inherited readonly': inherited({ value: 1, configurable: true }),
      'inherited accessor': (g) => inherited(accessor(g))(g),
      'no more properties': (g) => preventExtensions(g),
      'data, no more properties': (g) => preventExtensions(own({ value: 1, writable: true, enumerable: true, configurable: true })(g)),
      'inherited accessor, no more properties': (g) => preventExtensions(inherited(accessor(g))(g)),
      'an earlier var': (g) => vm.runInContext('var f = 1', g),
      'an earlier function': (g) => vm.runInContext('function f() {}', g),
      'an earlier let': (g) => vm.runInContext('let f = 1', g),
    };
    const kinds = {
      var: 'var f;', 'var =': 'var f = 2;', function: 'function f() {}', 'block function': '{ function f() {} }',
      let: 'let f = 2;', class: 'class f {}', 'for var': 'for (var f of [2]);', 'two functions': 'function f() { return 1 } function f() { return 2 }',
    };
    const ways = { script: (code) => code, eval: (code) => 'eval(' + JSON.stringify(code) + ')', 'indirect eval': (code) => '(0, eval)(' + JSON.stringify(code) + ')' };
    const show = (d) => d && (d.get ? 'accessor' : typeof d.value) + ' ' + ['writable', 'enumerable', 'configurable'].filter((k) => d[k]).map((k) => k[0]).join('');
    for (const make of ['plain', 'given'])
      for (const [name, put] of Object.entries(there))
        for (const [kind, code] of Object.entries(kinds))
          for (const [way, wrap] of Object.entries(ways)) {
            const g = make === 'plain' ? vm.createContext(vm.constants.DONT_CONTEXTIFY) : vm.createContext({});
            defineProperty(g, 'log', { value: [] });
            put(g);
            let result = 'ok';
            try { vm.runInContext(wrap(code), g); } catch (e) { result = e.name + ': ' + e.message; }
            const now = vm.runInContext('typeof f', g);
            console.log(make, '|', name, '|', kind, '|', way, '=>', result, '|', now, '|', show(getOwnPropertyDescriptor(g, 'f')), '|', g.log.join());
          }
  `,
  // Two rare rows of compat `modules.md`, `node:vm`: a setter hears of two functions of one name once, a block
  // function gives way to a `let` of an earlier script in a direct `eval`.
  nodeDeclared: (node) =>
    node
      .replace(/^(given .*)function,function$/gm, '$1function')
      .replace(
        /^(.*an earlier let \| block function \| eval => )SyntaxError: [^|]*(?= \|)/gm,
        '$1ok',
      ),
} satisfies ParityCase;
