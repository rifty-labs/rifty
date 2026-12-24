import * as nodeVm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setVmEngineOverride } from './engine-config.ts';
import * as riftyVm from './index.ts';

// Every row runs in Node's own `vm` and in the scope engine (`rewrite`); Node is the oracle.
beforeAll(() => setVmEngineOverride('rewrite'));
afterAll(() => setVmEngineOverride(undefined));

type Vm = typeof nodeVm;
type Row = (vm: Vm) => unknown;

function outcome(row: Row, vm: Vm): unknown {
  try {
    return { value: row(vm) };
  } catch (error) {
    const { name, code, message } = error as Error & { code?: string };
    return { name, code, message };
  }
}

function sameAsNode(rows: Record<string, Row | string>): void {
  for (const [label, row] of Object.entries(rows)) {
    const run: Row = typeof row === 'string' ? (vm) => vm.runInNewContext(row, {}) : row;
    it(label, () => {
      expect(outcome(run, riftyVm as unknown as Vm)).toEqual(outcome(run, nodeVm));
    });
  }
}

const own = (object: object, name: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, name);
  return descriptor && { ...descriptor, value: typeof descriptor.value };
};
const frozen = () => Object.defineProperty({}, 'x', { value: 1 });
/** The author's frames; what runs the script is each host's own. */
const frames = (stack: string) => stack.split('\n').filter((line) => /at .*\/a\.js:/.test(line));

describe('live host objects', () => {
  sameAsNode({
    'a function writes into its arguments': (vm) => {
      const module = { exports: {} as object };
      vm.runInNewContext('(function(module, exports){ exports.b = 1; module.exports = {a: 42} })')(
        module,
        module.exports,
      );
      return module;
    },
    'a host write between two calls': (vm) => {
      const context = vm.createContext({ v: 1 });
      const read = vm.runInContext('(function(){ return v })', context);
      const before = read();
      context.v = 2;
      return [before, read()];
    },
    'a callback sees a write of the script that calls it': (vm) => {
      const sandbox = {
        n: 0,
        peek: () => sandbox.n,
      };
      return vm.runInNewContext('n = 5; peek()', sandbox);
    },
    'an accessor and a setter of the sandbox': (vm) => {
      let set: unknown;
      const result = vm.runInNewContext('v = 7; me', {
        set v(value: unknown) {
          set = value;
        },
        get me() {
          return 'v' in this;
        },
      });
      return [set, result];
    },
    'the sandbox under its own key is the global': (vm) => {
      const sandbox: Record<string, unknown> = {};
      sandbox.window = sandbox;
      return vm.runInNewContext('window === globalThis && window.window === this', sandbox);
    },
  });
});

describe('scope', () => {
  sameAsNode({
    'host names are not visible':
      '[typeof process, typeof Buffer, typeof setTimeout, typeof require].join()',
    'an absent name': 'nope',
    'an absent name in a typeof': 'typeof nope',
    'an undeclared write lands on the sandbox, however it is made': (vm) => {
      const context = vm.createContext({});
      vm.runInContext(
        `a = 1; (function(){ b = 1 })(); eval('c = 1'); (0, eval)('d = 1'); new Function('e = 1')();
         (function(){}).constructor('f = 1')(); (async () => {}).constructor('g = 1')();
         [h] = [1]; ({ i } = { i: 1 }); for (j of [1]); for (k in { x: 1 });`,
        context,
      );
      return [Object.keys(context), 'f' in globalThis];
    },
    'a strict undeclared write': '"use strict"; q = 1',
    'a strict undeclared write in a function': '(function(){ "use strict"; q = 1 })()',
    'a read-only name, sloppy': (vm) => vm.runInNewContext('x = 2; x', frozen()),
    'a read-only name, strict': (vm) => vm.runInNewContext('"use strict"; x = 2', frozen()),
    'undefined, strict': '"use strict"; undefined = 2',
    'a getter without a setter, strict': (vm) =>
      vm.runInNewContext('"use strict"; x = 2', {
        get x() {
          return 1;
        },
      }),
    'var, function and assignment on the sandbox': (vm) => {
      const context = vm.createContext({ z: 1 });
      vm.runInContext('var a = 1; var b; function f(){}; c = 2; { function g(){} }', context);
      return [
        Object.keys(context),
        own(context, 'a'),
        own(context, 'f'),
        vm.runInContext('typeof b + ("b" in this) + delete a + delete c', context),
      ];
    },
    'a function is there before its declaration': 'f(); function f(){ return 3 }',
    'a function of a block': '{ function g(){ return 1 } } g()',
    'a function of a switch': 'switch (1) { case 1: function s(){} } typeof s',
    'let, const and classes stay for later scripts, off the sandbox': (vm) => {
      const context = vm.createContext({ a: 1 });
      vm.runInContext('let a = 2; const k = 3; class C {} let [d, { e = 5 }] = [4, {}]', context);
      return [
        vm.runInContext('[a, this.a, k, typeof C, d, e].join()', context),
        Object.keys(context),
      ];
    },
    'let twice': (vm) => {
      const context = vm.createContext({});
      vm.runInContext('let l = 1', context);
      return vm.runInContext('let l = 2', context);
    },
    'let over var': (vm) => {
      const context = vm.createContext({});
      vm.runInContext('var l = 1', context);
      return vm.runInContext('let l = 2', context);
    },
    'let undefined': 'let undefined = 5',
    'var over let, in an eval': 'let a = 1; eval("var a")',
    'an assignment to const': 'const k = 1; k = 2',
    'a read before let': 'l; let l = 1',
    'a var assigned a parenthesised value':
      'var x = (1, 2); let y = (3, 4); z = (5, 6); var w /*=*/ = (7); [x, y, z, w].join()',
    'updates and compound assignments': 'n = 1; n++; --n; n += 5; n **= 2; n ??= 1; n',
    'loops over names of the context':
      'var o = ""; for (var i = 0, j = 2; i < 3; i++) o += i; for (var k in { a: 1 }) o += k; for (k of [5]) o += k; o + i + j + k',
    'closures of a let loop':
      'var fs = []; for (let i = 0; i < 3; i++) fs.push(() => i); fs.map((f) => f()).join()',
    with: 'with ({ a: 1, f() { return this.a } }) { a + (typeof b) + f() }',
    'delete of a sandbox property': (vm) => {
      const context = vm.createContext({ a: 1 });
      return [vm.runInContext('delete a', context), 'a' in context];
    },
    'an object that inherits from the global':
      'var child = Object.create(globalThis); child.own = 1; [typeof own, child.own].join()',
  });
});

