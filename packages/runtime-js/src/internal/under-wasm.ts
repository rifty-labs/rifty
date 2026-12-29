import { errorSites } from './error-stack-hook.ts';

// Before a program: it may put its own `Error` on the global, or seal this one.
const HostError = Error;
const { getOwnPropertyDescriptor } = Object;
const { defineProperty, deleteProperty } = Reflect;
/** emnapi's glue and rifty's own frames stand between; a deeper wasm is not found. */
const DEPTH = 64;
/** V8's frame of compiled code: a function and an offset, where a script's has a line and a column. */
const WASM_FRAME = /:wasm-function\[\d+\]:0x[\da-f]+\)?$/;

/**
 * WebAssembly is among this call's callers: what it throws returns to compiled code as an error
 * number at best, and no program's `catch` is asked.
 */
export function underWasm(): boolean {
  const limit = getOwnPropertyDescriptor(HostError, 'stackTraceLimit');
  // A sealed `Error` keeps the slot's attributes and takes a value.
  const plain = limit !== undefined && 'value' in limit;
  // `__proto__`: fields a program put on `Object.prototype` are not this descriptor's.
  const deep = defineProperty(HostError, 'stackTraceLimit', {
    __proto__: null,
    ...(plain ? {} : { writable: true, configurable: true }),
    value: DEPTH,
  } as PropertyDescriptor);
  try {
    const sites = errorSites(new HostError()) ?? [];
    return sites.some((site) => WASM_FRAME.test(`${site}`));
  } finally {
    if (deep && limit !== undefined)
      defineProperty(HostError, 'stackTraceLimit', {
        __proto__: null,
        ...limit,
      } as PropertyDescriptor);
    else if (deep) deleteProperty(HostError, 'stackTraceLimit');
  }
}
