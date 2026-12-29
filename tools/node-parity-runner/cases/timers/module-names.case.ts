/** The names `node:timers` and `node:timers/promises` have, no more: `queueMicrotask` is the global's only. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    for (const id of ['node:timers', 'node:timers/promises'])
      console.log(id, Reflect.ownKeys(require(id)).map(String).sort().join());
    import('node:timers').then((names) => console.log(Object.keys(names).sort().join()));
  `,
};

export default c;
