import { createNodeProcessRelease } from './process-identity.ts';

/**
 * Node's own brand: own `Symbol.toStringTag` = 'process' (non-enumerable,
 * non-configurable) → `String(process) === '[object process]'`, read by
 * brand-based Node detectors (pdfjs-dist `isNodeJS`). Compatibility identity
 * like `release.name`, not an OS claim (ADR-0345).
 */
export function defineNodeProcessIdentity(process: { platform: string; arch: string }): void {
  // Narrow the existing fields in place, preserving their key order and configurability.
  Object.defineProperties(process, {
    platform: { writable: false },
    arch: { writable: false },
  });
  Object.defineProperty(process, Symbol.toStringTag, {
    value: 'process',
    writable: true,
    enumerable: false,
    configurable: false,
  });
  defineNodeProcessRelease(process);
}

/**
 * The guest's `process.constructor`: Node's is a plain function (called without `new` by jest-util on
 * its copy of `process`), makes a bare object and inherits no `EventEmitter` statics.
 */
export function defineNodeProcessConstructor(prototype: object): void {
  // Node's native function returns its receiver, the global one when called bare.
  const constructor = function (this: unknown): unknown {
    return this ?? globalThis;
  };
  Object.defineProperties(constructor, {
    // Read by a MaxListeners warning (`[process]`) and by inspect (`process {`).
    name: { value: 'process' },
    prototype: { value: prototype },
  });
  Object.defineProperty(prototype, 'constructor', { value: constructor });
}

/** A fresh Node `release` with Node's outer descriptor (ADR-0345). */
function defineNodeProcessRelease(process: object): void {
  Object.defineProperty(process, 'release', {
    value: createNodeProcessRelease(),
    writable: false,
    enumerable: true,
    configurable: true,
  });
}
