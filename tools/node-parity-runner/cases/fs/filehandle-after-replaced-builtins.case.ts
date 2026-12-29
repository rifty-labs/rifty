import type { ParityCase } from '../../src/types.ts';

/** The class of `FileHandle` is a file's (ADR-0640), read by the first `open`: after the program's own built-ins. */
export default {
  patchesSharedRealm: true,
  code: `
    const fs = require('node:fs');
    fs.writeFileSync('a.txt', 'a');
    const kept = { Symbol, FinalizationRegistry, Set, defineProperty: Object.defineProperty };
    const replaced = () => { throw Error('replaced'); };
    globalThis.Symbol = globalThis.FinalizationRegistry = globalThis.Set = Object.defineProperty = replaced;
    const opening = fs.promises.open('a.txt');
    Object.defineProperty = kept.defineProperty;
    globalThis.Symbol = kept.Symbol;
    globalThis.FinalizationRegistry = kept.FinalizationRegistry;
    globalThis.Set = kept.Set;
    opening.then(async (handle) => {
      console.log(handle.constructor.name, await handle.readFile('utf8'));
      await handle.close();
    }).catch((error) => console.log(error.message));
  `,
} satisfies ParityCase;
