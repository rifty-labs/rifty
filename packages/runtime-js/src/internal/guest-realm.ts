/**
 * The global object a guest program sees (compat process.md, "Global names"): Node 24.16.0's names,
 * {@link BROWSER_KEPT} and {@link RIFTY_GLOBALS}. rifty's own code reads the browser's from `browserGlobals()`.
 */
import { browserGlobals, hideBrowserGlobals } from '@riftydev/io';
import { installRealmFunction } from '../module-loader/realm-function.ts';

/** `Object.getOwnPropertyNames(globalThis)` of `node <file>`, main thread and Worker alike. */
export const NODE_GLOBALS: readonly string[] = `
  AbortController AbortSignal AggregateError Array ArrayBuffer AsyncDisposableStack Atomics
  BigInt BigInt64Array BigUint64Array Blob Boolean BroadcastChannel Buffer
  ByteLengthQueuingStrategy CloseEvent CompressionStream CountQueuingStrategy Crypto CryptoKey
  CustomEvent DOMException DataView Date DecompressionStream DisposableStack Error EvalError
  Event EventTarget File FinalizationRegistry Float16Array Float32Array Float64Array FormData
  Function Headers Infinity Int16Array Int32Array Int8Array Intl Iterator JSON Map Math
  MessageChannel MessageEvent MessagePort NaN Navigator Number Object Performance
  PerformanceEntry PerformanceMark PerformanceMeasure PerformanceObserver
  PerformanceObserverEntryList PerformanceResourceTiming Promise Proxy RangeError
  ReadableByteStreamController ReadableStream ReadableStreamBYOBReader ReadableStreamBYOBRequest
  ReadableStreamDefaultController ReadableStreamDefaultReader ReferenceError Reflect RegExp
  Request Response Set SharedArrayBuffer String SubtleCrypto SuppressedError Symbol SyntaxError
  TextDecoder TextDecoderStream TextEncoder TextEncoderStream TransformStream
  TransformStreamDefaultController TypeError URIError URL URLPattern URLSearchParams Uint16Array
  Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet WebAssembly WebSocket
  WritableStream WritableStreamDefaultController WritableStreamDefaultWriter atob btoa
  clearImmediate clearInterval clearTimeout console crypto decodeURI decodeURIComponent
  encodeURI encodeURIComponent escape eval fetch global globalThis isFinite isNaN navigator
  parseFloat parseInt performance process queueMicrotask setImmediate setInterval setTimeout
  structuredClone undefined unescape`
  .trim()
  .split(/\s+/u);

/** pdf-parse 2.4.5 throws at load without it: `@napi-rs/canvas`, its Node source of one, is native. */
const BROWSER_KEPT = ['DOMMatrix'];

/** Installed code reads them: the async context mark of rewritten source, the esbuild package's slot. */
const RIFTY_GLOBALS = ['ª', '__riftyShadowRegistry'];

/**
 * Once, before the first program of a realm: its `Function` (ADR-0641) and its names. For a
 * Worker rifty makes; never in one of the embedder's (the runtime Worker, the no-COI toolchain's, a page).
 */
export function installGuestRealm(): void {
  installRealmFunction();
  hideBrowserGlobals(new Set([...NODE_GLOBALS, ...BROWSER_KEPT, ...RIFTY_GLOBALS]));
  if (browserGlobals() === globalThis) return;
  Object.defineProperty(globalThis, Symbol.toStringTag, { value: 'global', configurable: true });
}