describe('completion values and names', () => {
  sameAsNode({
    'a declaration has none': '1; var x = 2; let y = 3; class A {} function f(){} ',
    'a block': 'if (1) { 3 }',
    'a labelled break': 'a: for (;;) { b: { break a } } 1',
    'an anonymous function takes the name it is assigned to':
      'var a = () => {}; b = (function(){}); let c = class {}; [a.name, b.name, c.name].join()',
    'a hashbang': '#!/x\n1 + 1',
    'an escaped name': 'var \\u0061b = 1; ab',
  });
});

describe('this, eval and Function', () => {
  sameAsNode({
    'this is the global object': 'this === globalThis',
    'this of a sloppy function': '(function(){ return this === globalThis })()',
    'this of a strict function': '(function(){ "use strict"; return this === undefined })()',
    'this in an arrow of a sloppy function':
      '(function(){ return (() => this)() === globalThis })()',
    'this in class members':
      'class A { static s = this === A; f = this instanceof A; static { A.t = this === A } } [A.s, new A().f, A.t].join()',
    'new this.constructor()':
      '(function(){ this.k = function(){ this.z = 1 }; return new this.k().z })()',
    'a direct eval reads and declares local names':
      'function f(a){ eval("var b = a + 1; function z(){ return b }"); return z() + typeof b } f(1) + typeof b',
    'a direct eval of declarations at the top': (vm) => {
      const context = vm.createContext({});
      const value = vm.runInContext('eval("var e = 1; let l = 2; e + l") + typeof l', context);
      return [value, Object.keys(context), vm.runInContext('delete e', context)];
    },
    'a direct eval keeps this': '(function(){ return eval("(() => this === globalThis)()") })()',
    'a strict eval keeps its names': '"use strict"; eval("var q = 1; q") + typeof q',
    'an indirect eval':
      '(0, eval)("let l = 1; var v = 2; l + v") + typeof l + typeof v + (eval === globalThis.eval)',
    'eval of a value': 'eval(5) + eval("")',
    'a replaced eval': 'eval = (x) => "own " + x; eval("1")',
    Function:
      'Function("return this")() === globalThis && Function("a", "b", "return a + b")(1, 2)',
    'a function’s constructor':
      'var f = function(){}; [f.constructor === Function, new f.constructor("return 7")(), f?.constructor === Function, (0, f).constructor === Function].join()',
    'an optional chain ends before .constructor':
      'var u; [u?.a.constructor, u?.(1), typeof u?.b].join()',
    'a syntax error in Function': 'Function("a b")',
    'a subclass of Function':
      'class F extends Function { x(){ return 3 } } new F("return 4")() + new F().x()',
    'strings refused': (vm) => {
      const context = vm.createContext({}, { codeGeneration: { strings: false } });
      return ['eval(1)', '(0, eval)("1")', 'Function("1")', '(function(){}).constructor("1")'].map(
        (code) => outcome(() => vm.runInContext(code, context), vm),
      );
    },
    'wasm refused': (vm) =>
      vm.runInContext(
        'new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))',
        vm.createContext({}, { codeGeneration: { wasm: false } }),
      ),
  });
});

describe('the global object', () => {
  sameAsNode({
    'is no context itself': (vm) => vm.isContext(vm.runInNewContext('this')),
    'has the built-ins as its own':
      'JSON.stringify([Object.getOwnPropertyNames(this).slice(0, 63), Object.keys(this)])',
    'inherits from Object.prototype':
      '[Object.getPrototypeOf(Object.getPrototypeOf(globalThis)) === Object.prototype, typeof toString].join()',
    'is not frozen by preventExtensions': 'Object.preventExtensions(globalThis)',
    'takes definitions to the sandbox': (vm) => {
      const context = vm.createContext({});
      vm.runInContext('Object.defineProperty(this, "d", { value: 1 }); this.e = 1', context);
      return [own(context, 'd'), own(context, 'e'), vm.runInContext('delete d', context)];
    },
    'an accessor defined on it':
      'Object.defineProperty(globalThis, "g", { get(){ return typeof this }, configurable: true }); g',
  });

  it('keeps changes of its own Date, Math, JSON and console', () => {
    const own = () => [Date.parse, Math.max, JSON.parse, Object.keys(JSON), 'x' in Date.prototype];
    const before = own();
    riftyVm.runInNewContext(
      'Date.parse = Math.max = JSON.parse = () => 5; Date.prototype.x = JSON.x = console.x = 1',
    );
    expect(own()).toEqual(before);
    expect(riftyVm.runInNewContext('typeof console.x + typeof JSON.x')).toBe('undefinedundefined');
  });
});

