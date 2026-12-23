import type { ParityCase } from '../../src/types.ts';

// The program's first storage, made and entered in the body of a loop that already runs: the store
// stays with that loop, no job beside it reads it.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    let S;
    const g = () => S?.getStore() ?? '-';
    const wait = (n) => new Promise((r) => setTimeout(r, n));
    const seen = { beside: new Set() };
    const beside = () => { seen.beside.add(g()); };
    let chain = Promise.resolve();
    for (let i = 0; i < 40; i++) chain = chain.then(beside);
    const own = { [Symbol.asyncIterator]() { let i = 0; return { next: () => Promise.resolve({ value: ++i, done: i > 4 }) }; } };
    const slow = { [Symbol.asyncIterator]() { let i = 0; return { next: async () => { await wait(1); return { value: ++i, done: i > 4 }; } }; } };
    const loop = async (id, source) => {
      seen[id] = [];
      for await (const i of source) { if (i === 2) { S ??= new (require('node:async_hooks').AsyncLocalStorage)(); S.enterWith(id); } seen[id].push(g()); }
      seen[id].push('after', g());
    };
    const other = async () => { for (let i = 0; i < 20; i++) { await 0; beside(); await wait(1); beside(); } };
    Promise.all([loop('array', [1, 2, 3, 4]), other(), loop('own', own), loop('slow', slow), other(), chain]).then(() => {
      for (const [k, v] of Object.entries(seen)) console.log(k, [...v].join());
      console.log(g());
    });
  `,
};

export default c;
