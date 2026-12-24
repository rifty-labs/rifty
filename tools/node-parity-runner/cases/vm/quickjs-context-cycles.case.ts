import type { ParityCase } from '../../src/types.ts';

/**
 * A sandbox that leads back to itself (a DOM window's `window.window`, happy-dom's `new Window()`):
 * the context object read off itself is the context's global, any other cycle is itself.
 */
export default {
  code: String.raw`
globalThis.__RIFTY_VM_ENGINE = 'quickjs';
const vm = require('vm');
const show = (n, f) => { let r; try { r = JSON.stringify(f()); } catch (e) { r = 'THROW ' + e.name + ': ' + e.message; } console.log(n, r); };
const ctx = (o) => vm.createContext(o); const run = (c, s) => vm.runInContext(s, c);
const windowed = (w = {}) => { w.window = w; ctx(w); return w; };
show('self', () => { const w = windowed(); return [run(w, '1+1'), w.window === w, Object.keys(w)]; });
show('self live', () => { const w = windowed({ n: 1 }); return [run(w, 'window.n'), run(w, 'window.x = 5; x'), w.x, run(w, 'y = 6; window.y'), run(w, 'var z = 7; window.z'), run(w, 'window.window === window')]; });
show('self is the global', () => run(windowed(), "[window === globalThis, window === this, 'Array' in window, window instanceof Object, Object.keys(window)].join()"));
show('self as globalThis', () => { const w = {}; w.globalThis = w; w.global = w; ctx(w); return [run(w, 'globalThis.p = 1; global.p'), w.p, w.globalThis === w, Object.keys(w)]; });
show('self delete', () => { const w = windowed({ a: 1 }); return [run(w, 'delete window.a; typeof a'), 'a' in w]; });
show('self out', () => { const w = windowed(); w.is = (x) => x === w; return [run(w, 'window') === w, run(w, '({ in: window })').in === w, run(w, 'is(window)')]; });
show('self kept', () => { const w = windowed(); run(w, 'kept = globalThis; nested = { g: globalThis }'); return [w.window === w, w.kept === w, w.nested.g === w]; });
show('class', () => { class W { constructor() { this.window = this; this.self = this; this.k = 3; } } const w = ctx(new W()); return run(w, '[window.k, self === window, k]'); });
show('child', () => { const w = { a: {} }; w.a.up = w; ctx(w); return [run(w, 'a.up.a === a'), run(w, 'a.up.q = 3; q'), w.q, w.a.up === w]; });
show('inner', () => { const a = { v: 1 }; a.me = a; const w = ctx({ a }); return [run(w, 'a.me === a'), run(w, 'a.me.v = 9; a.v'), a.v, a.me === a, w.a === a]; });
show('array', () => { const l = [1]; l.push(l); const w = ctx({ l }); return [run(w, 'l[1] === l'), run(w, 'l[1].push(2); l.length'), l.length, l[1] === l]; });
show('pair', () => { const a = {}; const b = { a }; a.b = b; const w = ctx({ a, b }); return [run(w, 'a.b === b && b.a === a'), run(w, 'b.a.t = 1; a.t'), a.t]; });
for (const n of [100, 20000]) show('ring ' + n, () => {
  const first = { i: 0 }; let last = first;
  for (let i = 1; i < n; i++) { last.next = { i }; last = last.next; }
  last.next = first;
  const w = ctx({ first });
  return [run(w, 'let c = 0, o = first; do { c++; o = o.next; } while (o !== first); c'), run(w, 'first.next.i = 77; 1'), first.next.i, last.next === first];
});
show('again', () => { const w = windowed({ a: 1 }); run(w, 'b = 2'); return [ctx(w) === w, run(w, 'a + b'), vm.isContext(w), w.window === w]; });
show('in another', () => { const a = {}; a.me = a; ctx(a); const b = { a }; b.b = b; ctx(b); return [run(b, 'a.me === a'), run(a, 'q = 1; me.q'), a.me === a, b.a === a]; });
show('throw', () => { const w = windowed(); try { run(w, 'window.p = 1; throw new Error("x")'); } catch (e) { return [e.message, w.p, w.window === w]; } });
show('new context', () => { const w = { v: 1 }; w.w = w; return [vm.runInNewContext('w.w.v + 1; w.n = 2', w), w.n]; });
show('argument', () => { const w = windowed(); w.f = () => w; return [run(w, '(x) => x')(w) === w, run(w, 'f() === globalThis')]; });
// The copy in and the copy back visit an object's keys in order, a child whole before its parent's next key.
show('getter order', () => { let i = 0; const f = () => ({ get n() { return ++i; }, set n(v) {} }); return run(ctx({ a: [f(), f()] }), '[a[0].n, a[1].n].join()'); });
show('getter calls the context', () => { const w = windowed(); const sum = run(w, '(a) => a.length'); w.cart = { items: [1, 2, 3], get n() { return sum(this.items); }, set n(v) {} }; return run(w, 'cart.n'); });
show('getter runs the context', () => { const w = windowed(); w.t = { a: { v: 4 }, get x() { delete this.x; return run(w, 't.a.v'); } }; return run(w, 't.x'); });
show('setter order', () => { const log = []; const o = { k: {} }; for (const [on, n] of [[o.k, 'b'], [o, 'c']]) { let v = 0; Object.defineProperty(on, n, { get: () => v, set: (x) => { log.push(n); v = x; }, enumerable: true }); } run(ctx({ o }), 'o.k.b = 2; o.c = 2'); return log; });
show('setter reads the change', () => { const cur = { x: 0 }; const p = { x: 0 }; const s = { len: 0, get pos() { return cur; }, set pos(v) { this.len = v.x; } }; run(ctx({ s, p }), 'p.x = 3; s.pos = p'); return s.len; });
show('built-in replaced', () => { const w = windowed({ JSON, Math: 1 }); run(w, 'JSON = { parse: () => 3 }; Math = 5'); return run(w, '[JSON.parse(), Math].join()'); });
show('disposer', () => { const w = {}; const o = { w, n: 0, [Symbol.dispose]() { this.n++; } }; w.o = o; ctx(w); run(w, 'o.n = 4; o[Symbol.dispose]()'); return [o.w === w, o.n]; });
show('two names, then an argument', () => { const w = { k: 1 }; w.window = w; w.self = w; w.getWindow = () => w; ctx(w); run(w, '(function (window) { return window.k; })')(w); run(w, 'getWindow(); 1'); run(w, 'k = 2; 1'); return [run(w, '[self === window, window === globalThis, k].join()'), w.k, w.self === w]; });
show('disposer, slot replaced', () => { const w = {}; w.o = { w, [Symbol.dispose]() { this.n = this.w; } }; ctx(w); run(w, 'o.w = 42; o[Symbol.dispose]()'); return w.o.n; });
show('array with keys', () => { class L extends Array { *keys() { yield 'a'; } } const l = new L(); l.push({ id: 5 }); const rows = Object.assign([{ id: 1 }, { id: 2 }], { keys: ['id'] }); const w = windowed({ rows, l }); return [run(w, 'rows.map((r) => r.id).join() + l[0].id'), l.length]; });
show('failed copy, then a delete', () => { const t = { x: 42, l: [1, 2], get bad() { throw new Error('read'); } }; const w = windowed({ t }); try { run(w, '1'); } catch {} delete t.x; delete t.bad; return [run(w, '"x" in t'), 'x' in t]; });
show('failed copy, then a shorter array', () => { const rows = [{ id: 1 }, { get id() { throw new Error('read'); } }]; const w = windowed({ rows }); try { run(w, '1'); } catch {} rows.pop(); return [run(w, 'rows.map((r) => r.id).join() + ":" + rows.length'), rows.length]; });
show('script', () => { const w = windowed(); return [new vm.Script('window.s = 1; s').runInContext(w), w.s]; });
`,
} satisfies ParityCase;
