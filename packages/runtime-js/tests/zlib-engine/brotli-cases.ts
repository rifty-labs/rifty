/**
 * Brotli's comparison with Node v24.16.0, over the public API: quality × lgwin × mode, size hint,
 * lgblock, large window, flush and chunk sizes, dictionaries, corrupt and cut inputs, parameters. A
 * case is a function of a `node:zlib`; the same string from Node's and from rifty's is a match.
 * `brotli.test.ts` runs a sample, `tools/publishing/brotli-matrix.mjs` all of them.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as Zlib from 'node:zlib';
import { json, mixed, prng, random, text } from './corpus';
import { NODE_FIXTURES } from './harness';

export interface BrotliCase {
  readonly name: string;
  run(zlib: typeof Zlib): string | Promise<string>;
}
type Failure = Error & { code?: unknown; errno?: unknown };
type Part = readonly [data: Uint8Array | string, flush?: number];

export const digest = (b: Uint8Array) =>
  `${createHash('sha1').update(b).digest('hex').slice(0, 16)}:${b.length}`;
export const failureText = (e: unknown) => {
  const { name, code, errno, message } = e as Failure;
  return `${name} ${code} ${errno} ${message}`;
};
const attempt = (run: () => string): string => {
  try {
    return run();
  } catch (e) {
    return failureText(e);
  }
};

/** Bytes, their split into chunks, and `bytesWritten` of a stream fed `parts`. */
function streamed(stream: Zlib.BrotliCompress, parts: readonly Part[]): Promise<string> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    const seen = () => `${digest(Buffer.concat(out))} ${out.map((b) => b.length)}`;
    stream.on('data', (b: Buffer) => out.push(b));
    stream.on('error', (e) => resolve(`${failureText(e)} ${seen()}`));
    stream.on('end', () => resolve(`${seen()} ${stream.bytesWritten}`));
    let i = 0;
    const next = (): void => {
      const part = parts[i++];
      if (part === undefined) return void stream.end();
      const [data, flush] = part;
      stream.write(data, () => (flush === undefined ? next() : stream.flush(flush, next)));
    };
    next();
  });
}
const split = (b: Uint8Array, size: number, flush?: (i: number) => number | undefined): Part[] =>
  Array.from({ length: Math.ceil(b.length / size) }, (_, i) => [
    b.subarray(i * size, (i + 1) * size),
    flush?.(i),
  ]);

