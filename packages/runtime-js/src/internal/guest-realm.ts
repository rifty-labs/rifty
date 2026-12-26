/**
 * The global object a guest program sees (compat process.md, "Global names"): Node 24.16.0's names
 * and three more ({@link KEPT}). rifty's own code reads the browser's from `browserGlobals()`.
 */
import { browserGlobals, hideBrowserGlobals, primordials } from '@riftydev/io';
import { installRealmFunction } from '../module-loader/realm-function.ts';

/**
 * The names a program keeps beside the language's own, which are in `primordials`: those of
 * `Object.getOwnPropertyNames(globalThis)` in `node <file>`, main thread and Worker alike; then
 * - `DOMMatrix`: pdf-parse 2.4.5 throws at load without it, `@napi-rs/canvas`, its Node source of one, is native;
 * - `ª`, `__riftyShadowRegistry`: installed code reads them (rewritten source's async context mark, the esbuild package's slot).
 */
const KEPT = `
AbortController AbortSignal AsyncDisposableStack Atomics Blob BroadcastChannel Buffer
ByteLengthQueuingStrategy CloseEvent CompressionStream CountQueuingStrategy Crypto CryptoKey
CustomEvent DOMException DecompressionStream DisposableStack Event EventTarget File Float16Array
FormData Headers Intl Iterator JSON Math MessageChannel MessageEvent MessagePort Navigator
Performance PerformanceEntry PerformanceMark PerformanceMeasure PerformanceObserver
PerformanceObserverEntryList PerformanceResourceTiming ReadableByteStreamController ReadableStream
ReadableStreamBYOBReader ReadableStreamBYOBRequest ReadableStreamDefaultController
ReadableStreamDefaultReader Reflect Request Response SharedArrayBuffer SubtleCrypto
SuppressedError TextDecoder TextDecoderStream TextEncoder TextEncoderStream TransformStream
TransformStreamDefaultController URL URLPattern URLSearchParams WebAssembly WebSocket
WritableStream WritableStreamDefaultController WritableStreamDefaultWriter atob btoa
clearImmediate clearInterval clearTimeout console crypto fetch global isFinite isNaN navigator
parseFloat parseInt performance process queueMicrotask setImmediate setInterval setTimeout
structuredClone
DOMMatrix ª __riftyShadowRegistry`.split(/\s/);

/**
 * Once, before the first program of a realm: its `Function` (ADR-0641) and its names. For a
 * Worker rifty makes; never in one of the embedder's (the runtime Worker, the no-COI toolchain's, a page).
 */
export function installGuestRealm(): void {
  installRealmFunction();
  hideBrowserGlobals((name) => name in primordials || KEPT.includes(name));
  if (browserGlobals() === globalThis) return;
  Object.defineProperty(globalThis, Symbol.toStringTag, { value: 'global', configurable: true });
}
