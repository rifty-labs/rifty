/**
 * `zlib.wasm` as a file (ADR-0640): what reads it, what a missing or broken one says in each form
 * of the API, and that the next call reads again. Oracle for the bytes: node:zlib.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as native from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
const FILE = fileURLToPath(new URL('../../src/zlib-engine/generated/zlib.wasm', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'zlib-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let zlib: typeof native;
let directory: string;
const put = (bytes: Uint8Array) => writeFileSync(join(directory, 'zlib.wasm'), bytes);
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

  it('a directory given with its slash is the same directory', () => {
    put(readFileSync(FILE));
    (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = `${directory}/`;
    expect(zlib.crc32(input)).toBe(native.crc32(input));
  });
});
