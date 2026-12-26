/**
 * What the engine takes from the realm, at load: `zlib.wasm` and the JS in it are read later, when a
 * program may have replaced its own. One object, handed to that JS.
 */
const { Module, Instance, Memory } = WebAssembly;
// Private heap views use the realm's original typed-array methods.
class Heap extends Uint8Array {}
Object.defineProperty(Heap, Symbol.species, { value: Uint8Array });
for (const key of ['set', 'subarray'] as const) {
  Object.defineProperty(Heap.prototype, key, { value: Uint8Array.prototype[key], writable: true });
}

export const realm = {
  DataView,
  Error,
  Heap,
  Instance,
  Module,
  RangeError,
  Uint8Array,
  WeakRef,
  apply: Reflect.apply,
  deref: WeakRef.prototype.deref,
  exportsOf: Object.getOwnPropertyDescriptor(Instance.prototype, 'exports')?.get as (
    this: WebAssembly.Instance,
  ) => WebAssembly.Exports,
  fill: Uint8Array.prototype.fill,
  fromCharCode: String.fromCharCode,
  getUint32: DataView.prototype.getUint32,
  max: Math.max,
  memoryBufferOf: Object.getOwnPropertyDescriptor(Memory.prototype, 'buffer')?.get as (
    this: WebAssembly.Memory,
  ) => ArrayBuffer,
  min: Math.min,
  set: Uint8Array.prototype.set,
  setUint32: DataView.prototype.setUint32,
  toString: String,
};
