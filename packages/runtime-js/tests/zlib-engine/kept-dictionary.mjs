// Whether a Brotli handle keeps the program's dictionary after `init` copied it: [encoder, decoder].
import { readFileSync } from 'node:fs';
import { BrotliEngine } from '../../src/zlib-engine/engine.ts';
import { createBrotliBinding } from '../../src/zlib-engine/handle.ts';

const file = new URL('../../src/zlib-engine/generated/brotli.wasm', import.meta.url);
const binding = createBrotliBinding(
  () => new BrotliEngine(readFileSync(file)),
  setImmediate,
  setImmediate,
);
const make = (name, mode) => {
  const dictionary = new Uint8Array(1 << 16).fill(97);
  const handle = new binding[name](mode);
  handle.init(new Uint32Array(10).fill(-1), new Uint32Array(2), () => {}, dictionary);
  return { handle, dictionary: new WeakRef(dictionary) };
};
const made = [make('BrotliEncoder', 9), make('BrotliDecoder', 8)];
await new Promise((resolve) => setTimeout(resolve, 10));
globalThis.gc();
console.log(JSON.stringify(made.map(({ dictionary }) => dictionary.deref() !== undefined)));
for (const { handle } of made) handle.close();
