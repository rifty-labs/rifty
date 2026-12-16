import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'esm',
  code: `
    import { promisify } from 'node:util';
    import zlib from 'node:zlib';

    const text = 'parity option-ignored fixture 🦊 ' + 'y'.repeat(60);
    const gzip = promisify(zlib.gzip);
    const gunzip = promisify(zlib.gunzip);
    const deflate = promisify(zlib.deflate);
    const inflate = promisify(zlib.inflate);

    const a = await gzip(text, {
      level: 9,
      memLevel: 8,
      strategy: 0,
      chunkSize: 1024,
    });
    console.log('gzip+knobs:', Buffer.from(await gunzip(a)).toString() === text ? 'roundtrip-ok' : 'MISMATCH');

    const b = await deflate(text, { level: 1, strategy: 0, info: false });
    console.log('deflate+knobs+info:false:', Buffer.from(await inflate(b)).toString() === text ? 'roundtrip-ok' : 'MISMATCH');
  `,
};

export default c;
