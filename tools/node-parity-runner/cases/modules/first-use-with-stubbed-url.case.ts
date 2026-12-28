import type { ParityCase } from '../../src/types.ts';

/** A test's stub of `URL` stays while the program first uses what rifty reads from a file (ADR-0640). The other files: `first-use-after-replaced-builtins`, `net/block-list-after-replaced-builtins`. */
export default {
  patchesSharedRealm: true,
  setup: { files: { 'typed.ts': 'const n: number = 1; module.exports = n;' } },
  code: `
    const fs = require('node:fs');
    const Module = require('node:module');
    fs.writeFileSync('a.txt', 'a');
    globalThis.URL = { createObjectURL() {} };
    const first = (what, use) => {
      let said;
      try { said = use(); } catch (error) { said = error.message; }
      console.log(what, said);
    };
    first('assert', () => {
      try { require('node:assert').equal(1, 2); } catch (error) { return error.code; }
    });
    first('vm', () => require('node:vm').runInNewContext('a + 1', { a: 1 }));
    first('domain', () => require('node:domain').create().run(() => 1));
    first('glob', () => fs.globSync('*.txt').join());
    first('crypto', () => require('node:crypto').scryptSync('a', 'b', 8, { N: 2 }).toString('hex'));
    first('source map', () => new Module.SourceMap({
      version: 3, sources: ['a.ts'], names: [], mappings: 'AACA', file: 'a.js',
    }).findEntry(0, 0).originalLine);
    first('typescript', () => require('./typed.ts'));
    first('hooks', () => typeof Module.registerHooks({ load: (url, context, next) => next(url, context) }).deregister);
  `,
} satisfies ParityCase;
