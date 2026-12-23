import { primordials } from '@riftydev/io';
import { types } from '../builtins/util-types.ts';

type View = ArrayBufferView;
interface Getters {
  readonly DataViewPrototypeGetBuffer: (view: View) => ArrayBufferLike;
  readonly DataViewPrototypeGetByteLength: (view: View) => number;
  readonly DataViewPrototypeGetByteOffset: (view: View) => number;
  readonly TypedArrayPrototypeGetBuffer: (view: View) => ArrayBufferLike;
  readonly TypedArrayPrototypeGetByteLength: (view: View) => number;
  readonly TypedArrayPrototypeGetByteOffset: (view: View) => number;
}
const get = primordials as unknown as Getters;

/**
 * The bytes of an `ArrayBuffer`, `SharedArrayBuffer` or view, as Node's C++ reads them: past a
 * subclass's getters, and none when the buffer was transferred or shrunk below the view.
 */
export function viewBytes(value: ArrayBufferLike | View): Uint8Array {
  try {
    if (!ArrayBuffer.isView(value)) return new Uint8Array(value);
    return types.isDataView(value)
      ? new Uint8Array(
          get.DataViewPrototypeGetBuffer(value),
          get.DataViewPrototypeGetByteOffset(value),
          get.DataViewPrototypeGetByteLength(value),
        )
      : new Uint8Array(
          get.TypedArrayPrototypeGetBuffer(value),
          get.TypedArrayPrototypeGetByteOffset(value),
          get.TypedArrayPrototypeGetByteLength(value),
        );
  } catch (error) {
    if (error instanceof TypeError) return new Uint8Array(0);
    throw error;
  }
}
