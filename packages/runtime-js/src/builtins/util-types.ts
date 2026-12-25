export {
  isArrayBuffer,
  isSharedArrayBuffer,
  isAnyArrayBuffer,
  isArrayBufferView,
  isDataView,
  isTypedArray,
  isInt8Array,
  isUint8Array,
  isUint8ClampedArray,
  isInt16Array,
  isUint16Array,
  isInt32Array,
  isUint32Array,
  isFloat32Array,
  isFloat64Array,
  isBigInt64Array,
  isBigUint64Array,
  isMap,
  isSet,
  isWeakMap,
  isWeakSet,
  isMapIterator,
  isSetIterator,
  isDate,
  isRegExp,
  isPromise,
  isNativeError,
  isArgumentsObject,
  isGeneratorObject,
  isAsyncFunction,
  isGeneratorFunction,
  isModuleNamespaceObject,
  isNumberObject,
  isStringObject,
  isBooleanObject,
  isSymbolObject,
  isBigIntObject,
  isBoxedPrimitive,
  isWeakRef,
  isProxy,
} from '@riftydev/io/internal';
import { types as valueTypes } from '@riftydev/io/internal';
import { isKeyObject } from '../node-crypto/loaded.ts';

const { apply } = Reflect;
/** The host `CryptoKey`'s `type` getter: an internal-slot check. */
const cryptoKeyType =
  typeof CryptoKey === 'function'
    ? Object.getOwnPropertyDescriptor(CryptoKey.prototype, 'type')?.get
    : undefined;
function isCryptoKey(value: unknown): boolean {
  if (cryptoKeyType === undefined || typeof value !== 'object' || value === null) return false;
  try {
    apply(cryptoKeyType, value, []);
    return true;
  } catch {
    return false;
  }
}

/** Node's `util.types`: `lib/internal/util/types.js` adds the two key checks as fixed properties. */
export const types = Object.defineProperties(
  { ...valueTypes },
  {
    isKeyObject: { value: isKeyObject, enumerable: true },
    isCryptoKey: { value: isCryptoKey, enumerable: true },
  },
) as typeof valueTypes & Record<'isKeyObject' | 'isCryptoKey', (value: unknown) => boolean>;
export { isKeyObject, isCryptoKey, types as default };