describe('source text, errors and stacks', () => {
  sameAsNode({
    'Function.prototype.toString':
      '(function(){ try { x = 1; y=function(){}; return typeof q, {q, a:q}, new Map(), new q.z(), eval("1"), import("x"), foo(undefined), this.constructor, new this.constructor(1) } catch (e) { for (const k of q) k.constructor("x"); } }).toString()',
    'Function.prototype.toString of a declaration and of built-ins':
      'function abc(){ return abc } [abc, abc.name, eval, Function, Date, Function("a", "b")].join()',
    'a message quotes the author’s code': (vm) =>
      [
        'q.r()',
        'new q.r()',
        'missing()',
        'q(1)',
        '[...n]',
        '(function(){ this.r() })()',
        'const { a } = u',
      ].map((code) => outcome(() => vm.runInNewContext(code, { q: {}, n: 5, u: null }), vm)),
    'a caught message':
      '[() => nope.x, () => Math.nope(), () => { new Math.nope() }].map((f) => { try { f() } catch (e) { return e.message } }).join()',
    'arguments are evaluated before a call fails':
      'var seen = ""; try { q(seen = "x") } catch {} seen',
    'a syntax error when the script is made': (vm) => new vm.Script('a b'),
    frames: (vm) => {
      const source =
        'function f(){ return 1 + nope.x }\nfunction g(){\n  Math.max(1); return (undefined, f)() }\nvar q = g; q(  2);';
      try {
        vm.runInNewContext(source, {}, { filename: '/a.js' });
      } catch (error) {
        return frames((error as Error).stack ?? '');
      }
    },
    'frames under offsets': (vm) => {
      const code = 'var a = 1; globalThis.e = new Error("x");\n globalThis.f = new Error("y")';
      const script = new vm.Script(code, { filename: '/a.js', lineOffset: 10, columnOffset: 20 });
      const context = vm.createContext({}) as Record<string, Error>;
      script.runInContext(context);
      return [frames(context.e?.stack ?? ''), frames(context.f?.stack ?? '')];
    },
    'frames of functions without a name': (vm) => {
      const code = `const at = (f, self) => { try { return f.call(self) } catch (e) { return e } };
[
  at(() => { nope }, {}), at(() => { nope }), at(function () { nope }, {}), at(function () { nope }),
  at(function () { 'use strict'; nope }), at(() => { nope }, new Map()), at(function () { nope }, this),
  at(() => new (class { constructor() { nope } })()), at(() => new (function () { nope })()),
  at(() => ({ m() { nope } }).m()), at(() => { const o = {}; o.k = (0, () => { nope }); o.k() }),
  at(() => [() => { nope }][0]()), at(() => { [1].map(() => { nope }) }),
]`;
      const errors = vm.runInNewContext(code, {}, { filename: '/a.js' }) as Error[];
      return errors.map((error) => frames(error.stack ?? ''));
    },
    'CallSites of functions without a name': (vm) => {
      const prepare = Error.prepareStackTrace;
      Error.prepareStackTrace = (_, sites) =>
        sites
          .filter((site) => site.getFileName() === '/a.js')
          .map((site) => [
            site.getFunctionName(),
            site.getTypeName(),
            site.getMethodName(),
            site.isToplevel(),
            site.isEval(),
            site.isConstructor(),
            String(site),
          ]);
      try {
        const stack = (error: Error) => error.stack;
        const code =
          '[(() => stack(new E())).call({}), (() => stack(new E()))(), (() => stack(new E())).call([])]';
        return vm.runInNewContext(code, { stack, E: Error }, { filename: '/a.js' });
      } finally {
        Error.prepareStackTrace = prepare;
      }
    },
    'an importModuleDynamically of a wrong type': (vm) =>
      new vm.Script('1', { importModuleDynamically: 1 as never }),
  });

  it.each([undefined, () => ({})])(
    'import() rejects as Node’s without its flag (%s)',
    async (fn) => {
      const rejection = async (vm: Vm) => {
        const options = { importModuleDynamically: fn as never };
        const error = await vm.runInNewContext('import("x")', {}, options).catch((e: Error) => e);
        return [error.name, error.code, error.message, String(error)];
      };
      expect(await rejection(riftyVm as unknown as Vm)).toEqual(await rejection(nodeVm));
    },
  );
});

