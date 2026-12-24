export {
  isView,
  viewIsAnyArrayBuffer as isAnyArrayBuffer,
  bytesOf,
  jsViewBytes,
  byteLengthOf,
  copyBytes,
} from '@riftydev/io/internal';

const NativeUint8Array = Uint8Array;
const reflectApply = Reflect.apply;
const taProto = Object.getPrototypeOf(NativeUint8Array.prototype) as object;
const taBuffer = Object.getOwnPropertyDescriptor(taProto, 'buffer')?.get as (
  this: Uint8Array,
) => ArrayBufferLike;
const taByteOffset = Object.getOwnPropertyDescriptor(taProto, 'byteOffset')?.get as (
  this: Uint8Array,
) => number;
const taByteLength = Object.getOwnPropertyDescriptor(taProto, 'byteLength')?.get as (
  this: Uint8Array,
) => number;
const u8Set = NativeUint8Array.prototype.set;

/** Internal-slot byteLength of a Uint8Array without consulting `%TypedArray%.prototype.length`. */
export const storeByteLength = (bytes: Uint8Array): number => reflectApply(taByteLength, bytes, []);

/** Copy `src` into `dst` at `offset` via load-time `Uint8Array.prototype.set`. */
export const storeBytesSet = (dst: Uint8Array, src: Uint8Array, offset = 0): void => {
  reflectApply(u8Set, dst, [src, offset]);
};

/** Independent primordial copy of `src[start..start+len)` without invoking `subarray` or `set`. */
export function storeBytesSliceCopy(
  src: Uint8Array,
  start: number,
  len: number,
): Uint8Array<ArrayBuffer> {
  const out = new NativeUint8Array(len);
  if (len > 0) {
    reflectApply(u8Set, out, [
      new NativeUint8Array(
        reflectApply(taBuffer, src, []),
        reflectApply(taByteOffset, src, []) + start,
        len,
      ),
    ]);
  }
  return out;
}
