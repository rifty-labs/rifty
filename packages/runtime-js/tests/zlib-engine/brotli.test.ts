/**
 * Brotli of node:zlib over the product engine (ADR-0692): bytes and errors against this Node's, what
 * a stream holds in the wasm memory and when it gives it back, and the turns of one-shot calls.
 */
import { readFileSync } from 'node:fs';
import * as native from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrotliEngine } from '../../src/zlib-engine/engine';
import { createBrotliBinding } from '../../src/zlib-engine/handle';
import { brotliCases, digest } from './brotli-cases';
import { random, text } from './corpus';

const { constants: C } = native;
const QUALITY = C.BROTLI_PARAM_QUALITY;
const LGWIN = C.BROTLI_PARAM_LGWIN;
const LARGE = C.BROTLI_PARAM_LARGE_WINDOW;
const MiB = 2 ** 20;
const OWNER = Symbol('owner_symbol');
const bytes = readFileSync(new URL('../../src/zlib-engine/generated/brotli.wasm', import.meta.url));

let zlib: typeof native;
let instances: WebAssembly.Instance[];
/** A realm of its own, and its engines' memories. */
beforeEach(async () => {
  vi.resetModules();
  instances = [];
  const Instance = new Proxy(WebAssembly.Instance, {
    construct(target, args) {
      const made = Reflect.construct(target, args) as WebAssembly.Instance;
      instances.push(made);
      return made;
    },
  });
  vi.stubGlobal('WebAssembly', {
    Module: WebAssembly.Module,
    Memory: WebAssembly.Memory,
    Instance,
  });
  const { loadBuiltin } = await import('../../src/builtins/index.ts');
  zlib = loadBuiltin('zlib') as unknown as typeof native;
});
afterEach(() => vi.unstubAllGlobals());

const held = () =>
  Math.max(...instances.map((i) => (i.exports.memory as WebAssembly.Memory).buffer.byteLength));
const turn = () => new Promise((resolve) => setImmediate(resolve));

describe('the same bytes and errors as Node', () => {
  const cases = brotliCases(native);
  // Every 29th, and each case that brings an axis value no case before it has.
  const seen = new Set<string>();
  const axis = /^(q|w|m|lgblock|large|npostfix|part|chunk)\d+$|^[a-z]+$/;
  const sample = cases.filter(({ name }, i) => {
    const news = name.split(' ').filter((word) => axis.test(word) && !seen.has(word));
    for (const word of news) seen.add(word);
    return i % 29 === 0 || news.length > 0;
  });

  it.each([0, 1, 2, 3])('part %i of the sample', { timeout: 60_000 }, async (part) => {
    const different: object[] = [];
    for (const [i, { name, run }] of sample.entries()) {
      if (i % 4 !== part) continue;
      const [node, rifty] = [await run(native), await run(zlib)];
      if (node !== rifty) different.push({ name, node, rifty });
    }
    expect(different).toEqual([]);
  });

  it('the classes have their names and are callable without new', () => {
    for (const name of ['BrotliCompress', 'BrotliDecompress'] as const) {
      const Class = zlib[name] as unknown as { (): unknown; name: string };
      expect(Class.name).toBe(name);
      expect(Class()).toBeInstanceOf(Class);
    }
  });
});

