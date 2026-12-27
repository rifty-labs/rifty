/**
 * `zlib.wasm` as a file (ADR-0640): what reads it, what a missing or broken one says in each form
 * of the API, and that the next call reads again; `brotli.wasm` the same (ADR-0692). Oracle for the
 * bytes: node:zlib.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as native from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zlibWasmBytes } from '../../src/zlib-engine/wasm-bytes';

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
const FILE = fileURLToPath(new URL('../../src/zlib-engine/generated/zlib.wasm', import.meta.url));
const CRYPTO_FILE = fileURLToPath(
  new URL('../../src/node-crypto/generated/node-crypto.wasm', import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), 'zlib-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let zlib: typeof native;
let directory: string;
const put = (bytes: Uint8Array, file = 'zlib.wasm') => writeFileSync(join(directory, file), bytes);
const BROTLI = readFileSync(
  new URL('../../src/zlib-engine/generated/brotli.wasm', import.meta.url),
);
const { bytes: BROTLI_MODULE_SIZE } = JSON.parse(
  readFileSync(new URL('../../src/zlib-engine/generated/sources.json', import.meta.url), 'utf8'),
).brotli.wasm;
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(root, 'at-'));
  (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = directory;
  const { loadBuiltin } = await import('../../src/builtins/index.ts');
  zlib = loadBuiltin('zlib') as unknown as typeof native;
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL];
});

const input = Buffer.from('payload '.repeat(200));
const failure = (reason: string) =>
  `rifty: node:zlib could not load zlib.wasm (${directory}/zlib.wasm): ${reason}`;
const whatToDo =
  'Serve @riftydev/runtime-js/zlib.wasm there, or set globalThis.__RIFTY_ASSETS_URL in the worker to the directory that has it';

describe('zlib.wasm', () => {
  it('is read by the first operation, not by require, a stream object or a constant', () => {
    const streams = [zlib.createGzip(), zlib.createInflate(), zlib.createUnzip()];
    expect(zlib.constants.Z_FINISH).toBe(native.constants.Z_FINISH);
    for (const stream of streams) stream.close();
    expect(() => zlib.gzipSync(input)).toThrow(failure('ENOENT'));
    put(readFileSync(FILE));
    expect(zlib.gzipSync(input).equals(native.gzipSync(input))).toBe(true);
    // Compiled once: the file is not asked for again.
    rmSync(join(directory, 'zlib.wasm'));
    expect(zlib.crc32(input)).toBe(native.crc32(input));
    expect(zlib.gunzipSync(native.gzipSync(input)).equals(input)).toBe(true);
  });

  it.each([
    ['an HTML fallback page', Buffer.from('<!doctype html>'), 'WebAssembly.Module(): '],
    ['a cut file', readFileSync(FILE).subarray(0, 30_000), 'WebAssembly.Module(): '],
    ['an empty file', Buffer.alloc(0), 'WebAssembly.Module(): '],
    [
      'a file cut between its sections',
      readFileSync(FILE).subarray(0, 88),
      'no rifty:zlib in it: ',
    ],
    ["another release's file, the module alone", zlibWasmBytes(), 'no rifty:zlib in it: '],
    ['another wasm file', readFileSync(CRYPTO_FILE), 'no rifty:zlib in it: '],
  ])('%s: every call says which file and what to do', (_name, bytes, reason) => {
    put(bytes);
    for (const call of [
      () => zlib.gzipSync(input),
      () => zlib.inflateSync(native.deflateSync(input)),
      () => zlib.crc32(input),
      () => zlib.gzip(input, () => {}),
      () => zlib.createGzip().end(input),
    ]) {
      expect(call).toThrow(failure(reason));
      expect(call).toThrow(whatToDo);
    }
    put(readFileSync(FILE));
    expect(zlib.gzipSync(input).equals(native.gzipSync(input))).toBe(true);
  });

  it.each(['gzipSync', 'brotliCompressSync'] as const)(
    '%s works for a program that replaced its built-ins before the first read',
    (compress) => {
      put(readFileSync(FILE));
      put(BROTLI, 'brotli.wasm');
      const broken = () => {
        throw new Error("the program's own");
      };
      const { set, subarray, fill } = Uint8Array.prototype;
      const { getUint32, setUint32 } = DataView.prototype;
      const { WebAssembly: wasm, DataView: view } = globalThis;
      let compressed: Buffer;
      try {
        Object.assign(Object.getPrototypeOf(Uint8Array.prototype), {
          set: broken,
          subarray: broken,
          // `lib/zlib.js` calls the program's `fill` for Brotli, in Node too.
          ...(compress === 'gzipSync' && { fill: broken }),
        });
        Object.assign(DataView.prototype, { getUint32: broken, setUint32: broken });
        Object.assign(globalThis, { WebAssembly: undefined, DataView: undefined });
        compressed = zlib[compress](input);
      } finally {
        Object.assign(globalThis, { WebAssembly: wasm, DataView: view });
        Object.assign(Object.getPrototypeOf(Uint8Array.prototype), { set, subarray, fill });
        Object.assign(DataView.prototype, { getUint32, setUint32 });
      }
      expect(compressed.equals(native[compress](input))).toBe(true);
    },
  );

  it('a directory given with its slash is the same directory', () => {
    put(readFileSync(FILE));
    (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = `${directory}/`;
    expect(zlib.crc32(input)).toBe(native.crc32(input));
  });

  it.each([
    // unenv 2 (Nitro) in a browser bundle.
    ["a bundler's process", async () => ({ env: {}, getBuiltinModule: () => undefined })],
    // A second copy of rifty loaded by a program: that process's `fs` is the program's.
    [
      'a rifty process',
      async () => new (await import('../../src/builtins/process.ts')).NodeProcess(),
    ],
  ])("%s has no Node's fs: the read is left to the request", async (_name, foreignProcess) => {
    const process = await foreignProcess();
    vi.resetModules();
    const bytes = readFileSync(FILE);
    const requested: string[] = [];
    class BrowserRequest {
      status = 0;
      response: unknown;
      open(_method: string, url: string) {
        requested.push(url);
      }
      send() {
        this.status = 200;
        this.response = Uint8Array.from(bytes).buffer;
      }
    }
    vi.stubGlobal('XMLHttpRequest', BrowserRequest);
    vi.stubGlobal('process', process);
    const importing = import('../../src/internal/asset-file.ts');
    const { loadAsset } = await importing.finally(() => vi.unstubAllGlobals());
    const url = 'https://rifty.test/zlib.wasm';
    (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = 'https://rifty.test';
    const file = { name: 'zlib.wasm', neededBy: 'node:zlib', sibling: () => url };
    expect(loadAsset(file, (read) => Buffer.from(read as ArrayBuffer).equals(bytes))).toBe(true);
    expect(requested).toEqual([url]);
  });

  // isomorphic-git tries the class, drops the promise of its close() and deflates by itself on a throw.
  it('CompressionStream and DecompressionStream throw where they are made', async () => {
    const web = { CompressionStream, DecompressionStream };
    const saved = Object.getOwnPropertyDescriptors(globalThis);
    const data = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data') as object;
    try {
      const { installWebStreams } = await import('../../src/internal/web-stream-transfer.ts');
      installWebStreams({});
      expect(globalThis.CompressionStream).not.toBe(web.CompressionStream);
      expect(() => new CompressionStream('deflate')).toThrow(failure('ENOENT'));
      expect(() => new DecompressionStream('gzip')).toThrow(failure('ENOENT'));
      put(readFileSync(FILE));
      const stream = new CompressionStream('deflate');
      const writer = stream.writable.getWriter();
      const written = Promise.all([writer.write(input), writer.close()]);
      const chunks: Uint8Array[] = [];
      for await (const chunk of stream.readable as unknown as AsyncIterable<Uint8Array>)
        chunks.push(chunk);
      await written;
      expect(Buffer.concat(chunks).equals(native.deflateSync(input))).toBe(true);
    } finally {
      Object.defineProperties(globalThis, saved);
      Object.defineProperty(MessageEvent.prototype, 'data', data);
    }
  });
});

describe('brotli.wasm', () => {
  const brotliFailure = (reason: string) =>
    `rifty: node:zlib could not load brotli.wasm (${directory}/brotli.wasm): ${reason}`;

  it('is read by the first Brotli stream, not by require, a constant or the deflate family', () => {
    put(readFileSync(FILE));
    expect(zlib.constants.BROTLI_PARAM_QUALITY).toBe(native.constants.BROTLI_PARAM_QUALITY);
    expect(zlib.gunzipSync(zlib.gzipSync(input)).equals(input)).toBe(true);
    // Node checks a parameter before it makes the stream.
    expect(() => zlib.brotliCompressSync(input, { params: { 9999: 1 } })).toThrow(
      expect.objectContaining({ code: 'ERR_BROTLI_INVALID_PARAM' }),
    );
    expect(() => zlib.createBrotliCompress()).toThrow(brotliFailure('ENOENT'));
    put(BROTLI, 'brotli.wasm');
    rmSync(join(directory, 'zlib.wasm'));
    const packed = zlib.brotliCompressSync(input);
    expect(packed.equals(native.brotliCompressSync(input))).toBe(true);
    // Compiled once, for every engine of the realm.
    rmSync(join(directory, 'brotli.wasm'));
    expect(zlib.brotliDecompressSync(packed).equals(input)).toBe(true);
  });

  it.each([
    ['an HTML fallback page', Buffer.from('<!doctype html>'), 'WebAssembly.Module(): '],
    ['a cut file', BROTLI.subarray(0, 100_000), 'WebAssembly.Module(): '],
    ['zlib.wasm under its name', readFileSync(FILE), 'no rifty:brotli in it: '],
    [
      "another release's file, the module alone",
      BROTLI.subarray(0, BROTLI_MODULE_SIZE),
      'no rifty:brotli in it: ',
    ],
  ])(
    '%s: every call says which file and what to do, and the next reads again',
    (_n, bytes, why) => {
      put(bytes, 'brotli.wasm');
      for (const call of [
        () => zlib.brotliCompressSync(input),
        () => zlib.brotliDecompressSync(input),
        () => zlib.brotliCompress(input, () => {}),
        () => zlib.createBrotliDecompress(),
      ]) {
        expect(call).toThrow(brotliFailure(why));
        expect(call).toThrow('Serve @riftydev/runtime-js/brotli.wasm there');
      }
      put(BROTLI, 'brotli.wasm');
      expect(zlib.brotliCompressSync(input).equals(native.brotliCompressSync(input))).toBe(true);
    },
  );
});