describe('names and members either side has, enumerable or not', () => {
  type Global = Record<string, never> & {
    Symbol: SymbolConstructor;
    Date: DateConstructor;
    Object: ObjectConstructor;
  };
  const globalOf = (vm: Vm): Global => vm.runInContext('this', vm.createContext());
  sameAsNode({
    'a built-in assigned to its own name is on the object': (vm) => {
      const window = vm.createContext({});
      vm.runInContext('this.Array = globalThis.Array', window);
      return Object.keys(window);
    },
    'a non-enumerable property and a class method are names': (vm) => {
      const hidden = vm.createContext(Object.defineProperty({}, 'h', { value: 4 }));
      const instance = vm.createContext(
        new (class {
          m() {}
        })(),
      );
      return [vm.runInContext('typeof h', hidden), vm.runInContext('typeof m', instance)];
    },
    'the host reads static members': (vm) => {
      const global = globalOf(vm);
      return [
        typeof global.Object.keys,
        typeof global.Date.now.bind(global.Date)(),
        typeof vm.runInNewContext('class A { static s() {} }; A').s,
      ];
    },
    // What jest-util's installCommonGlobals does with a test environment's global.
    'Symbol.for is one registry': (vm) => {
      const context = vm.createContext();
      const global: Global = vm.runInContext('this', context);
      const key = global.Symbol.for('jest-native-now');
      Object.defineProperties(global, {
        [key]: { value: () => 1 },
        'jest-symbol-do-not-touch': { value: global.Symbol },
      });
      return [
        key === Symbol.for('jest-native-now'),
        vm.runInContext("globalThis[Symbol.for('jest-native-now')]()", context),
        vm.runInContext("typeof globalThis['jest-symbol-do-not-touch'].for", context),
      ];
    },
  });
});

describe('functions of `if`, labels and blocks', () => {
  sameAsNode({
    'in an `if`': 'if (1) function g(){ return 2 } else function h(){} [g(), typeof h]',
    'in an `if`, before it runs': 'const t = typeof g; if (1) function g(){} [t, typeof g]',
    'under labels': 'const r = g(); a: b: function g(){ return 1 } r',
    'under a label in a block': '{ a: function g(){ return 1 } } g()',
    'under a label in a `switch`': 'switch (2) { case 2: a: function g(){ return 1 } } g()',
    'beside an outer `let` of the name': 'let g = 1; { function g(){} } [g, "g" in this]',
    'inside a loop variable of the name':
      'for (let g = 0; g < 1; g++) { { function g(){} } } typeof g',
    'in nested blocks': '{ function g(){ return 1 } { function g(){ return 2 } } } g()',
    'under a `catch` parameter of the name':
      'try { throw 1 } catch (g) { { function g(){} } } typeof g',
    'a generator and an async one stay in the block':
      '{ function* g(){} async function h(){} } [typeof g, typeof h]',
    'its name in any later write': `{ function g(){} } g = 5; const r = []; g++; r.push(g); g += 1;
      r.push(g); for (g of [8]); r.push(g); [g] = [9]; r.push(g); ({g} = {g: 10}); r.push(g); r`,
    'its name read by a `with` and an `eval`':
      '{ function g(){} } g = 5; let r; with ({}) { r = g } [r, eval("g")]',
    'its name in a `switch`, an `if` and an `eval`':
      'switch (1) { case 1: function g(){} } if (1) function h(){} eval("{ function i(){} }"); [g, h, i] = [1, 2, 3]; [g, h, i].join()',
    'its name deleted': (vm) => {
      const context = vm.createContext({});
      const code = 'const r = delete g; { function g(){} } [r, delete g]';
      return [vm.runInContext(code, context), 'g' in context, 'g' in globalThis];
    },
  });
});

describe('block functions: what V8 hoists, and their value', () => {
  const name = (code: string) => (vm: Vm) => vm.runInNewContext(code, {})?.name;
  const inFunction = (body: string) =>
    `var g = 1; g; this.g = 2; (function(){ ${body}; return [typeof g, g].join() })()`;
  sameAsNode({
    'an async one or a generator, in a function': inFunction(
      '{ async function g(){} } { function* g(){} }',
    ),
    'past a `let`, in a function': inFunction('{ let g; { function g(){} } }'),
    'past a loop’s `let` and a `catch` pattern, in a function': inFunction(
      'for (let g of [1]) { { function g(){} } } try { throw {} } catch ({ g }) { { function g(){} } }',
    ),
    'in a static block': 'class A { static { { function g(){} } this.t = typeof g } } A.t',
    'the value of a `switch` around one': 'var g = 1; switch (g++) { case 1: function g(){} 2 }',
    'a `switch` with a comment, parentheses and a label':
      'var g = 1; a: switch /* ( { */ ((g += 1)) // {\n { case 2: function g(){} r = 5; break a } r',
    'the completion value': name('1; { function g(){} }'),
    'the completion value of an `if`': name('if (true) function g(){}'),
    'the completion value of the last of two': name('{ function f(){} function g(){} }'),
    'the completion value in an `eval`': 'eval("5; { function g(){} }")',
    'beside a `let` of the context, in an `eval`': 'let g = 2; eval("{ function g(){} }"); g',
    'beside a `let` around the `eval`': '{ let g = 2; eval("{ function g(){} }") } typeof g',
    'beside a `let` of the context, in an indirect `eval`':
      'let g = 2; (0, eval)("{ function g(){} }"); g',
    'a `var` beside a `let` around the `eval`': '{ let g = 2; eval("var g") }',
    'a `var` of a `catch` parameter, in an `eval`':
      'try { throw 1 } catch (e) { eval("var e = 2") } typeof e',
    'assigned before its declaration':
      '{ g = 5; function g(){} } { h = undefined; function h(){} } [g, typeof h].join()',
    'one named `let`': '{ function let(){} } typeof let',
  });
});

