import type { ParityCase } from '../../src/types.ts';

// Async generators, and a `for await`, that ran before the program first read `AsyncLocalStorage`, then shared by
// requests: each reads its own store. In a file of its own: that first read is once in a realm.
const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    let S;
    const g = () => S.getStore() ?? '-';
    const log = (...a) => console.log(a.join(' '));
    const make = (l) => (async function* () { yield 0; try { yield 1; log(l, 'resumed', g()); await 1; log(l, 'resumed', g()); yield 2; } catch { log(l, 'catch', g()); } finally { log(l, 'finally', g()); } })();
    const left = (async function* () { try { yield 0; } finally { log('left', g()); await 1; log('left', g()); } })(), { next } = left; left.next();
    const its = { next: make('next'), return: make('return'), throw: make('throw') };
    Promise.all(Object.values(its).map((it) => it.next())).then(async () => {
      S = new (require('node:async_hooks').AsyncLocalStorage)();
      left.return(); S.enterWith('b'); // ended before the store its caller enters after
      await new Promise((r) => setTimeout(r));
      // A method taken off before: no store, never another caller's.
      const bound = (async function* () { yield 0; yield 1; console.log(g() === 'a'); yield 2; })(), early = next.bind(bound); await S.run('a', () => early()); await S.run('a', () => early());
      await S.run('b', () => { const r = early(); console.log(g() === 'a'); return r; });
      for (const [name, it] of Object.entries(its)) {
        await S.run('a', () => it.next());
        await S.run('b', () => it[name]());
        await S.run('c', () => it.return());
        await S.run('d', () => it.next());
      }
    });
  `,
};

export default c;
