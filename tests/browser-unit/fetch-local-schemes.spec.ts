import { expect, test } from '@playwright/test';
import { runsInNode, runsInWorkbench } from './native-project.ts';

/**
 * Under a program's own dispatcher a long base64 `data:` URL answers, as Yoga's wasm must for Ink. A Worker's
 * stack is what it overflowed: parity `fetch/local-schemes`, in Node, has the rest of it.
 */
const FILES = {
  'package.json': '{"private":true,"type":"module"}',
  'main.mjs': `globalThis[Symbol.for('undici.globalDispatcher.1')] = { dispatch() { console.log('asked'); return true; } };
for (const n of [49152, 65535, 71736, 1000000]) {
  const url = 'data:application/octet-stream;base64,' + Buffer.alloc(n, 97).toString('base64');
  const answer = await Promise.race([fetch(url), new Promise((done) => setTimeout(done, 5000).unref())]);
  console.log(n, answer?.status, (await answer?.arrayBuffer())?.byteLength);
}
const blob = await fetch(URL.createObjectURL(new Blob(['hi'])));
console.log(blob.status, await blob.text());
fetch('data:application/octet-stream;base64,' + Buffer.alloc(200000).toString('base64')).then(() => console.log('not read'));
`,
};

test('fetch of data: and blob: URLs asks no dispatcher of the program', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const lines = ['node main.mjs'];
  const native = await runsInNode(FILES, lines, baseURL);
  expect(native[0]?.exit).toBe(0);
  expect(await runsInWorkbench(page, 'fetch-local-schemes', FILES, lines)).toEqual(native);
});