describe('an `eval` that needs what is around it', () => {
  sameAsNode({
    '`new.target`': (vm) => {
      const code = 'function f(){ return eval("new.target || (this.seen = 1)") } f(); seen';
      return [vm.runInNewContext(code, {}), 'seen' in globalThis];
    },
    'a private name':
      'class A { #a = 2; f(){ return eval("typeof absent + this.#a") } } new A().f()',
    'a syntax error': 'eval("return 1")',
    'a syntax error in a function': '(function(){ return eval("return 1") })()',
    'a syntax error of strict code': 'eval("\'use strict\'; 010")',
    'another `eval` of a `with`':
      'with ({ eval: (s) => 7 }) { [({ eval }).eval("5"), (0, eval)("5"), typeof eval].join() }',
    'the context’s own through a `with`': (vm) => {
      const code = 'with ({}) { (0, eval)("var made = 5"); [made, eval === globalThis.eval] }';
      return [vm.runInNewContext(code, {}), 'made' in globalThis];
    },
    'its text in a `with`': '(function(){ with ({}) { return { eval, a: eval } } }).toString()',
    'an optional call of no function': 'var q = 1; try { eval("q?.()") } catch (e) { e.message }',
  });
});

describe('`var` where a nearer scope has the name', () => {
  sameAsNode({
    'a `with` object': 'const o = {a: 1}; with (o) { var a = 2, b = 3 } [o.a, a, b]',
    'a `with` object, in an `eval`': 'const o = {a: 1}; with (o) { eval("var a = 2") } [o.a, a]',
    'a loop in a `with`':
      'const o = {i: 0}; with (o) { for (var i = 1; i < 3; i++); } [o.i, typeof i]',
    'a `catch` parameter': 'let r; try { throw 1 } catch (e) { var e = 2; r = e } [r, e]',
    'an anonymous function': 'let r; try { throw 1 } catch (e) { var e = () => 1; r = e.name } r',
  });
});

describe('the `Function` of a context', () => {
  sameAsNode({
    'its own prototype chain':
      '[Function instanceof Function, Function instanceof Object, Object.getPrototypeOf(Function) === Function.prototype]',
    'the other kinds, by the usual way to them': (vm) => {
      const context = vm.createContext({ v: 1 });
      return vm.runInContext(
        `[async function(){}, function*(){}, async function*(){}].map((f) => {
          const Kind = Object.getPrototypeOf(f).constructor;
          return [Kind === f.constructor, Kind('return typeof process + v') instanceof Kind, Kind.name];
        })`,
        context,
      );
    },
    'a variable of an `eval` without a value': (vm) => {
      const context = vm.createContext({});
      const seen = vm.runInContext('eval("var a; var b = 1"); ["a" in this, a]', context);
      return [seen, Object.keys(context)];
    },
    'the generator kind extends it':
      'const G = (function*(){}).constructor; [G instanceof Function, Object.getPrototypeOf(G) === Function]',
  });
});

describe('source text of an assigned function', () => {
  const text = (body: string) => `(function(){ ${body} }).toString()`;
  sameAsNode({
    'after a space': text('a = function(){ return 1 }'),
    'in parentheses': text('a = (function(){ return 1 })'),
    'after a comment': text('a = /* b */ () => 1'),
    'after a line comment': text('a = // b\n class {}'),
    'on another line': text('a\n=\n  () => (b = 1)'),
    'in a chain': text('a = b = c = () => (d = 1)'),
  });
});

describe('early errors of strict code', () => {
  sameAsNode({
    'an octal literal': '"use strict"; var a = 010',
    'a string that is no directive': (vm) =>
      ["'use strict' + 'x'; 010", "'use strict'.length\n010"].map((code) => {
        void new vm.Script(code);
        return vm.runInNewContext(code);
      }),
    'after another directive': "'use client'; 'use strict'; with ({}) {}",
    'after another directive, at construction': (vm) =>
      new vm.Script("'use client'\n'use strict'\nwith ({}) {}"),
    'a `with`, after a comment': "/* a */ // b\n'use strict'; with ({}) {}",
    'at construction': (vm) => new vm.Script('"use strict"; var public'),
  });
});

describe('code without spaces', () => {
  const keys = (code: string) => (vm: Vm) => {
    const context = vm.createContext({});
    return [vm.runInContext(code, context), Object.keys(context)];
  };
  sameAsNode({
    'a destructuring `const`': keys('const{x}={x:5};const[y]=[6]'),
    'a destructuring `let`': keys('let[x]=[5];let{y}={y:6}'),
    'a destructuring `var`': keys('var{x}={x:5};var[y]=[6]'),
    'a `var` a nearer scope takes': keys('try{throw 1}catch(e){var[e]=[2]}'),
    'the column after the `=`': (vm) => {
      const code = 'const a=new Error;let b=new Error;var c=new Error;d=new Error;[a,b,c,d]';
      const errors = vm.runInNewContext(code, {}, { filename: '/a.js' }) as Error[];
      return errors.map((error) => /a\.js:(\d+:\d+)/.exec(error.stack ?? '')?.[1]);
    },
  });
});

