/**
 * What the engine takes from the realm, at load: `zlib.wasm` and the JS in it are read later, when a
 * program may have replaced its own.
 */
export const { DataView, Error, RangeError, String, Uint8Array, WeakRef } = globalThis;
export const { Module, Instance } = WebAssembly;
export const { apply } = Reflect;
export const { max, min } = Math;
export const { fromCharCode } = String;
export const { getUint32, setUint32 } = DataView.prototype;
export const { deref } = WeakRef.prototype;
export const { set, fill } = Uint8Array.prototype;
// Private heap views use the realm's original typed-array methods.
export class Heap extends Uint8Array {}
Object.defineProperty(Heap, Symbol.species, { value: Uint8Array });
for (const key of ['set', 'subarray'] as const) {
  Object.defineProperty(Heap.prototype, key, { value: Uint8Array.prototype[key], writable: true });
}
export const exportsOf = Object.getOwnPropertyDescriptor(Instance.prototype, 'exports')?.get as (
  this: WebAssembly.Instance,
) => WebAssembly.Exports;
export const memoryBufferOf = Object.getOwnPropertyDescriptor(
  WebAssembly.Memory.prototype,
  'buffer',
)?.get as (this: WebAssembly.Memory) => ArrayBuffer;
