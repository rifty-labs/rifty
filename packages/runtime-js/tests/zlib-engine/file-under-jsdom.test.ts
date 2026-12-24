/**
 * An embedder's own tests: Node with the globals of Vitest's `jsdom` environment reads the files
 * from disk (ADR-0640), as an installed package does. jsdom 26, whose XMLHttpRequest refuses `file:`;
 * 31 reads it. The globals come from the function that environment uses: its comment form would take
 * the workspace's jsdom and have Vite turn these sources' file URLs into `http://localhost:3000`
 * (README names that case).
 */
import * as nativeCrypto from 'node:crypto';
import { createRequire } from 'node:module';
import * as nativeZlib from 'node:zlib';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { populateGlobal } from 'vitest/environments';

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: object) => { window: { close(): void } };
};
const { window } = new JSDOM('<!DOCTYPE html>', {
  pretendToBeVisual: true,
  runScripts: 'dangerously',
  url: 'http://localhost:3000',
});
const { keys, originals } = populateGlobal(globalThis, window, { bindFunctions: true });
afterAll(() => {
  window.close();
  for (const key of keys) Reflect.deleteProperty(globalThis, key);
  for (const [key, value] of originals) Reflect.set(globalThis, key, value);
});

let load: (name: string) => unknown;
beforeAll(async () => {
  const { createModuleLoader } = await import('../../src/module-loader/index.ts');
  const { syncMirror } = await import('@riftydev/vfs');
  const loader = createModuleLoader(syncMirror());
  load = (name) => loader.require(name);
});

it('runs in a document whose XMLHttpRequest refuses file:', () => {
  expect(document.nodeType).toBe(9);
  const xhr = new XMLHttpRequest();
  xhr.open('GET', import.meta.url, false);
  expect(() => xhr.send()).toThrow();
});

it('node:zlib compresses as Node', () => {
  const zlib = load('node:zlib') as typeof nativeZlib;
  expect([...zlib.gzipSync('abc')]).toEqual([...nativeZlib.gzipSync('abc')]);
});

it('node:crypto hashes a password as Node', () => {
  const crypto = load('node:crypto') as typeof nativeCrypto;
  expect(crypto.scryptSync('a', 'b', 8).toString('hex')).toBe(
    nativeCrypto.scryptSync('a', 'b', 8).toString('hex'),
  );
});
