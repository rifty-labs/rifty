import type { ParityCase } from '../../src/types.ts';

// An async generator several requests share: what its body runs after a `next()`, `return()` or
// `throw()` reads the store of the request that called it, as in Node, `enterWith` inside included.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    async function* early() { yield 1; log('early', g()); await 1; log('early', g()); yield 2; }
    early.next = early.prototype.__proto__.next;
    const { AsyncLocalStorage } = require('node:async_hooks');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore() ?? '-';
    const log = (...a) => console.log(a.join(' '));
    const sleep = (n) => new Promise((r) => setTimeout(r, n));
    const plain = (l) => (async function* () { try { yield 1; log(l, 'resumed', g()); yield 2; } catch (e) { log(l, 'catch', g()); await 1; log(l, 'catch', g()); } finally { log(l, 'finally', g()); await 1; log(l, 'finally', g()); } })();
    const custom = (l) => ({ [Symbol.asyncIterator]() { let i = 0; return {
      next(v) { log(l, 'next', v, g()); return Promise.resolve({ value: i++, done: i > 2 }); },
      return(v) { log(l, 'return', typeof v, v, g()); return Promise.resolve({ value: v, done: true }); },
      throw(e) { log(l, 'throw', e, g()); return Promise.resolve({ value: 5, done: true }); } }; } });
    const outer = (l, inner) => (async function* () { try { const r = yield* inner; log(l, 'after', r, g()); await 1; log(l, 'after', g()); yield 7; } finally { log(l, 'finally', g()); } })();
    const by = (id, it, name = 'next', ...args) => S.run(id, () => it[name](...args));
    (async () => {
      let it = plain('return'); await by('a', it); await by('b', it, 'return');
      it = plain('return without a store'); await by('a', it); await it.return();
      it = plain('throw'); await by('a', it); await by('b', it, 'throw', 1);
      it = plain('next, return'); await by('a', it); await by('b', it); await by('c', it, 'return');
      it = plain('break'); await by('a', it); await S.run('b', async () => { for await (const _ of it) break; log('b', g()); });
      it = plain('return, queued'); by('a', it); by('b', it); await by('c', it, 'return');
      for (const v of [undefined, 5, sleep(1), { then(r) { log('then', g()); r(7); } }]) {
        it = plain('return of a value'); await by('a', it);
        log(JSON.stringify(await by('b', it, 'return', v)), JSON.stringify(await it.return(v)));
      }
      it = plain('return of a rejection'); await by('a', it); await by('b', it, 'return', Promise.reject(8)).catch((e) => log('rejected', e));
      it = outer('yield*', custom('yield*')); await by('a', it, 'next', 1); await by('b', it, 'next', 2); await by('c', it, 'next', 3); await by('d', it, 'return', 4);
      it = outer('yield*, return', custom('yield*, return')); await by('a', it); log(JSON.stringify(await by('b', it, 'return', 'v')));
      it = outer('yield*, throw', custom('yield*, throw')); await by('a', it); log(JSON.stringify(await by('b', it, 'throw', 'v'))); await by('c', it, 'return');
      it = outer('yield* of a generator', plain('inner')); await by('a', it); await by('b', it); await by('c', it, 'return');
      it = outer('yield* of an array', [0]); await by('a', it); await by('b', it); await by('c', it, 'return');

      it = outer('yield* of an array, throw', [0]); await by('a', it); await by('b', it, 'throw', 1).catch((e) => log(e.name, g()));
      it = plain('return of a frozen promise'); await by('a', it); await by('b', it, 'return', Object.freeze(Promise.resolve(1)));
      it = (async function* () { for (let i = 0; i < 4; i++) { log('queued', i, g()); await 1; log('queued', i, g()); yield i; } })();
      await Promise.all([by('a', it), by('b', it), by('c', it)]); await by('d', it);
      it = outer('yield* of an array, queued', [0, 1, 2]); await Promise.all([by('a', it), by('b', it)]); await by('c', it); await by('d', it);

      // Only that no other caller's store is read: rifty has none for this one.
      it = plain('return of a lazy value, queued'); by('a', it); await by('b', it, 'return', { then(r) { log('b', g() === 'b'); r(1); } });
      it = early(); const next = early.next.bind(it); await S.run('a', () => next());
      await S.run('b', () => { const r = next(); log('bound before the store', g()); return r; }); log('after', g());

      const enters = {
        first: async function* () { S.enterWith('G'); yield 1; yield 2; },
        'after an await': async function* () { await 1; S.enterWith('G'); yield 1; await 1; yield 2; },
        'between yields': async function* () { yield 1; S.enterWith('G'); yield 2; S.enterWith('H'); await 1; yield 3; },
        'in finally': async function* () { try { yield 1; } finally { S.enterWith('F'); } },
        'then throws': async function* () { yield 1; S.enterWith('T'); throw 1; },
      };
      for (const [l, G] of Object.entries(enters)) {
        await S.run('c', async () => { try { for await (const _ of G()) log(l, 'for', g()); } catch { log(l, 'catch', g()); } log(l, 'after', g()); await 1; log(l, 'after', g()); });
        await S.run('c', async () => { for await (const _ of G()) break; log(l, 'break', g()); });
        await S.run('c', async () => { try { for await (const _ of outer(l, G())) log(l, 'yield*', g()); } catch {} log(l, 'yield*, after', g()); });
        it = G();
        const seen = { a: [], b: [], c: [] };
        await Promise.all(Object.keys(seen).map((id) => S.run(id, async () => {
          try { for await (const _ of it) { seen[id].push(g()); await sleep(1); seen[id].push(g()); } } catch { seen[id].push('caught', g()); }
          seen[id].push('end', g());
        })));
        log(l, JSON.stringify(seen), g());
      }
    })();
  `,
};

export default c;
