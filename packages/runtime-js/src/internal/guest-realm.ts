/**
 * The global object a guest program sees (compat process.md, "Global names"): Node 24.16.0's names
 * and three more ({@link KEPT}). rifty's own code reads the browser's from `browserGlobals()`.
 */
import { browserGlobals, hideBrowserGlobals } from '@riftydev/io';
import nodeBuffer from '../builtins/buffer.ts';
import { installRealmFunction } from '../module-loader/realm-function.ts';

/**
 * `Object.getOwnPropertyNames(globalThis)` of `node <file>`, main thread and Worker alike; then
 * - `DOMMatrix`: pdf-parse 2.4.5 throws at load without it, `@napi-rs/canvas`, its Node source of one, is native;
 * - `ª`, `__riftyShadowRegistry`: installed code reads them (rewritten source's async context mark, the esbuild package's slot).
 */
const KEPT = `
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
  structuredClone undefined unescape
  DOMMatrix ª __riftyShadowRegistry`
  .trim()
  .split(/\s+/u);

/**
 * Once, before the first program of a realm: its `Function` (ADR-0641) and its names. For a Worker
 * rifty starts to run programs (ADR-0703); never in a page or the plain runtime Worker. `keepAssigned`:
 * the embedder's own names stay, a main program's only way to something of its host's.
 */
export function installGuestRealm(keepAssigned = false): void {
  installRealmFunction();
  hideBrowserGlobals(new Set(KEPT), keepAssigned);
  if (browserGlobals() === globalThis) return;
  // Bound to the global just now; `buffer` has the same two functions, whatever a program assigns.
  const { atob, btoa } = globalThis;
  Object.assign(nodeBuffer, { atob, btoa });
  Object.defineProperty(globalThis, Symbol.toStringTag, { value: 'global', configurable: true });
}
