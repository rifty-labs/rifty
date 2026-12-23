/**
 * The bytes of an `ArrayBuffer`, `SharedArrayBuffer` or view. None when the buffer was transferred
 * or shrunk below the view: Node's C++ reads a length of 0 there, JS cannot make the view.
 */
export function viewBytes(value: ArrayBufferLike | ArrayBufferView): Uint8Array {
  try {
    return ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value);
  } catch (error) {
    if (error instanceof TypeError) return new Uint8Array(0);
    throw error;
  }
}
