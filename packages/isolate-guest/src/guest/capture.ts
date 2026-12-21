/**
 * Isolate-side end-state capture wrapper: invokes the primordial-only snapshot/layer codecs over
 * pre-bound private VFS describe callbacks and seals any thrown error with own data
 * `name`/`message`/`stack` without walking `Error.prototype` so isolated-vm's `CopyThrownValue`
 * never invokes guest `Error.prepareStackTrace`, `Error.prototype` getters, or Proxy traps.
 *
 * Checked statically by `tools/checks/primordials-only.mjs` (along with its full import closure).
 */
import {
  FsSnapshotError,
  type SnapshotNode,
  type SnapshotOptions,
  isFsSnapshotError,
  isSnapshotOptionError,
  snapshotFromDescribe,
} from '../snapshot-encode.ts';
import { type DescribedNode, writeLayeredStateFromDescribe } from '../template-layer-encode.ts';

function capturePrimordials() {
  const {
    Object: {
      defineProperty: ObjectDefineProperty,
      getOwnPropertyDescriptor: ObjectGetOwnPropertyDescriptor,
      hasOwn: ObjectHasOwn,
    },
  } = globalThis;
  return {
    ObjectDefineProperty,
    ObjectGetOwnPropertyDescriptor,
    ObjectHasOwn,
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
 * Seal a capture failure before crossing isolated-vm: WeakSet brand checks avoid walking
 * `Error.prototype` (which a guest may reparent onto a trapping Proxy), own data
 * `name`/`message`/`stack` ensure `CopyThrownValue` runs zero guest getters, and the fallback is
 * a null-prototype object (never calls `new Error()`).
 */
function sealError(error: unknown): unknown {
  if (isFsSnapshotError(error)) {
    const message =
      ownString(error, 'message') ?? 'ERR_FS_SNAPSHOT_UNREPRESENTABLE: snapshot failed';
    return sealOwn(error, 'FsSnapshotError', message);
  }
  if (isSnapshotOptionError(error)) {
    const message = ownString(error, 'message') ?? 'invalid snapshot arguments';
    return sealOwn(error, 'TypeError', message);
  }
  return {
    __proto__: null,
    name: 'Error',
    message: 'snapshot failed',
    stack: 'Error: snapshot failed',
  };
}

/** Capture `describeLayered` (when set) or `describeMemory` with zero live-intrinsic lookups. */
export function captureGuestFs(
  broken: boolean,
  describeLayered: ((visit: (node: DescribedNode, depth: number) => void) => void) | undefined,
  describeMemory: (visit: (node: SnapshotNode, depth: number) => void) => void,
  options: SnapshotOptions,
): Uint8Array {
  try {
    if (broken)
      throw new FsSnapshotError(
        'ERR_FS_SNAPSHOT_INCOMPLETE',
        'a restore failed while writing; dispose this isolate',
      );
    if (describeLayered !== undefined)
      return writeLayeredStateFromDescribe(describeLayered, options, true);
    return snapshotFromDescribe(describeMemory, options, true);
  } catch (error) {
    throw sealError(error);
  }
}
