import type { ParityCase } from '../../src/types.ts';

/**
 * A window of 2^30 on an input over one block: its ring buffer is over 2 GiB in one piece (ADR-0692).
 * The program's first Brotli call: after a smaller one the memory has grown already.
 */
const c: ParityCase = {
  code: `
    const zlib = require('node:zlib');
    const { createHash } = require('node:crypto');
    const c = zlib.constants;
    const packed = zlib.brotliCompressSync(Buffer.alloc(1e6, 'The quick brown fox. '), {
      params: {
        [c.BROTLI_PARAM_LARGE_WINDOW]: 1,
        [c.BROTLI_PARAM_LGWIN]: 30,
        [c.BROTLI_PARAM_QUALITY]: 5,
      },
    });
    console.log(packed.length, createHash('sha256').update(packed).digest('hex'));
  `,
};

export default c;
