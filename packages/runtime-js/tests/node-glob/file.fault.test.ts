/**
 * `node-glob.js` as a file (ADR-0640): which call reads it, what a missing or broken one says in each
 * form of the API, and that the next call reads again.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
const FILE = readFileSync(
  fileURLToPath(new URL('../../src/builtins/node-glob/generated/node-glob.js', import.meta.url)),
);
const root = mkdtempSync(join(tmpdir(), 'node-glob-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let fs: typeof import('node:fs');
let path: typeof import('node:path');
let directory: string;
const put = (bytes: Uint8Array) => writeFileSync(join(directory, 'node-glob.js'), bytes);
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(root, 'at-'));
  (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = directory;
  const { loadBuiltin } = await import('../../src/builtins/index.ts');
  fs = loadBuiltin('fs') as unknown as typeof fs;
  path = loadBuiltin('path') as unknown as typeof path;
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL];
});

const failure = (reason: string) =>
  `rifty: fs.glob / path.matchesGlob could not load node-glob.js (${directory}/node-glob.js): ${reason}`;

describe('node-glob.js', () => {
  it('is read once, by the first glob, not by require, a wrong callback or an iterator not started', () => {
    fs.promises.glob('*');
    expect(() => fs.glob('*', 5 as never)).toThrow('"cb" argument');
    expect(() => path.matchesGlob('a', '*')).toThrow(failure('ENOENT'));
    put(FILE);
    expect(path.matchesGlob('a/b.ts', '**/*.{js,ts}')).toBe(true);
    rmSync(join(directory, 'node-glob.js'));
    expect(path.win32.matchesGlob('a\\b.ts', 'a/*')).toBe(true);
    expect(fs.globSync('gone-*')).toEqual([]);
  });

  it.each([
    ['an HTML fallback page', Buffer.from('<!doctype html>'), "Unexpected token '<'"],
    ['a cut file', FILE.subarray(0, 30_000), ''],
    ['a file cut before its last brace', FILE.subarray(0, FILE.lastIndexOf('}')), ''],
    ['an empty file', Buffer.alloc(0), 'not the file'],
  ])('%s: every call says which file and what to do', async (_name, bytes, reason) => {
    put(bytes);
    for (const call of [
      () => fs.globSync('*'),
      () => fs.glob('*', () => {}),
      () => path.matchesGlob('a', '*'),
      () => path.win32.matchesGlob('a', '*'),
    ]) {
      expect(call).toThrow(failure(reason));
      expect(call).toThrow('Serve @riftydev/runtime-js/node-glob.js there, or set');
    }
    await expect(async () => {
      for await (const _ of fs.promises.glob('*'));
    }).rejects.toThrow(failure(reason));
    put(FILE);
    expect(path.matchesGlob('a', '*')).toBe(true);
  });
});
