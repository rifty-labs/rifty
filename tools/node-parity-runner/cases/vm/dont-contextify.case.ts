import type { ParityCase } from '../../src/types.ts';

/**
 * `vm.constants.DONT_CONTEXTIFY`: the context's global object is an ordinary object, handed out as it is,
 * the way jsdom 30 makes its window of it.
 */
export default {
  code: `
    const vm = require('node:vm');
    const { inspect } = require('node:util');
    const { DONT_CONTEXTIFY } = vm.constants;
    const make = (options) => vm.createContext(DONT_CONTEXTIFY, options);
    const row = (name, run) => {
      let value;
      try { value = run(); } catch (e) { value = 'throws ' + e.name + ' ' + (e.code ?? '') + ' ' + e.message; }
      console.log(name, '=>', value);
    };
    const flags = (object, name) => {
      const d = Object.getOwnPropertyDescriptor(object, name);
      return d && [typeof d.value, d.writable, d.enumerable, d.configurable].join();
    };
    const g = make();
    const run = (code) => vm.runInContext(code, g);
    const strict = (code, context = g) => vm.runInContext('"use strict";' + code, context);

    row('it is the global object', () => [
      vm.isContext(g), run('globalThis') === g, run('this') === g, g.globalThis === g, run('(function () { return this })()') === g,
      run('(0, eval)("this")') === g, run('new Function("return this")()') === g, vm.createContext(g) === g, make() === make(),
    ]);
    row('nothing enumerable', () => [Object.keys(g), inspect(g), JSON.stringify(g), Object.prototype.toString.call(g), flags(g, 'globalThis'), flags(g, 'Array')]);
    row('prototype', () => {
      const p = Object.getPrototypeOf(g);
      return [Object.getPrototypeOf(p) === g.Object.prototype, g instanceof g.Object, g.constructor === g.Object];
    });
    row('declarations', () => {
      run('var a = 1; let b = 2; const c = 3; function f() { return a } class K {} d = 4; this.e = 5');
      return [Object.keys(g), flags(g, 'a'), flags(g, 'f'), flags(g, 'd'), 'b' in g, 'K' in g, run('[a, b, c, d, e, f(), typeof K].join()')];
    });
    row('eval declares', () => { run('eval("var ev = 1; function ef() {}")'); return [flags(g, 'ev'), flags(g, 'ef')]; });
    row('delete', () => [run('delete a'), run('delete f'), run('delete d'), run('delete ev'), 'a' in g, 'd' in g, 'ev' in g]);
    row('delete in strict code', () => strict('delete globalThis.a'));
    row('redeclared', () => run('let a'));
    row('redeclared lexical', () => run('var b'));
    row('var again', () => { run('var a'); return g.a; });
    row('the host writes', () => { g.x = 5; const read = run('x += 1; x'); g.x += 1; return [read, run('x'), g.x]; });
    row('the host deletes', () => { delete g.x; return run('typeof x'); });
    row('no such name', () => run('nope'));
    row('no such name, strict write', () => strict('nope = 1'));
    row('no such name, strict function', () => strict('nope = () => {}'));

    Object.defineProperty(g, 'ro', { value: 1 });
    row('read-only', () => [run('ro = 2; ro'), run('delete ro')]);
    row('read-only, strict', () => strict('ro = 3'));
    row('read-only, a var', () => run('var ro = 4; ro'));
    row('read-only, a let', () => run('let ro = 5; ro'));
    Object.defineProperty(g, 'noSetter', { get: () => 1, configurable: true });
    row('no setter', () => run('noSetter = 2; noSetter'));
    row('no setter, strict', () => strict('noSetter = 2'));

    row('accessor', () => {
      const seen = [];
      Object.defineProperty(g, 'acc', { get() { seen.push(this === g); return 7; }, set(v) { seen.push(this === g, v); }, configurable: true });
      return [run('acc'), run('acc = 9'), run('acc++'), seen];
    });
    row('a setter that throws', () => {
      Object.defineProperty(g, 'bad', { set() { throw new RangeError('setter'); }, configurable: true });
      return strict('bad = 1');
    });
    row('a new prototype', () => {
      const names = new Proxy({}, { has: (_, k) => k === 'byId', get: (_, k) => (k === 'byId' ? 'element' : undefined) });
      const proto = Object.create(names, {
        inherited: { value: 1, writable: true },
        onload: { get() { return this === g; }, set(v) { this.loaded = v; } },
      });
      Object.setPrototypeOf(g, proto);
      const read = run('[byId, inherited, onload, typeof Object].join()');
      run('inherited = 2; onload = 3; var onload; byId = "own"');
      return [read, g.inherited, proto.inherited, g.loaded, flags(g, 'onload'), Object.hasOwn(g, 'byId'), Object.getPrototypeOf(g) === proto];
    });

    row('frozen', () => {
      const h = make();
      h.v = 1;
      Object.freeze(h);
      return [Object.isFrozen(h), vm.runInContext('v = 2; w = 3; Object.isFrozen(globalThis) + typeof w + v', h)];
    });
    for (const code of ['v = 1', 'w = 1', 'Array = 1'])
      row('frozen, strict: ' + code, () => { const h = make(); h.v = 0; Object.freeze(h); return strict(code, h); });
    for (const code of ['var q = 1', 'function q() {}', 'let q = 1; q', 'q = 1; typeof q'])
      row('not extensible: ' + code, () => { const h = make(); Object.preventExtensions(h); return vm.runInContext(code, h); });

    row('symbols', () => { g[Symbol.for('s')] = 1; return [run('globalThis[Symbol.for("s")]'), run('globalThis[Symbol.for("t")] = 2; 0'), g[Symbol.for('t')]]; });
    row('runInNewContext', () => vm.runInNewContext('globalThis.k = 1; var l = 2; this', DONT_CONTEXTIFY));
    row('Script', () => {
      const script = new vm.Script('var n = (globalThis.n ?? 0) + 1; n', { filename: '/s.js' });
      return [script.runInContext(g), script.runInContext(g), script.runInNewContext(DONT_CONTEXTIFY), vm.isContext(new vm.Script('this').runInNewContext(DONT_CONTEXTIFY))];
    });
    row('compileFunction', () => {
      const f = vm.compileFunction('late = 1; return [this === globalThis, typeof late, n]', [], { parsingContext: g });
      return [f(), g.late];
    });
    row('a frame', () => {
      try { vm.runInContext('\\nfunction page() { missing() }\\npage()', g, '/page.js'); } catch (e) { return e.stack.split('\\n').filter((line) => line.includes('    at ')).slice(0, 2).join(' | '); }
    });
    row('options', () => vm.runInContext('eval("1")', make({ codeGeneration: { strings: false } })));
    row('two contexts', () => { const [p, q] = [make(), make()]; vm.runInContext('var one = 1; let two = 2', p); return vm.runInContext('typeof one + typeof two', q); });
    row('a window of its own', () => {
      const w = make();
      Object.defineProperties(w, { window: { value: w }, document: { value: { title: 't' } } });
      return vm.runInContext('var app = 1; [window === globalThis, window.app, document.title, "app" in window].join()', w);
    });
  `,
} satisfies ParityCase;
