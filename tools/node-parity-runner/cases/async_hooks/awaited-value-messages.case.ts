import type { ParityCase } from '../../src/types.ts';

// The message of an awaited value the program cannot use, read before its stack is: what a handler
// logs or sends. `awaited-value-errors.case.ts` reads the stacks.
const c: ParityCase = {
  code: `
    const load = async (value) => value;
    const some = { x: 1 };
    const rows = {
      async 'object pattern'() { const { data } = await load(); },
      async 'object pattern, assigned'() { let data; ({ data } = await load()); },
      async 'no names'() { const {} = await load(null); },
      async parameter() { (({ data }) => data)(await load()); },
      async member() { (await load()).rows; },
      async 'member of a member'() { (await load(some)).y.z; },
      async method() { (await load(some)).x(); },
      async 'spread argument'() { load(...await load()); },
      async 'array pattern, assigned'() { let a; [a] = await load(); },
      async construct() { new (await load())(); },
      async 'in'() { 'a' in await load(); },
      async *yielded() { const { data } = yield; },
    };
    (async () => {
      for (const [name, row] of Object.entries(rows)) {
        try { const it = row(); if (it.next) { await it.next(); await it.next(); } else await it; }
        catch (error) { console.log(name + ':', error.message); }
      }
    })();
  `,
};

export default c;
