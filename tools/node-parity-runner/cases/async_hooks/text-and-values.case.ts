import type { ParityCase } from '../../src/types.ts';

// What a program sees of the promises and of the text it hands to the runtime.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const vm = require('node:vm');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore();
    const T = async (name, f) => { let r; try { r = await S.run('own', f); } catch (e) { r = 'threw ' + e; } console.log(name + ':', r, g()); };
    class P extends Promise {}
    (async () => {
      const own = new P((r) => r(1)), plain = Promise.resolve(1);
      console.log(P.resolve(own) === own, Promise.resolve(plain) === plain, Promise.resolve(own) === own, P.resolve(plain) === plain);
      let reads = 0;
      const broken = { get then() { reads++; throw 'read'; } };
      await T('await of a broken thenable', async () => { await broken; });
      await T('return of a broken thenable', async () => broken);
      await T('then of a broken thenable', () => Promise.resolve().then(() => broken));
      await T('resolve of a broken thenable', () => Promise.resolve(broken));
      console.log(reads);
      await T('eval of a sequence', () => eval((0, '2 + 2')));
      console.log(String(function f(x) { return eval((0, x)) + eval(g(x)); }));
      await (async function f(x) { function x() {} await 1; console.log(typeof x, typeof arguments[0]); })(1);
      await T('the hidden name, spelled', () => (0, eval)('(async () => { const \\\\u00AA = 3; await 1; return \\\\u{aa}; })()'));
      await T('eval of a call', () => eval(((a) => a)('2 + 2')));
      await T('eval in eval', () => eval("eval('(async () => { await 1; await null; return g() })()')"));
      await T('eval in an async eval', () => eval("(async () => { await 1; return eval('(async () => { await 1; await null; return g() })()') })()"));
      await T('eval in a script', () => { globalThis.gg = g; return vm.runInThisContext("eval('(async () => { await 1; await null; return gg() })()')"); });
      await T('vm.compileFunction', () => vm.compileFunction('return (async () => { await 1; await null; return g() })()', ['g'])(g));
      const timer = S.run('first', () => setTimeout(() => console.log('timer', g()), 1));
      await new Promise((r) => setTimeout(r, 5));
      S.run('second', () => timer.refresh());
      await new Promise((r) => setTimeout(r, 5));
      const early = S.run('first', () => setTimeout(() => console.log('early', g()), 5));
      S.run('second', () => early.refresh());
      S.run('third', () => early.ref());
    })();
  `,
};

export default c;
