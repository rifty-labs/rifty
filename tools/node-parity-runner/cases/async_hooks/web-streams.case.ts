import type { ParityCase } from '../../src/types.ts';

// A Node stream read back from its web form, by its reader and by `for await`.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const { once } = require('node:events');
    const { Readable } = require('node:stream');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore();
    const web = () => Readable.toWeb(Readable.from(['a', 'b']));
    const run = async () => {
      const seen = new Set();
      await once(Readable.fromWeb(web()).on('data', () => seen.add('data ' + g())), 'end');
      seen.add('end ' + g());
      for await (const _ of web()) seen.add('for await ' + g());
      const reader = web().getReader();
      while (!(await reader.read()).done) seen.add('read ' + g());
      return [...seen].join();
    };
    Promise.all(['a', 'b', 'c'].map((id) => S.run(id, run))).then((all) => console.log(all.join('\\n'), g()));
  `,
};

export default c;