describe('a window that wasm32 memory cannot hold', () => {
  const make = (params: Record<number, number>) => () => zlib.createBrotliCompress({ params });

  it('is refused where the stream is made', () => {
    for (const quality of [10, 11, 12])
      for (const window of [28, 29, 30])
        expect(make({ [LARGE]: 1, [LGWIN]: window, [QUALITY]: quality })).toThrow(
          'Not implemented: zlib.BrotliCompress.BROTLI_PARAM_LGWIN',
        );
    expect(make({ [LARGE]: 1, [LGWIN]: 28 })).toThrow('Not implemented'); // quality 11 by default
    expect(instances).toEqual([]);
  });

  it('is not refused where it fits', { timeout: 60_000 }, () => {
    const input = text(20_000);
    for (const params of [
      { [LARGE]: 1, [LGWIN]: 27, [QUALITY]: 11 },
      { [LARGE]: 1, [LGWIN]: 30, [QUALITY]: 9 },
      { [LGWIN]: 24, [QUALITY]: 11 },
      { [LARGE]: 0, [LGWIN]: 24, [QUALITY]: 11 },
    ])
      expect(digest(zlib.brotliCompressSync(input, { params }))).toBe(
        digest(native.brotliCompressSync(input, { params })),
      );
  });

  // Its ring buffer is a little over 2 GiB in one piece from the second block on.
  it.each([3, 5, 9])('2^30 at quality %i, in a new process', { timeout: 60_000 }, (quality) => {
    const params = { [LARGE]: 1, [LGWIN]: 30, [QUALITY]: quality };
    const input = text(3_000_000);
    const right = digest(native.brotliCompressSync(input, { params }));
    expect(digest(zlib.brotliCompressSync(input, { params }))).toBe(right);
    expect(digest(zlib.brotliCompressSync(input, { params }))).toBe(right);
  });

  it('2^30 after a 2^29 stream that ended below one still open', { timeout: 60_000 }, async () => {
    const input = Buffer.alloc(3_000_000, 'hello world ');
    const params = (window: number) => ({ [LARGE]: 1, [LGWIN]: window, [QUALITY]: 5 });
    const written = async (window: number) => {
      const stream = zlib.createBrotliCompress({ params: params(window) }).resume();
      await new Promise<void>((resolve) => stream.write(input, () => stream.flush(resolve)));
      return stream;
    };
    const below = await written(29);
    const open = await written(22);
    await new Promise<void>((resolve) => below.close(resolve));
    expect(digest(zlib.brotliCompressSync(input, { params: params(30) }))).toBe(
      digest(native.brotliCompressSync(input, { params: params(30) })),
    );
    open.close();
  });

  it('is decompressed', { timeout: 60_000 }, () => {
    const input = text(20_000);
    const large = { params: { [C.BROTLI_DECODER_PARAM_LARGE_WINDOW]: 1 } };
    for (const [quality, window] of [
      [5, 30],
      [11, 28],
    ] as const) {
      const params = { [LARGE]: 1, [LGWIN]: window, [QUALITY]: quality };
      const packed = native.brotliCompressSync(input, { params });
      expect(digest(zlib.brotliDecompressSync(packed, large))).toBe(digest(input));
    }
  });
});

