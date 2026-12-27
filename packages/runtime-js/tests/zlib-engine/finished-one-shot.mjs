// ADR-0573 §6, ADR-0692: a one-shot Brotli call that ended keeps nothing: neither its handle nor its
// output. Prints what a full GC leaves of both, for a call alone and for the last of three.
// usage: node --expose-gc --import tsx
import { readFileSync } from 'node:fs';
import { BrotliEngine } from '../../src/zlib-engine/engine.ts';
import { createBrotliBinding } from '../../src/zlib-engine/handle.ts';

const file = new URL('../../src/zlib-engine/generated/brotli.wasm', import.meta.url);
const OWNER = Symbol('owner_symbol');
const { BrotliEncoder } = createBrotliBinding(
  () => new BrotliEngine(readFileSync(file)),
  setImmediate,
  setImmediate,
  OWNER,
);
const [BROTLI_ENCODE, FINISH] = [9, 2];
const turn = () => new Promise((r) => setImmediate(r));

/** As `brotliCompress`: written once, closed in its callback. */
const call = () =>
  new Promise((resolve) => {
    const handle = Object.assign(new BrotliEncoder(BROTLI_ENCODE), { [OWNER]: { cb: () => {} } });
    const out = new Uint8Array(64);
    const refs = [new WeakRef(handle), new WeakRef(out.buffer)];
    const params = new Uint32Array(10).fill(0xffffffff);
    handle.init(params, new Uint32Array(2), function () {
      this.close();
      resolve(refs);
    });
    handle.write(FINISH, new Uint8Array([97]), 0, 1, out, 0, out.length);
  });

const kept = [];
for (const calls of [1, 3]) {
  const refs = (await Promise.all(Array.from({ length: calls }, call))).at(-1);
  for (let i = 0; i < 5; i++) {
    await turn();
    globalThis.gc();
  }
  kept.push(refs.map((ref) => ref.deref() !== undefined));
}
process.stdout.write(JSON.stringify(kept));
