import { createNodeProcessRelease } from './process-identity.ts';

/** gyp built no part of rifty, so no build option is set: a reader finds each `undefined`, as one Node's build lacks. */
const CONFIG = Object.freeze({
  variables: Object.freeze({}),
  target_defaults: Object.freeze({}),
});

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
  Object.defineProperty(process, 'config', {
    value: CONFIG,
    enumerable: true,
    configurable: true,
  });
  Object.defineProperty(process, Symbol.toStringTag, {
    value: 'process',
    writable: true,
    enumerable: false,
    configurable: false,
  });
}

/** A fresh Node `release` with Node's outer descriptor (ADR-0345). */
export function defineNodeProcessRelease(process: object): void {
  Object.defineProperty(process, 'release', {
    value: createNodeProcessRelease(),
    writable: false,
    enumerable: true,
    configurable: true,
  });
}

/** A host's entry into the process, under its symbol: fixed, not enumerable. */
export function defineHostBridge(process: object, key: symbol, value: unknown): void {
  Object.defineProperty(process, key, {
    value,
    enumerable: false,
    configurable: false,
    writable: false,
  });
}