describe('a script that starts with comments', () => {
  const heads = {
    'a rule of slashes': `${'/'.repeat(3000)}\nvar x = 1;`,
    'many block comments': `${'/* a **/ '.repeat(3000)}\nvar x = "/*"; // */`,
    'comments between code': `var x = 1;${'/* a */ x = 2; // b\n'.repeat(1500)}`,
  };
  for (const [label, code] of Object.entries(heads))
    it(label, { timeout: 2000 }, () => {
      expect(() => new riftyVm.Script(code)).not.toThrow();
      expect(() => new riftyVm.Script(`${code}\n'use strict' 010`)).toThrow(SyntaxError);
      const text = `function f(x){ ${code}\n x = /* a */ 5; }`;
      expect(riftyVm.runInNewContext(`${text}; f.toString()`)).toBe(text);
    });
});

describe('names of top-level functions and of functions put on `this`', () => {
  const heads = (code: string) => (vm: Vm) =>
    frames(vm.runInNewContext(code, {}, { filename: '/a.js' }) as string).map((line) =>
      line.replace(/:\d+:\d+/g, ''),
    );
  sameAsNode({
    'a method the constructor makes':
      heads(`function Counter(){ this.add = function(){ return new Error().stack } }
      Counter.prototype.get = function(){ return this.add() }; new Counter().get()`),
    'a method another method makes': heads(
      'var o = { init(){ this.x = function(){ return new Error().stack } } }; o.init(); o.x()',
    ),
    'an async one': heads(
      'function A(){ this.go = async function(){ return new Error().stack } } var r; new A().go(); (function run(){ return new Error().stack })()',
    ),
    'the parts of a call site': (vm) => {
      const code = `Error.prepareStackTrace = (e, sites) => sites.slice(0, 2).map((s) => [s.getTypeName(), s.getMethodName()]);
        function A(){ this.go = function(){ return new Error().stack } } A.prototype.run = function(){ return this.go() };
        try { new A().run() } finally { delete Error.prepareStackTrace }`;
      return vm.runInNewContext(code, {});
    },
    'a class and a constructor in a variable':
      heads(`var F = function(){}; F.prototype.k = function(){ return new Error().stack }
      const G = class { k(){ return new F().k() } }; let H; H = class { k(){ return new G().k() } }; new H().k()`),
    'a circular structure of one':
      'const F = function(){}; var o = new F; o.o = o; JSON.stringify(o)',
    'a function named `__proto__`': 'q = (__proto__ = function(){}); q.name',
    'a circular structure': 'function Node1(){ this.self = this } JSON.stringify(new Node1)',
    'a read-only property':
      '"use strict"; function P(){} P.prototype = Object.freeze({ a: 1, constructor: P }); new P().a = 2',
    'a missing setter':
      '"use strict"; function P(){} Object.defineProperty(P.prototype, "x", { get(){} }); new P().x = 2',
  });
});

describe('whose `eval` a call gets', () => {
  sameAsNode({
    'inside `with (globalThis)`': 'with (globalThis) { eval("typeof Object") }',
    'there, with a local': '(function(){ var y = 2; with (globalThis) { return eval("y") } })()',
    'there, declaring': '(function(){ with (globalThis) { eval("var y = 3") } return y })()',
    'a `with` object of its own': 'with ({ eval: (text) => text + "!" }) eval("a + b")',
    "the context's own":
      'eval = (text) => text + "!"; [eval("a + b"), typeof eval, eval === globalThis.eval]',
    'nested ones':
      '(function(){ var a = 1; return eval("var b = 2; eval(\'var c = 3; [a, b, c].join()\')") })()',
    'a call in its argument':
      '(function(){ var a = 1; return eval([eval("a"), (0, eval)("typeof a")].join()) })()',
    'logical assignment':
      '[(eval ??= String) === eval, (eval ||= 1) === eval, (eval &&= eval) === eval]',
    'a sequence for its argument':
      'var n = 0; [eval((n++, "n += 2")), n, (function(){ return eval((n++, "typeof n"), n++) })(), n]',
    'the text of that':
      '(function(){ return eval((n++, "1"), n++) + eval( (0,1) /* a */ ) }).toString()',
    'its text':
      '(function f(eval2){ with (eval2) return [eval("1"), eval, { eval }, typeof eval, eval?.("2")] }).toString()',
    'taken away':
      'delete globalThis.eval; [typeof eval, (() => { try { eval("1") } catch (e) { return e.message } })()]',
  });
});

describe('writes that fail', () => {
  const readOnly = 'Object.defineProperty(this, "limit", { value: 1 });';
  const names = (vm: Vm, scripts: readonly string[]) => {
    const context = vm.createContext({});
    return scripts.map((code) => {
      try {
        return vm.runInContext(code, context);
      } catch (error) {
        return (error as Error).name;
      }
    });
  };
  sameAsNode({
    'strict, to a read-only property': (vm) =>
      ['limit++', 'limit += 2', '[limit] = [3]', 'for (limit of [1]);', 'eval("limit = 4")'].map(
        (code) => names(vm, [readOnly, `"use strict"; ${code}`, 'limit']),
      ),
    'sloppy, to a read-only property': `${readOnly} [limit++, limit += 2, limit = 5, limit]`,
    'its message': `"use strict"; ${readOnly} try { limit = 2 } catch (e) { e.message }`,
    'to a `let` whose destructuring threw': (vm) => names(vm, ['let { x } = null', 'x = 1', 'x']),
    'a script run by an initialiser': (vm) => {
      const context = vm.createContext({
        run: () => vm.runInContext('let { c } = { c: 3 }', context),
      });
      vm.runInContext('let { a, b } = (run(), { a: 1, b: 2 })', context);
      return vm.runInContext('a + b + c', context);
    },
    '`new.target` outside a function': (vm) => [
      names(vm, ['new.target', 'eval("new.target")', '(0, eval)("new.target")']),
      vm.runInNewContext('try { eval("new.target") } catch (e) { e.message }', {}),
      vm.runInNewContext('(function(){ return eval("typeof new.target") })()', {}),
    ],
  });
});