describe('what an open stream holds', () => {
  const input = text(2_000);
  const written = (stream: native.BrotliCompress, portion: Buffer) =>
    new Promise<void>((resolve) => stream.write(portion, () => stream.flush(() => resolve())));
  const collect = (stream: native.BrotliCompress) =>
    new Promise<string>((resolve) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => resolve(digest(Buffer.concat(chunks))));
    });
  /** Its state is allocated by the first block compressed, a flush, and grows with the next. */
  const opened = (params: Record<number, number> = {}, portions = [input]) => {
    const stream = zlib.createBrotliCompress({ params });
    const failed = new Promise<Error & { code?: string; errno?: number }>((resolve) =>
      stream.on('error', resolve),
    );
    const wrote = (async () => {
      for (const portion of portions) await written(stream, portion);
      return 'written';
    })();
    return { stream, first: Promise.race([failed, wrote]) };
  };

  // Up to 42 MiB each at the default quality and window, of wasm32's 4 GiB (compat zlib.md).
  it(
    '97 default streams that wrote 200 KB are open at once; the next fails, they go on',
    {
      timeout: 60_000,
    },
    async () => {
      const portions = [0, 1].map(() => Buffer.alloc(100_000, text(5_000)));
      const node = native.createBrotliCompress();
      const right = collect(node);
      for (const portion of portions) await written(node, portion);
      node.end('the end');
      const streams: { stream: native.BrotliCompress; all: Promise<string> }[] = [];
      const open = async () => {
        const { stream, first } = opened({}, portions);
        const all = collect(stream);
        const outcome = await first;
        if (outcome === 'written') streams.push({ stream, all });
        return outcome;
      };
      let last: unknown = 'written';
      while (last === 'written') last = await open();
      expect(streams.length).toBe(97);
      expect(last).toMatchObject({
        message: 'Compression failed',
        code: 'ERR_BROTLI_COMPRESSION_FAILED',
        errno: -1,
      });
      streams.pop()!.stream.close();
      await turn();
      expect(await open()).toBe('written');
      for (const { stream } of streams) stream.end('the end');
      expect(new Set(await Promise.all(streams.map(({ all }) => all)))).toEqual(
        new Set([await right]),
      );
    },
  );

  it('500 quality 11 streams in a row', { timeout: 60_000 }, async () => {
    for (let i = 0; i < 500; i++) {
      const { stream, first } = opened();
      expect(await first).toBe('written');
      stream.close();
    }
    expect(held()).toBeLessThan(100 * MiB);
  });

  const noise = Buffer.from(random(50_000));
  const ways: Record<string, () => Promise<unknown>> = {
    'close()': async () => {
      const { stream, first } = opened();
      await first;
      await new Promise((resolve) => stream.close(() => resolve(null)));
    },
    'destroy()': async () => {
      const { stream, first } = opened();
      await first;
      stream.destroy();
    },
    'destroy() during a write': async () => {
      const { stream, first } = opened();
      await first;
      stream.write(input);
      stream.destroy();
      for (let i = 0; i < 4; i++) await turn(); // the write's work and its callback come first
    },
    'its end': () =>
      new Promise((resolve) => {
        const stream = zlib.createBrotliCompress();
        stream.on('close', resolve).resume().end(input);
      }),
    'a one-shot call': () => new Promise((resolve) => zlib.brotliCompress(input, resolve)),
    'a sync call': async () => zlib.brotliCompressSync(input),
    'corrupt input': () =>
      new Promise((resolve) => {
        const stream = zlib.createBrotliDecompress().on('error', () => {});
        stream.on('close', resolve).end(noise);
      }),
    'corrupt input of a sync call': async () =>
      expect(() => zlib.brotliDecompressSync(noise)).toThrow(),
    'a dictionary stream': async () =>
      zlib.brotliCompressSync(input, { dictionary: random(50_000) } as native.BrotliOptions),
    'a refused parameter': async () =>
      expect(() =>
        zlib.createBrotliCompress({
          params: { [C.BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING]: 2 },
        }),
      ).toThrow(expect.objectContaining({ code: 'ERR_ZLIB_INITIALIZATION_FAILED' })),
    'reset()': async () => {
      const { stream, first } = opened();
      await first;
      stream.reset();
      stream.close();
    },
  };
  it.each(Object.keys(ways))('%s gives it back', { timeout: 60_000 }, async (way) => {
    const run = ways[way]!;
    for (let i = 0; i < 3; i++) await run();
    await turn();
    const settled = held();
    for (let i = 0; i < 60; i++) await run();
    await turn();
    expect(held()).toBe(settled);
  });
});

describe('a wasm memory that is full', () => {
  it.each([
    ['BrotliEncoder', 9, -1, 'ERR_BROTLI_COMPRESSION_FAILED', 'Compression failed'],
    ['BrotliDecoder', 8, -26, 'ERR__ERROR_ALLOC_RING_BUFFER_1', 'Decompression failed'],
  ] as const)('%s reports it as its codec does', (name, mode, errno, code, message) => {
    const engine = new BrotliEngine(bytes);
    const binding = createBrotliBinding(() => engine, setImmediate, setImmediate);
    const make = () => {
      const handle = new binding[name](mode);
      const errors: unknown[] = [];
      handle.onerror = (...error) => errors.push(error);
      const init = () =>
        handle.init(new Uint32Array(10).fill(0xffffffff), new Uint32Array(2), () => {});
      return { handle, errors, init };
    };
    const open = make();
    open.init();
    const { malloc } = engine.x;
    Object.defineProperty(engine, 'x', { value: { ...engine.x, malloc: () => 0 } });
    open.handle.writeSync(2, Buffer.from('x'), 0, 1, Buffer.alloc(64), 0, 64);
    expect(open.errors).toEqual([[message, errno, code]]);
    const late = make();
    expect(late.init).toThrow(
      expect.objectContaining({
        code: 'ERR_ZLIB_INITIALIZATION_FAILED',
        message: 'Initialization failed',
      }),
    );
    expect(late.errors).toEqual([
      ['Could not initialize Brotli instance', -1, 'ERR_ZLIB_INITIALIZATION_FAILED'],
    ]);
    Object.defineProperty(engine, 'x', { value: { ...engine.x, malloc } });
    const next = make();
    next.init();
    expect(next.errors).toEqual([]);
  });
});

