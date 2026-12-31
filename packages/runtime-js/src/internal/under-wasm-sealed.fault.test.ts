import { expect, it } from 'vitest';
import { underWasm } from './under-wasm.ts';

// A file of its own: the realm's `Error` stays sealed (some hardening libraries seal the built-ins).
it("a sealed `Error` hides no WebAssembly, and keeps its program's settings", () => {
  // (import "e" "s" (func)) (func (export "r") call 0)
  const bytes = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 101, 1, 115, 0, 0, 3, 2, 1, 0, 7, 5,
    1, 1, 114, 0, 1, 10, 6, 1, 4, 0, 16, 0, 11,
  ]);
  const seen: boolean[] = [];
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    e: { s: () => seen.push(underWasm()) },
  });
  Error.stackTraceLimit = 1;
  const hook = Error.prepareStackTrace;
  Object.seal(Error);
  (exports.r as () => void)();
  expect([seen, underWasm(), Error.stackTraceLimit]).toEqual([[true], false, 1]);
  expect(Error.prepareStackTrace).toBe(hook);
});