export function brotliCases(native: typeof Zlib): BrotliCase[] {
  const c = native.constants;
  const [Q, W, M] = [c.BROTLI_PARAM_QUALITY, c.BROTLI_PARAM_LGWIN, c.BROTLI_PARAM_MODE];
  const cases: BrotliCase[] = [];
  const add = (name: string, run: BrotliCase['run']) => void cases.push({ name, run });
  const compress = (name: string, input: Uint8Array, params: Record<number, number>) =>
    add(name, (zlib) => digest(zlib.brotliCompressSync(input, { params })));

  const inputs: Record<string, Uint8Array> = {
    empty: new Uint8Array(0),
    one: Buffer.from('a'),
    cyrillic: Buffer.from('Съешь же ещё этих мягких французских булок. '.repeat(400)),
    html: Buffer.from('<div class="a">the time of the people</div>\n'.repeat(120)),
    text: text(90_000),
    json: json(150_000),
    mixed: mixed(200_000),
    random: random(70_000),
    zero: new Uint8Array(300_000),
    floats: new Uint8Array(
      Float64Array.from({ length: 20_000 }, (_, i) => Math.fround(Math.sin(i / 50))).buffer,
    ),
    jpg: readFileSync(join(NODE_FIXTURES, 'test/fixtures/person.jpg')),
  };
  for (const [k, b] of Object.entries(inputs)) {
    for (let q = 0; q < 12; q++)
      for (const w of [10, 16, 17, 19, 22, 24])
        for (const m of [0, 1, 2])
          compress(`${k} q${q} w${w} m${m}`, b, { [Q]: q, [W]: w, [M]: m });
    for (const q of [1, 4, 5, 6, 9, 11])
      for (const size of [1, b.length, 1 << 20, 1 << 30])
        compress(`${k} q${q} hint${size}`, b, { [Q]: q, [c.BROTLI_PARAM_SIZE_HINT]: size });
    for (const q of [3, 5, 9, 11]) {
      for (const block of [0, 16, 18, 21, 24])
        compress(`${k} q${q} lgblock${block}`, b, { [Q]: q, [c.BROTLI_PARAM_LGBLOCK]: block });
      for (const w of q < 10 ? [22, 25, 30] : [22, 25])
        compress(`${k} q${q} large${w}`, b, {
          [Q]: q,
          [c.BROTLI_PARAM_LARGE_WINDOW]: 1,
          [W]: w,
        });
      for (const p of [1, 3])
        compress(`${k} q${q} npostfix${p}`, b, {
          [Q]: q,
          [c.BROTLI_PARAM_NPOSTFIX]: p,
          [c.BROTLI_PARAM_NDIRECT]: 4 << p,
        });
      compress(`${k} q${q} noliteral`, b, {
        [Q]: q,
        [c.BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING]: 1,
      });
    }
    add(`${k} default`, (zlib) => digest(zlib.brotliCompressSync(b)));
  }
  const big = Buffer.concat([text(700_000, 8), mixed(900_000, 9), json(700_000, 10)]);
  for (let q = 0; q < 12; q++)
    for (const w of [16, 22, 24]) compress(`big q${q} w${w} m0`, big, { [Q]: q, [W]: w });

  for (const k of ['html', 'text', 'json', 'random', 'mixed', 'zero'])
    for (const q of [0, 1, 3, 5, 6, 9, 11])
      for (const size of [777, 16_384, 65_536])
        for (const flush of [undefined, 0, 1, 3, 'every third'] as const)
          for (const chunkSize of [64, 16_384]) {
            const b = (inputs[k] as Uint8Array).subarray(0, chunkSize === 64 ? 20_000 : 120_000);
            if (b.length / size > 90) continue;
            const parts = split(b, size, (i) =>
              flush === 'every third' ? (i % 3 === 0 ? 1 : undefined) : flush,
            );
            add(`stream ${k} q${q} part${size} flush ${flush} chunk${chunkSize}`, (zlib) =>
              streamed(zlib.createBrotliCompress({ chunkSize, params: { [Q]: q } }), parts),
            );
          }

  for (const k of ['text', 'html', 'json'])
    for (const q of [1, 2, 5, 9, 11])
      add(`dictionary ${k} q${q}`, (zlib) => {
        const b = inputs[k] as Uint8Array;
        const options = { dictionary: b.subarray(0, 30_000), params: { [Q]: q } };
        const packed = zlib.brotliCompressSync(b, options);
        const without = attempt(() => digest(zlib.brotliDecompressSync(packed)));
        return `${digest(packed)} ${digest(zlib.brotliDecompressSync(packed, options))} ${without}`;
      });

  const rnd = prng(12_345);
  const upTo = (n: number) => Math.floor(rnd() * n);
  const packed = [
    ['html', 11],
    ['text', 5],
    ['json', 9],
    ['mixed', 1],
    ['random', 0],
    ['empty', 11],
    ['zero', 5],
    ['jpg', 6],
  ] as const;
  const decompress = (name: string, b: Uint8Array, options: Zlib.BrotliOptions = {}) =>
    add(name, (zlib) =>
      attempt(() => {
        const r = zlib.brotliDecompressSync(b, { ...options, info: true }) as unknown as {
          buffer: Buffer;
          engine: { bytesWritten: number };
        };
        return `${digest(r.buffer)} ${r.engine.bytesWritten}`;
      }),
    );
  for (const [k, q] of packed) {
    const b = native.brotliCompressSync(inputs[k] as Uint8Array, { params: { [Q]: q } });
    decompress(`decode ${k}`, b);
    decompress(`decode ${k} trailing`, Buffer.concat([b, Buffer.from('trailing')]));
    decompress(`decode ${k} maxOutputLength`, b, { maxOutputLength: 100 });
    decompress(`decode ${k} half, flushed`, b.subarray(0, b.length >> 1), {
      finishFlush: c.BROTLI_OPERATION_FLUSH,
    });
    for (let j = 0; j < 120; j++) {
      const t = Buffer.from(b);
      for (let n = 1 + upTo(3); n > 0; n--)
        t[upTo(Math.min(t.length, j < 60 ? 40 : t.length))]! ^= 1 << upTo(8);
      decompress(`decode ${k} corrupt${j}`, t);
    }
    for (let j = 0; j < 12; j++) decompress(`decode ${k} cut${j}`, b.subarray(0, upTo(b.length)));
    for (const size of [1, 7, 4096]) {
      if (b.length / size > 3000) continue;
      const chunkSize = size === 7 ? 64 : 16_384;
      add(`decode ${k} stream part${size}`, (zlib) =>
        streamed(zlib.createBrotliDecompress({ chunkSize }), split(b, size)),
      );
    }
  }
  for (let j = 0; j < 400; j++) {
    const at = upTo(60_000);
    decompress(`decode noise${j}`, (inputs.random as Uint8Array).subarray(at, at + 1 + upTo(200)));
  }

  const values = [0, 1, 2, 3, 5, 9, 10, 12, 15, 16, 24, 25, 30, 31, 120, -2, 1.5, true, 99_999];
  const html = native.brotliCompressSync(inputs.html as Uint8Array);
  for (let key = 0; key < 10; key++)
    for (const value of values as number[])
      for (const [way, b] of [
        ['Compress', inputs.html as Uint8Array],
        ['Decompress', html],
      ] as const)
        add(`param ${way} ${key}=${value}`, (zlib) =>
          attempt(() => digest(zlib[`brotli${way}Sync`](b, { params: { [key]: value } }))),
        );
  return cases;
}
