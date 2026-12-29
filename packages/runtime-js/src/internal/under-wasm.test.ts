import { expect, it } from 'vitest';
import { underWasm } from './under-wasm.ts';

// (import "e" "s" (func)) (func (export "r") call 0)
const bytes = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 101, 1, 115, 0, 0, 3, 2, 1, 0, 7, 5,
  1, 1, 114, 0, 1, 10, 6, 1, 4, 0, 16, 0, 11,
]);
const through = (call: () => void): void => {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { s: call } });
  (exports.r as () => void)();
};

it('tells a call WebAssembly made from one a program made, as deep as glue goes', () => {
  const seen: boolean[] = [underWasm()];
  const glue = (depth: number): void => {
    if (depth > 0) glue(depth - 1);
    else seen.push(underWasm());
  };
  through(() => glue(20));
  expect(seen).toEqual([false, true]);
});

it("leaves the program's stack settings as they were, and asks no hook of its", () => {
  const { stackTraceLimit, prepareStackTrace } = Error;
  let asked = 0;
  Error.stackTraceLimit = 0;
  Error.prepareStackTrace = () => {
    asked += 1;
  };
  const hook = Error.prepareStackTrace;
  try {
    let seen = false;
    through(() => {
      seen = underWasm();
    });
    expect([seen, asked, Error.stackTraceLimit]).toEqual([true, 0, 0]);
    expect(Error.prepareStackTrace).toBe(hook);
  } finally {
    Error.stackTraceLimit = stackTraceLimit;
    if (prepareStackTrace === undefined) Reflect.deleteProperty(Error, 'prepareStackTrace');
    else Error.prepareStackTrace = prepareStackTrace;
  }
});

it('takes no script for WebAssembly by its name, and stands a sealed or replaced `Error`', () => {
  const named = new Function('call', 'return call()\n//# sourceURL=x:wasm-function[4]');
  expect(named(underWasm)).toBe(false);
  const HostError = Error;
  const seen: boolean[] = [];
  globalThis.Error = Object.seal(
    class extends HostError {
      static override stackTraceLimit = 1;
    },
  ) as unknown as ErrorConstructor;
  try {
    through(() => seen.push(underWasm()));
  } finally {
    globalThis.Error = HostError;
  }
  expect(seen).toEqual([true]);
});

it('stands descriptor fields a program put on `Object.prototype`', () => {
  const { stackTraceLimit } = Error;
  const seen: unknown[] = [];
  Object.defineProperty(Object.prototype, 'get', { value: () => 1, configurable: true });
  try {
    through(() => seen.push(underWasm()));
    seen.push(underWasm(), Error.stackTraceLimit);
  } finally {
    Reflect.deleteProperty(Object.prototype, 'get');
  }
  expect(seen).toEqual([true, false, stackTraceLimit]);
});
