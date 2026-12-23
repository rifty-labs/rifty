/**
 * What a guest does not find on `globalThis` because Node has none (ADR-0634): a package that picks
 * its browser build by `typeof XMLHttpRequest`, `importScripts` or `self` takes Node's.
 */
import { hostGlobals, parkHostGlobals } from '@riftydev/io/internal/primitives';

/** `Object.getOwnPropertyNames(globalThis)` of Node v24.16.0 and of its prototype. */
const NODE = new Set(
  `AbortController AbortSignal AggregateError Array ArrayBuffer AsyncDisposableStack Atomics BigInt
  BigInt64Array BigUint64Array Blob Boolean BroadcastChannel Buffer ByteLengthQueuingStrategy
  CloseEvent CompressionStream CountQueuingStrategy Crypto CryptoKey CustomEvent DOMException DataView
  Date DecompressionStream DisposableStack Error EvalError Event EventTarget File FinalizationRegistry
  Float16Array Float32Array Float64Array FormData Function Headers Infinity Int16Array Int32Array
  Int8Array Intl Iterator JSON Map Math MessageChannel MessageEvent MessagePort NaN Navigator Number
  Object Performance PerformanceEntry PerformanceMark PerformanceMeasure PerformanceObserver
  PerformanceObserverEntryList PerformanceResourceTiming Promise Proxy RangeError
  ReadableByteStreamController ReadableStream ReadableStreamBYOBReader ReadableStreamBYOBRequest
  ReadableStreamDefaultController ReadableStreamDefaultReader ReferenceError Reflect RegExp Request
  Response Set SharedArrayBuffer String SubtleCrypto SuppressedError Symbol SyntaxError TextDecoder
  TextDecoderStream TextEncoder TextEncoderStream TransformStream TransformStreamDefaultController
  TypeError URIError URL URLPattern URLSearchParams Uint16Array Uint32Array Uint8Array
  Uint8ClampedArray WeakMap WeakRef WeakSet WebAssembly WebSocket WritableStream
  WritableStreamDefaultController WritableStreamDefaultWriter atob btoa clearImmediate clearInterval
  clearTimeout console constructor crypto decodeURI decodeURIComponent encodeURI encodeURIComponent
  escape eval fetch global globalThis isFinite isNaN navigator parseFloat parseInt performance process
  queueMicrotask setImmediate setInterval setTimeout structuredClone undefined unescape`.split(
    /\s+/,
  ),
);

/**
 * Kept, declared in compat. pdfjs-dist takes the first three from the native `@napi-rs/canvas`,
 * which rifty refuses, when the realm lacks them; `close` ends the realm by its attested close.
 */
const KEPT = new Set(['DOMMatrix', 'ImageData', 'Path2D', 'close']);

/** Once per realm, after rifty's own listeners and before its first guest code. */
export function hideBrowserGlobals(): void {
  // A Node host and the V8 isolate have none.
  if (hostGlobals().WorkerGlobalScope === undefined || !parkHostGlobals()) return;
  for (
    let owner: object | null = globalThis;
    owner !== null && owner !== EventTarget.prototype && owner !== Object.prototype;
    owner = Object.getPrototypeOf(owner)
  )
    // `__`: rifty's own.
    for (const name of Object.getOwnPropertyNames(owner))
      if (!NODE.has(name) && !KEPT.has(name) && !name.startsWith('__') && !isAssigned(owner, name))
        hide(owner, name);
  // `EventTarget.prototype` is Node's too: the realm's own `undefined` in front of its methods.
  for (const name of Object.getOwnPropertyNames(EventTarget.prototype))
    if (!NODE.has(name)) shadow(name);
}

/**
 * A global the embedder's Worker script made for its programs: enumerable, no function of the browser.
 * The browser's are all configurable: a script's top-level `var` is not, nor `gc` under `--expose-gc`.
 */
function isAssigned(owner: object, name: string): boolean {
  // `postMessage` is the browser's under rifty's clone admission.
  if (owner !== globalThis || name === 'postMessage') return false;
  const { configurable, enumerable, value } = Object.getOwnPropertyDescriptor(owner, name) ?? {};
  if (configurable === false) return true;
  if (!enumerable || value === undefined) return false;
  return !(
    typeof value === 'function' &&
    value.name === name &&
    /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(value))
  );
}

function hide(owner: object, name: string): void {
  if (!Reflect.deleteProperty(owner, name)) shadow(name);
}

function shadow(name: string): void {
  Object.defineProperty(globalThis, name, {
    value: undefined,
    writable: true,
    configurable: true,
  });
}
