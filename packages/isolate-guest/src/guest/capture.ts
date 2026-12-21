/**
 * Isolate-side end-state capture wrapper: invokes the primordial-only snapshot/layer codecs over
 * private closure FS state and seals any thrown error with own data `name`/`message`/`stack` so
 * isolated-vm's `CopyThrownValue` never invokes a guest's `Error.prepareStackTrace` or
 * `Error.prototype` getters.
 *
 * Checked statically by `tools/checks/primordials-only.mjs` (along with its full import closure).
 */
import {
  FsSnapshotError,
  type SnapshotFs,
  type SnapshotOptions,
  snapshotFs,
} from '../snapshot-encode.ts';
import { type DescribableFs, writeLayeredState } from '../template-layer-encode.ts';

function capturePrimordials() {
  const {
    Error: NativeError,
    Object: {
      defineProperty: ObjectDefineProperty,
      getOwnPropertyDescriptor: ObjectGetOwnPropertyDescriptor,
      hasOwn: ObjectHasOwn,
    },
    TypeError: NativeTypeError,
  } = globalThis;
  const call = Function.prototype.call;
  const bind = Function.prototype.bind;
  const uncurry = <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
    bind.call(call, fn) as (self: T, ...args: A) => R;
  return {
    Error: NativeError,
    FsSnapshotErrorPrototype: FsSnapshotError.prototype,
    ObjectDefineProperty,
    ObjectGetOwnPropertyDescriptor,
    ObjectHasOwn,
    TypeError: NativeTypeError,
    TypeErrorPrototype: NativeTypeError.prototype,
    hasProto: uncurry(Object.prototype.isPrototypeOf) as (proto: object, value: unknown) => boolean,
  };
}
const P = capturePrimordials();

function sealOwn(error: object, name: string, message: string): Error {
  P.ObjectDefineProperty(error, 'name', {
    __proto__: null,
    value: name,
    writable: true,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  P.ObjectDefineProperty(error, 'message', {
    __proto__: null,
    value: message,
    writable: true,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  P.ObjectDefineProperty(error, 'stack', {
    __proto__: null,
    value: `${name}: ${message}`,
    writable: true,
    enumerable: false,
    configurable: true,
  } as PropertyDescriptor);
  return error as Error;
}

function ownString(obj: object, key: string): string | undefined {
  const desc = P.ObjectGetOwnPropertyDescriptor(obj, key);
  return desc !== undefined && P.ObjectHasOwn(desc, 'value') && typeof desc.value === 'string'
    ? desc.value
    : undefined;
}

/**
 * Seal a capture failure before crossing isolated-vm: own data `name`/`message`/`stack` ensure
 * `CopyThrownValue` executes zero guest code even if `Error.prepareStackTrace` or
 * `Error.prototype` getters were poisoned.
 */
function sealError(error: unknown): Error {
  if (error !== null && typeof error === 'object') {
    if (P.hasProto(P.FsSnapshotErrorPrototype, error)) {
      const message =
        ownString(error, 'message') ?? 'ERR_FS_SNAPSHOT_UNREPRESENTABLE: snapshot failed';
      return sealOwn(error, 'FsSnapshotError', message);
    }
    if (P.hasProto(P.TypeErrorPrototype, error)) {
      const message = ownString(error, 'message') ?? 'invalid snapshot arguments';
      return sealOwn(error, 'TypeError', message);
    }
  }
  return sealOwn(new P.Error('snapshot failed'), 'Error', 'snapshot failed');
}

/** Capture `layeredFs` (when set) or `guestFs` with zero live-intrinsic lookups. */
export function captureGuestFs(
  broken: boolean,
  layeredFs: DescribableFs | undefined,
  guestFs: SnapshotFs,
  options: SnapshotOptions,
): Uint8Array {
  try {
    if (broken)
      throw new FsSnapshotError(
        'ERR_FS_SNAPSHOT_INCOMPLETE',
        'a restore failed while writing; dispose this isolate',
      );
    if (layeredFs !== undefined) return writeLayeredState(layeredFs, options);
    return snapshotFs(guestFs, options);
  } catch (error) {
    throw sealError(error);
  }
}