describe('sizes', () => {
  it('blocks of a block with many names compile in linear time', { timeout: 2000 }, () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `const v${i} = 1; if (v${i}) { }`);
    expect(riftyVm.runInNewContext(`{ ${lines.join('\n')}\n v1 }`)).toBe(1);
  });

  it('code too deep for the parser is a RangeError', () => {
    const deep = `${'('.repeat(100_000)}1${')'.repeat(100_000)}`;
    expect(() => riftyVm.runInNewContext(deep)).toThrow(RangeError);
  });
});

describe('source text of a long literal', () => {
  it('is read in linear time', { timeout: 2000 }, () => {
    const code = `(function(){ return String("${'a'.repeat(400_000)}") })`;
    expect(riftyVm.runInNewContext(`${code}.toString()`)).toBe(code.slice(1, -1));
  });
});

describe('the place of a syntax error', () => {
  const head = (read: (vm: Vm, code: string) => unknown) => (vm: Vm) =>
    [
      'var a = 1;\nlet b;\n  let c = = 3;\n',
      'let abc;\n\tlet abc',
      'a "b c"',
      'return 1',
      'var x = {',
      '"use strict"; with (a) {}',
    ].map((code) => {
      try {
        return read(vm, code);
      } catch (error) {
        return (error as Error).stack?.split('\n    at')[0];
      }
    });
  sameAsNode({
    runInContext: head((vm, code) =>
      vm.runInNewContext(code, {}, { filename: '/a.js', lineOffset: 10, columnOffset: 5 }),
    ),
    'a script without a name': head((vm, code) => vm.runInNewContext(code, {})),
    'new Script': head((vm, code) => new vm.Script(code, { filename: '/a.js' })),
    'an `eval` whose error the script catches': head((vm, code) =>
      vm.runInNewContext('try { eval(code) } catch (e) { e.stack.split("\\n    at")[0] }', {
        code,
      }),
    ),
  });
});

describe("the program's global", () => {
  const writes = [
    'var x = 1; y = 2; this.z = 3; function f(){} { function g(){} } globalThis.w = 4',
    'eval("var x = 1; y = 2; this.z = 3; function f(){} { function g(){} }")',
    '(0, eval)("var x = 1; y = 2; this.z = 3; function f(){} { function g(){} }")',
    'new Function("this.x = 1; y = 2; var z")(); (() => {}).constructor("this.x = 1; y = 2")()',
    '(function(){ return eval("new.target || (this.x = 1, y = 2)") })()',
    '(class { #p = 1; static m(q){ return eval("typeof y + q.#p; this.x = 1") } static t = this.m(new this) })',
    '[1].map(function(){ this.x = 1; y = 2 }); "a".replace(/a/, function(){ this.z = 1 })',
    '(function(){ var self = this; with (self) { x = 1; var y = 2 } })(); delete this.Array',
    'Object.defineProperty(this, "x", { value: 1 }); Reflect.set(globalThis, "y", 2); Array = 1',
    '(eval ??= String)("x = typeof process; var y = 1")',
    '(eval ||= String)("x = typeof process; var y = 1"); (eval &&= eval)("this.z = 1")',
    'with (globalThis) { eval("x = 1; var y = 2; this.z = 3"); (0, eval)("var w = 1"); (eval ??= 1)("var v = 1") }',
    'function r(){ try { new Function("return 1")() } catch {} r() } try { r() } catch {} var e = eval; e("x = 1; var y = 2")',
    'eval; [eval][0]("var x = 1"); ({ eval }).eval("var y = 1"); (true ? eval : 0)("var z = 1"); eval`1`',
    'try { with ({ get eval() { throw 1 } }) eval("1") } catch {} eval?.("var x = 1"); eval(...["var y = 1"])',
    'setTimeout2 = this; setTimeout2.x = 1; [x, y] = [1, 2]; for (z in { a: 1 }); y++',
  ];
  for (const code of writes)
    it(`is the same after ${code}`, () => {
      const before = Object.getOwnPropertyDescriptors(globalThis);
      riftyVm.runInNewContext(code);
      const after = Object.getOwnPropertyDescriptors(globalThis);
      expect(Reflect.ownKeys(after)).toEqual(Reflect.ownKeys(before));
      for (const key of Reflect.ownKeys(before))
        expect(after[key as 'Array'].value).toBe(before[key as 'Array'].value);
    });
});

