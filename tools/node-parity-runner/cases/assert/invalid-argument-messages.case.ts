import type { ParityCase } from '../../src/types.ts';

/** The `Received …` of `assert` and `crypto` argument errors prints the value as Node's. */
const c: ParityCase = {
  code: `
    const assert = require('node:assert');
    const crypto = require('node:crypto');
    const calls = {
      throws: (v) => assert.throws(v),
      doesNotThrow: (v) => assert.doesNotThrow(v),
      randomBytes: (v) => crypto.randomBytes(v),
    };
    for (const name of Object.keys(calls))
      for (const v of [1, 's', "it's", null, undefined, {}, [], Object.create(null), 1n, Symbol('x'), -1, NaN, 2 ** 40]) {
        try { calls[name](v); console.log(name, 'no throw'); }
        catch (error) { console.log(name, error.code, error.message.split('\\n')[0]); }
      }
  `,
};

export default c;
