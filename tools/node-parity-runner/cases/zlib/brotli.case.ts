import type { ParityCase } from '../../src/types.ts';

/** Bytes, chunks and errors of `node:zlib`'s Brotli (ADR-0692). */
const c: ParityCase = {
  code: `
    const zlib = require('node:zlib');
    const { pipeline } = require('node:stream/promises');
    const { promisify } = require('node:util');
    const { createHash } = require('node:crypto');
    const show = (b) => b.length + ':' + createHash('sha256').update(b).digest('hex').slice(0, 16);
    const err = (e) => [e.name, e.code, e.errno, e.message].join(' ');

    const c = zlib.constants;
    const text = Buffer.from('Съешь же ещё этих мягких французских булок. The time of the people. '.repeat(700));
    const noise = Buffer.from(Array.from({ length: 20000 }, (_, i) => (i * i * 31 + i * 7) >> 3));
    const attempt = (name, f) => {
      try {
        console.log(name, show(f()));
      } catch (e) {
        console.log(name, err(e));
      }
    };
    const collect = (stream) =>
      new Promise((resolve) => {
        const out = [];
        stream.on('data', (b) => out.push(b));
        stream.on('error', (e) => resolve(err(e) + ' after ' + show(Buffer.concat(out))));
        stream.on('end', () => resolve(show(Buffer.concat(out)) + ' in ' + out.length));
      });

    (async () => {
      const packed = zlib.brotliCompressSync(text);
      for (const quality of [0, 1, 4, 5, 9, 11])
        for (const input of [text, noise, Buffer.alloc(0)])
          attempt('quality ' + quality, () =>
            zlib.brotliCompressSync(input, {
              params: { [c.BROTLI_PARAM_QUALITY]: quality, [c.BROTLI_PARAM_SIZE_HINT]: input.length },
            }),
          );
      attempt('decompress', () => zlib.brotliDecompressSync(packed));
      attempt('corrupt', () => zlib.brotliDecompressSync(noise));
      attempt('cut', () => zlib.brotliDecompressSync(packed.subarray(0, 60)));
      attempt('trailing', () => zlib.brotliDecompressSync(Buffer.concat([packed, noise])));
      attempt('too large', () => zlib.brotliDecompressSync(packed, { maxOutputLength: 10 }));
      attempt('bad parameter', () => zlib.brotliCompressSync('x', { params: { 9999: 1 } }));
      attempt('bad value', () =>
        zlib.brotliCompressSync('x', { params: { [c.BROTLI_PARAM_LARGE_WINDOW]: 5 } }),
      );
      attempt('decoder value', () =>
        zlib.brotliDecompressSync(packed, { params: { [c.BROTLI_DECODER_PARAM_LARGE_WINDOW]: 7 } }),
      );
      // Over one block: its ring buffer is over 2 GiB in one piece (ADR-0692).
      attempt('window 2^30', () =>
        zlib.brotliCompressSync(Buffer.alloc(1e6, text), {
          params: {
            [c.BROTLI_PARAM_LARGE_WINDOW]: 1,
            [c.BROTLI_PARAM_LGWIN]: 30,
            [c.BROTLI_PARAM_QUALITY]: 5,
          },
        }),
      );
      attempt('dictionary', () => zlib.brotliCompressSync(text, { dictionary: text.subarray(0, 900) }));

      const compress = promisify(zlib.brotliCompress);
      const decompress = promisify(zlib.brotliDecompress);
      const many = await Promise.all([1, 2, 3, 4, 5].map((n) => compress(text.subarray(0, n * 9000))));
      console.log('one-shots', many.map(show).join());
      console.log('back', (await Promise.all(many.map((b) => decompress(b)))).map(show).join());
      await decompress(noise).catch((e) => console.log('rejects', err(e)));

      const stream = zlib.createBrotliCompress({ chunkSize: 1024 });
      const whole = collect(stream);
      stream.write(text.subarray(0, 3000));
      await new Promise((resolve) => stream.flush(resolve));
      console.log('flushed', stream.bytesWritten, stream.readableFlowing);
      stream.write(text.subarray(3000, 30000));
      stream.end(noise);
      console.log('stream', await whole);
      const cut = zlib.createBrotliDecompress();
      const failed = collect(cut);
      cut.end(packed.subarray(0, 40));
      console.log('cut stream', await failed);
      const [first, second] = [zlib.createBrotliCompress(), zlib.createBrotliDecompress()];
      const back = collect(second);
      first.end(text);
      await pipeline(first, second);
      console.log('two linked', await back);
    })();
  `,
};

export default c;