describe('found in review', () => {
  sameAsNode({
    'the column after an `=` on the next line': (vm) => {
      const code =
        'var a\n  =new Error;const b //\n\n = new Error; var c = 1, d\n= [new Error, new Error]; [a, b, ...d]';
      const errors = vm.runInNewContext(code, {}, { filename: '/a.js' }) as Error[];
      return errors.map((error) => /a\.js:(\d+:\d+)/.exec(error.stack ?? '')?.[1]);
    },
    'a parameter default does not see the body': (vm) =>
      vm.runInNewContext(
        'function f(a = typeof x, b = () => typeof y){ let x; var y = 1; return [a, b()] } f()',
        {},
      ),
    '`eval` as a shorthand property': (vm) => {
      const context = vm.createContext({});
      const text = vm.runInContext(
        'const o = {eval}; o.eval("var made = 1"); [o.eval === eval, String(() => ({eval, a: {eval:eval}}))]',
        context,
      );
      return [text, Object.keys(context), Object.hasOwn(globalThis, 'made')];
    },
    'strict code gives a missing global a function': (vm) => {
      const context = vm.createContext({});
      const code = '"use strict"; f = () => 1; class A { static { b = this } } f() + typeof b';
      return [vm.runInContext(code, context), Object.keys(context)];
    },
    'strict code gives a missing global anything else': '"use strict"; f = {}',
    'an optional call of an absent function, in an `eval`': 'var f; [eval("f?.(1)")]',
    'the same of a local name':
      '(function(f, g){ return [eval("f?.(1)"), eval("g?.(1)"), f?.(1)] })(undefined, (x) => x)',
    'a call of an absent function, in an `eval`': 'var f; eval("f(1)")',
  });
});

describe('`.constructor` of a literal right after a keyword', () => {
  sameAsNode({
    return: '(function(){return[].constructor.name})()',
    typeof: 'typeof"".constructor',
    case: 'switch(String){case"a".constructor:1;break;default:2}',
    of: 'let r;for(const n of[[1].constructor.name])r=n;r',
    text: '(()=>{return[].constructor}).toString()',
  });
});

describe('the message of a failing name', () => {
  const globals = () => ({ q: {}, a: { b: {} }, none: undefined, k: 'z', f() {} });
  const seen = (error: unknown) => {
    const { message, stack = '' } = error as Error;
    // Node puts the failing line above it when the script itself throws.
    const head = stack.split('\n').find((line) => line.includes('Error: '));
    return { message, text: String(error), head, at: /a\.js:(\d+:\d+)/.exec(stack)?.[1] };
  };
  const thrown = (run: () => unknown) => {
    try {
      return run();
    } catch (error) {
      return seen(error);
    }
  };
  const statements = [
    'q()',
    'q(1)',
    'f()()',
    'q.r()',
    'q.r.s()',
    'a.b.c()',
    'q[k]()',
    'q?.r()',
    'q.r`x`',
    'new q()',
    'new q',
    'new q.X()',
    '(q && q.x)()',
    'missing()',
    'missing.x',
    'none.x',
    'undefined.x',
    'undefined()',
    'const {b} = none',
    'const {b} = undefined',
    'let b; ({b} = none)',
    'const {a: {b}} = q',
    'for (const b of q);',
    '[...q]',
    'none.x = 1',
    '1 in k',
    'class A extends k {}',
    '"use strict"; q.r()',
  ];
  const host = riftyVm as unknown as Vm;
  const options = { filename: '/a.js' };
  for (const statement of statements) {
    it(`${statement}, out of the script`, () => {
      const run = (vm: Vm) => thrown(() => vm.runInNewContext(statement, globals(), options));
      expect(run(host)).toEqual(run(nodeVm));
    });
    it(`${statement}, called later by the program`, () => {
      const run = (vm: Vm) => {
        const f = vm.runInNewContext(`(function(){ ${statement} })`, globals(), options);
        return thrown(f as () => unknown);
      };
      expect(run(host)).toEqual(run(nodeVm));
    });
    it(`${statement}, in a promise`, async () => {
      const run = (vm: Vm) =>
        (
          vm.runInNewContext(`(async()=>{ ${statement} })()`, globals(), options) as Promise<void>
        ).then(undefined, seen);
      expect(await run(host)).toEqual(await run(nodeVm));
    });
  }

  sameAsNode({
    'a name the code also writes by itself': 'var i = 0; i++; for (var j of [1, 2]); [i, j].join()',
    'a name a `with` and a direct `eval` read':
      'x = 1; x; with ({}) { x = 2; r = [x] } x = 3; x; r.push(eval("x")); r.join()',
    'names that are words elsewhere': 'let = 1; async = 2; yield = 3; async\nyield\nlet',
    'a name the context sees change': (vm) => {
      const context = vm.createContext({ n: 1 });
      const read = vm.runInContext('n; (function(){ return typeof n + n })', context) as () => void;
      context.n = 2;
      return [read(), Object.keys(context)];
    },
    'other writes to `undefined`':
      'let x = 0; [undefined, x] = [1, 2]; undefined++; for (undefined of [4]); [x, typeof undefined].join()',
    'writes to `undefined`': 'undefined = 1; r = [typeof undefined, undefined, {undefined}]; r',
  });
});

describe('lines without semicolons', () => {
  sameAsNode({
    'a script': 'n = 0\ninc = () => ++n\ninc()\ninc()\nvar a = n\na\n',
    'after a directive': '"use strict"\nString(1)',
    'a function': '(function(){ var a = Math\na.max(1, 2)\nString\nreturn 1 })()',
    'a block, a `switch` and a static block':
      '{ var a = String\nMath }\nswitch (1) { case 1: a\nMath\ncase 2: a\nMath }\nclass B { static { a\nMath } }\n5',
    'their text': '(function(){ a = 1\nb()\n;c()\nif (a) b()\nelse c()\nnew d\ne.f }).toString()',
  });
});
