import type { ParityCase } from '../../src/types.ts';

// Only io's host exports accept these callback-free calls.
export default {
  code: `
    const s = require('node:stream');
    for (const call of [
      () => s.finished(new s.PassThrough()),
      () => s.pipeline(s.Readable.from(['hello']), new s.PassThrough()),
    ]) {
      try { call(); } catch (err) { console.log(err.code); }
    }
  `,
  expected: 'ERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE',
} satisfies ParityCase;