describe('an allocation that fails inside the codec', () => {
  const MODES = { BrotliEncoder: 9, BrotliDecoder: 8 } as const;
  /** `write` of the whole input with FINISH: its output, or the code of its error. */
  const once = (
    engine: BrotliEngine,
    name: keyof typeof MODES,
    input: Buffer,
    quality?: number,
  ) => {
    const handle = new (createBrotliBinding(() => engine, setImmediate, setImmediate)[name])(
      MODES[name],
    );
    let failed: string | undefined;
    handle.onerror = (_message, _errno, code) => {
      failed = code;
    };
    const params = new Uint32Array(10).fill(0xffffffff);
    if (quality !== undefined) params[QUALITY] = quality;
    const [out, result] = [Buffer.alloc(400_000), new Uint32Array(2)];
    try {
      handle.init(params, result, () => {});
    } catch {
      return failed;
    }
    handle.writeSync(2, input, 0, input.length, out, 0, out.length);
    handle.close();
    return failed ?? digest(out.subarray(0, out.length - result[0]!));
  };

  // Any of its allocations may be the first that does not fit: never fewer bytes without an error.
  it.each([0, 1, 2, 4, 5, 9, 11, 'decoder'] as const)(
    'quality %s: Node’s bytes or an error',
    (q) => {
      const engine = new BrotliEngine(bytes);
      const input = text(300_000);
      const params = { [QUALITY]: q === 'decoder' ? 5 : q };
      const packed = native.brotliCompressSync(input, { params });
      const run = () =>
        q === 'decoder'
          ? once(engine, 'BrotliDecoder', packed)
          : once(engine, 'BrotliEncoder', input, q);
      const right = digest(q === 'decoder' ? input : packed);
      const got = new Set<string | undefined>();
      for (let room = 2 ** 14; room <= 2 ** 27; room *= 2) {
        const gap = engine.malloc(room);
        const rest: number[] = [];
        for (let size = 2 ** 30; size >= 2 ** 10; size /= 2)
          for (let at = engine.x.malloc(size); at !== 0; at = engine.x.malloc(size)) rest.push(at);
        engine.free(gap);
        got.add(run());
        for (const at of rest) engine.free(at);
        expect(run()).toBe(right); // and it recovers
      }
      const failure =
        q === 'decoder'
          ? /^ERR__ERROR_ALLOC_|^ERR_ZLIB_INIT/
          : /^ERR_BROTLI_COMPRESSION|^ERR_ZLIB_INIT/;
      expect([...got].filter((one) => one !== right && !failure.test(String(one)))).toEqual([]);
      expect(got.size).toBeGreaterThan(1);
    },
  );

  it('a window of 2^30 takes half the memory: a second stream at once fails', async () => {
    const params = { [LARGE]: 1, [LGWIN]: 30, [QUALITY]: 5 };
    const wrote = () =>
      new Promise((resolve) => {
        const stream = zlib.createBrotliCompress({ params }).on('error', resolve);
        stream.resume().write(text(3_000_000), () => stream.flush(() => resolve('written')));
      });
    expect(await wrote()).toBe('written');
    expect(await wrote()).toMatchObject({ code: 'ERR_BROTLI_COMPRESSION_FAILED' });
  });
});

