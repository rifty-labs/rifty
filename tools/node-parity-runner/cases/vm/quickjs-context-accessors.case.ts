import type { ParityCase } from '../../src/types.ts';

/** Accessors of a sandbox and of objects in it stay live: read and written on use, never copied. */
export default {
  code: String.raw`
const vm = require('vm');
const show = (n, f) => { let r; try { r = JSON.stringify(f()); } catch (e) { r = 'THROW ' + e.name + ': ' + e.message; } console.log(n, r); };
const ctx = (o) => vm.createContext(o); const run = (c, s) => vm.runInContext(s, c);
const kind = (o, k) => { const d = Object.getOwnPropertyDescriptor(o, k); return d && [typeof d.get, typeof d.set]; };
show('each read', () => { let n = 0; const w = ctx({ get now() { return ++n; } }); return [n, run(w, '[now, now].join()'), n, kind(w, 'now')]; });
show('unread', () => { let n = 0; const w = ctx({ get bad() { n++; throw new Error('read'); }, ok: 1 }); return [run(w, 'ok'), n]; });
show('throws', () => { const w = ctx({ get bad() { throw new Error('read'); } }); return [run(w, 'try { bad } catch (e) { [e.constructor === ReferenceError, e.message].join() }')]; });
show('self', () => { const w = ctx({ get self() { return this; }, k: 1 }); return [run(w, 'self.k'), run(w, 'self === globalThis'), run(w, 'self') === w]; });
show('fresh', () => { const w = { get next() { return { get next() { return w.next; }, v: 1 }; } }; ctx(w); return run(w, 'next.next.next.v'); });
show('nested', () => { let n = 0; const o = { get g() { return ++n; } }; const w = ctx({ o }); return [run(w, '[o.g, o.g].join()'), n, kind(o, 'g')]; });
show('nested throws', () => run(ctx({ o: { get bad() { throw new TypeError('nested'); } } }), 'try { o.bad } catch (e) { e.constructor.name + e.message }'));
show('nested this', () => { const o = { v: 1, get me() { return this; } }; const w = ctx({ o }); return [run(w, 'o.me === o'), run(w, 'o.me.v = 2; o.v'), o.v]; });
show('setter', () => { let v = 1; const w = ctx({ get x() { return v; }, set x(n) { v = n * 2; } }); return [run(w, 'x = 5; x'), v, w.x, kind(w, 'x')]; });
show('nested setter', () => { let v = 1; const o = { get x() { return v; }, set x(n) { v = n * 2; } }; const w = ctx({ o }); return [run(w, 'o.x = 5; o.x'), v, kind(o, 'x')]; });
show('no setter', () => { const w = ctx({ get x() { return 1; } }); return [run(w, 'x = 5; x'), run(w, '"use strict"; x = 6; x'), w.x]; });
show('keys', () => run(ctx({ get a() { return 1; }, b: 2 }), 'Object.keys(globalThis)').join());
show('deleted in the context', () => { const w = ctx({ get a() { return 1; } }); return [run(w, 'delete a; typeof a'), Object.keys(w)]; });
show('deleted outside', () => { const w = ctx({ a: 1, get b() { return 2; } }); run(w, 'a + b'); delete w.a; delete w.b; return [run(w, '[typeof a, typeof b].join()'), Object.keys(w)]; });
show('to a value', () => { const w = ctx({ get x() { return 1; } }); run(w, 'x'); Object.defineProperty(w, 'x', { value: 5, writable: true, enumerable: true, configurable: true }); return [run(w, 'x'), run(w, 'x = 6; x'), w.x]; });
show('to an accessor', () => { const w = ctx({ x: 1 }); run(w, 'x'); Object.defineProperty(w, 'x', { get: () => 8, enumerable: true, configurable: true }); return [run(w, 'x'), kind(w, 'x')]; });
show('another accessor', () => { const w = ctx({ get x() { return 1; } }); run(w, 'x'); Object.defineProperty(w, 'x', { get: () => 9, enumerable: true, configurable: true }); return run(w, 'x'); });
`,
} satisfies ParityCase;