describe('one-shot calls take turns', () => {
  const compress = (input: Uint8Array, params: Record<number, number>) =>
    new Promise<Buffer>((resolve, reject) =>
      zlib.brotliCompress(input, { params }, (e, r) => (e ? reject(e) : resolve(r))),
    );

  it('a hundred at once hold one state, and end in the order of the calls', async () => {
    const order: number[] = [];
    const sizes = Array.from({ length: 100 }, (_, i) => ((i * 7919) % 100) * 2_000 + 1);
    const input = text(200_001);
    const calls = sizes.map(async (size, i) => {
      const packed = await compress(input.subarray(0, size), { [QUALITY]: 5 });
      order.push(i);
      return digest(zlib.brotliDecompressSync(packed)) === digest(input.subarray(0, size));
    });
    expect((await Promise.all(calls)).every(Boolean)).toBe(true);
    expect(order).toEqual(sizes.map((_, i) => i));
    expect(held()).toBeLessThan(100 * MiB); // 1049 MiB when they all run side by side
  });

  it('a stream that waits for input or for its reader delays none', async () => {
    const waitsForInput = zlib.createBrotliDecompress();
    waitsForInput.write(native.brotliCompressSync(text(5_000)).subarray(0, 100));
    // One write that ends it, its output larger than the stream takes unread.
    const waitsForReader = zlib.createBrotliCompress({ chunkSize: 64, highWaterMark: 64 });
    waitsForReader.end(random(50_000));
    await turn();
    const packed = await compress(text(5_000), {});
    // The first stream's input depends on the call: it would never come if the call waited for it.
    const rest: Buffer[] = [];
    for await (const chunk of waitsForReader) rest.push(chunk as Buffer);
    expect(digest(zlib.brotliDecompressSync(Buffer.concat(rest)))).toBe(digest(random(50_000)));
    expect(digest(zlib.brotliDecompressSync(packed))).toBe(digest(text(5_000)));
    waitsForInput.destroy();
  });

  // The real clock beside test-zlib-brotli-16GB.js, whose timer counts turns (timer-by-turns.cjs).
  it('an unread stream stops when its buffer is full', { timeout: 60_000 }, async () => {
    const stream = zlib.createBrotliDecompress();
    try {
      stream.end(native.brotliCompressSync(Buffer.alloc(64 * MiB)));
      const more = (than: number, timeout: number) =>
        vi.waitFor(
          () => {
            expect(stream.readableLength / (16 * 1024), 'chunks unread').toBeGreaterThan(than);
          },
          { timeout },
        );
      await more(3, 30_000);
      await expect(more(4, 500), 'a fifth chunk within 500 ms').rejects.toThrow(
        'expected 4 to be greater than 4',
      );
    } finally {
      stream.destroy();
    }
  });

  it('a stream with much to write lets a call in between its writes', async () => {
    const ended: string[] = [];
    const stream = zlib.createBrotliCompress({ chunkSize: 64 }).resume();
    const end = new Promise((resolve) => stream.on('end', resolve)).then(() =>
      ended.push('stream'),
    );
    stream.end(random(50_000));
    await turn();
    await compress(text(5_000), {}).then(() => ended.push('call'));
    await end;
    expect(ended).toEqual(['call', 'stream']);
  });

  it('a callback that throws, or an engine that traps, does not stop the next', () => {
    const queue: (() => void)[] = [];
    const engine = new BrotliEngine(bytes);
    const later = (run: () => void) => void queue.push(run);
    const { BrotliEncoder } = createBrotliBinding(() => engine, later, later, OWNER);
    const ended: string[] = [];
    const call = (name: string, done: () => void) => {
      const handle = Object.assign(new BrotliEncoder(9), { [OWNER]: { cb: done } });
      const callback = () => {
        ended.push(name);
        done();
      };
      handle.init(new Uint32Array(10).fill(0xffffffff), new Uint32Array(2), callback);
      handle.write(2, Buffer.from(name), 0, name.length, Buffer.alloc(64), 0, 64);
    };
    call('throws', () => {
      throw new Error('from the callback');
    });
    call('traps', () => {});
    call('last', () => {});
    const real = engine.x.BrotliEncoderCompressStream;
    let works = 0;
    const x = {
      ...engine.x,
      BrotliEncoderCompressStream: (...args: Parameters<typeof real>) => {
        if (++works === 2) throw new Error('trap');
        return real(...args);
      },
    };
    Object.defineProperty(engine, 'x', { value: x });
    const thrown: string[] = [];
    while (queue.length > 0)
      try {
        queue.shift()!();
      } catch (e) {
        thrown.push((e as Error).message);
      }
    expect(thrown).toEqual(['from the callback', 'trap']);
    expect(ended).toEqual(['throws', 'last']);
  });
});
