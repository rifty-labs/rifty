/**
 * Host side of isolate guest `crypto.subtle` (ADR-0625): runs real Node v24 WebCrypto inside
 * `createHostBridge`, keeping every `CryptoKey` in a per-call private `Map` with cumulative
 * retained-byte accounting and at most 1 active host OpenSSL/libuv op per call so one guest
 * cannot starve concurrent neighbours on a shared worker.
 */
import { webcrypto } from 'node:crypto';
import {
  type EncodedCryptoKeyMeta,
  MAX_SUBTLE_BYTES,
  MAX_SUBTLE_KEYS,
  MAX_SUBTLE_SUPPORTS_BYTES,
  SUBTLE_OPS,
  SubtleCodecLimit,
  SubtleCodecMalformed,
  type SubtleOp,
  bindSubtleSharedArrayBuffer,
  decodeSubtleArgs,
  encodeSubtleError,
  encodeSubtleValue,
  encodeSupportsResult,
} from './subtle-codec.ts';

if (typeof SharedArrayBuffer === 'function') bindSubtleSharedArrayBuffer(SharedArrayBuffer);

/** Max wire bytes (32 MiB payload + 64 KiB framing so an exact 32 MiB ArrayBuffer/input fits). */
const MAX_WIRE_BYTES = MAX_SUBTLE_BYTES + 64 * 1024;
const MAX_INT32 = 2 ** 31 - 1;
const MAX_ACTIVE_PER_CALL = 1;
const ALLOWED_OPS = new Set<string>(SUBTLE_OPS);

// Captured at host module load so nothing can tamper with them later.
const hostSubtle = webcrypto.subtle as unknown as Record<
  SubtleOp,
  (...args: unknown[]) => Promise<unknown>
>;
const HostCryptoKey = (globalThis as { CryptoKey?: new () => object }).CryptoKey;
const HostSubtleCrypto = (
  globalThis as { SubtleCrypto?: { supports?: (...args: unknown[]) => boolean } }
).SubtleCrypto;
const hostSupports = HostSubtleCrypto?.supports;

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

const isHostCryptoKey = (v: object): v is CryptoKey =>
  HostCryptoKey !== undefined && v instanceof HostCryptoKey;

/** WebIDL `unsigned long` (`ToUint32`) conversion for non-EnforceRange bit lengths (`deriveBits`). */
function webIdlUnsignedLong(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const n = Number(value);
    if (!Number.isFinite(n) || n === 0) return 0;
    return n >>> 0;
  } catch {
    return undefined;
  }
}

/** WebIDL `[EnforceRange] unsigned long` bit length if in range (`0..2^32-1`); otherwise let Node reject. */
function enforcedUnsignedLong(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return undefined;
    return Math.trunc(n);
  } catch {
    return undefined;
  }
}

/** Conservative host memory estimate for a retained `CryptoKey` handle. */
function estimateKeyBytes(key: CryptoKey, inputKeyBytes: number): number {
  const alg = key.algorithm as { length?: unknown; modulusLength?: unknown } | undefined;
  if (typeof alg?.length === 'number' && Number.isFinite(alg.length) && alg.length > 0) {
    return Math.max(inputKeyBytes, Math.ceil(alg.length / 8)) + 512;
  }
  if (
    typeof alg?.modulusLength === 'number' &&
    Number.isFinite(alg.modulusLength) &&
    alg.modulusLength > 0
  ) {
    return Math.ceil(alg.modulusLength / 8) * 6 + 1024;
  }
  return Math.max(inputKeyBytes, 4096);
}

/** Check HMAC `length` in `generateKey`/`deriveKey` BEFORE OpenSSL allocates. */
function checkHmacKeyGenLength(
  alg: unknown,
  retainedKeyBytes: number,
): SubtleCodecLimit | undefined {
  if (typeof alg !== 'object' || alg === null) return undefined;
  const a = alg as { name?: unknown; length?: unknown };
  if (typeof a.name !== 'string' || a.name.toUpperCase() !== 'HMAC') return undefined;
  if (a.length === undefined) return undefined;
  const bits = enforcedUnsignedLong(a.length);
  if (bits === undefined) return undefined;
  if (bits > MAX_SUBTLE_BYTES * 8) {
    return new SubtleCodecLimit(`HMAC key length exceeds ${MAX_SUBTLE_BYTES * 8} bits`);
  }
  const bytes = Math.ceil(bits / 8) + 512;
  if (retainedKeyBytes + bytes > MAX_SUBTLE_BYTES) {
    return new SubtleCodecLimit(
      `CryptoKey retained memory limit (${MAX_SUBTLE_BYTES} bytes) exceeded`,
    );
  }
  return undefined;
}

interface StoredKey {
  readonly key: CryptoKey;
  readonly bytes: number;
}

export interface SubtleHostHooks {
  /** Deliver settled subtle result bytes to `GuestEntry.subtleSettle`. */
  subtleSettle?(id: number, ok: boolean, bytes: Uint8Array): unknown;
}

export interface SubtleHost {
  start(op: unknown, argsBytes: unknown): number;
  release(keyId: unknown): void;
  supports(argsBytes: unknown): Uint8Array;
  close(): void;
  /** Number of real host WebCrypto ops still unsettled (even after `close()`). */
  pendingCount(): number;
}

export function createSubtleHost(
  hooks: SubtleHostHooks,
  refuse: (message: string) => never,
): SubtleHost {
  const keys = new Map<number, StoredKey>();
  let retainedKeyBytes = 0;
  let nextKeyId = 1;
  let nextOpId = 1;
  let activeOps = 0;
  let inFlightBytes = 0;
  let closed = false;

  const resolveKey = (keyId: number): CryptoKey => {
    const entry = keys.get(keyId);
    if (entry === undefined) throw new SubtleCodecMalformed(`unknown key handle ${keyId}`);
    return entry.key;
  };

  const deliver = (id: number, ok: boolean, bytes: Uint8Array): void => {
    if (closed) return;
    try {
      const settled = hooks.subtleSettle?.(id, ok, bytes);
      const then = (settled as PromiseLike<unknown> | null | undefined)?.then;
      if (typeof then === 'function') then.call(settled, undefined, () => {});
    } catch {
      // The isolate is gone: drop cleanly without throwing into the host loop.
    }
  };

  return {
    start(op: unknown, argsBytes: unknown): number {
      if (typeof op !== 'string' || !ALLOWED_OPS.has(op)) {
        refuse('subtleStart: unknown operation');
      }
      if (!(argsBytes instanceof Uint8Array)) {
        refuse('subtleStart: args must be a Uint8Array');
      }
      if (argsBytes.byteLength > MAX_WIRE_BYTES) {
        refuse('subtleStart: args exceed limit');
      }
      if (hooks.subtleSettle === undefined) {
        refuse('subtleStart: no subtleSettle hook');
      }
      if (closed) return 0;

      const byteLen = argsBytes.byteLength;
      if (activeOps >= MAX_ACTIVE_PER_CALL || inFlightBytes + byteLen > MAX_WIRE_BYTES) {
        refuse('subtleStart: in-flight limit exceeded');
      }

      let args: unknown[];
      try {
        args = decodeSubtleArgs(argsBytes, resolveKey, MAX_WIRE_BYTES);
      } catch (error) {
        if (error instanceof SubtleCodecMalformed || error instanceof SubtleCodecLimit) {
          refuse(`subtleStart: ${error.message}`);
        }
        refuse('subtleStart: malformed arguments');
      }

      const opId = nextOpId++;
      if (opId > MAX_INT32) refuse('subtleStart: op id exhausted');

      const fn = hostSubtle[op as SubtleOp];
      if (typeof fn !== 'function') refuse('subtleStart: operation unavailable');

      // Pre-flight output/key memory cap checks BEFORE calling OpenSSL.
      let preflightError: SubtleCodecLimit | undefined;
      let expectedOutBytes = 0;
      if (op === 'deriveBits' && args.length >= 3) {
        const bits = webIdlUnsignedLong(args[2]);
        if (bits !== undefined) {
          if (bits > MAX_SUBTLE_BYTES * 8) {
            preflightError = new SubtleCodecLimit(
              `deriveBits length exceeds ${MAX_SUBTLE_BYTES * 8} bits`,
            );
          } else {
            expectedOutBytes = Math.ceil(bits / 8);
          }
        }
      } else if (op === 'generateKey' && args.length >= 1) {
        preflightError = checkHmacKeyGenLength(args[0], retainedKeyBytes);
      } else if (op === 'deriveKey' && args.length >= 3) {
        preflightError = checkHmacKeyGenLength(args[2], retainedKeyBytes);
      } else if (op === 'importKey' && retainedKeyBytes + byteLen > MAX_SUBTLE_BYTES) {
        preflightError = new SubtleCodecLimit(
          `CryptoKey retained memory limit (${MAX_SUBTLE_BYTES} bytes) exceeded`,
        );
      }

      const reservedBytes = byteLen + expectedOutBytes;
      if (
        preflightError === undefined &&
        (expectedOutBytes > MAX_SUBTLE_BYTES || inFlightBytes + reservedBytes > MAX_WIRE_BYTES * 2)
      ) {
        preflightError = new SubtleCodecLimit(
          `SubtleCrypto in-flight bytes would exceed ${MAX_SUBTLE_BYTES}`,
        );
      }

      activeOps++;
      inFlightBytes += reservedBytes;

      const inputKeyBytes = op === 'importKey' || op === 'unwrapKey' ? byteLen : 0;

      let promise: Promise<unknown>;
      if (preflightError !== undefined) {
        promise = Promise.reject(preflightError);
      } else {
        try {
          promise = fn.apply(hostSubtle, args);
        } catch (syncError) {
          promise = Promise.reject(syncError);
        }
      }

      promise.then(
        (value) => {
          activeOps--;
          inFlightBytes -= reservedBytes;
          if (closed) return;

          const added: { id: number; bytes: number }[] = [];
          const rollback = (): void => {
            for (const entry of added) {
              if (keys.delete(entry.id)) retainedKeyBytes -= entry.bytes;
            }
          };
          try {
            const bytes = encodeSubtleValue(
              value,
              (obj): EncodedCryptoKeyMeta | undefined => {
                if (!isHostCryptoKey(obj)) return undefined;
                if (keys.size >= MAX_SUBTLE_KEYS) {
                  throw new SubtleCodecLimit(
                    `CryptoKey handle limit (${MAX_SUBTLE_KEYS}) exceeded`,
                  );
                }
                const estBytes = estimateKeyBytes(obj, inputKeyBytes);
                if (retainedKeyBytes + estBytes > MAX_SUBTLE_BYTES) {
                  throw new SubtleCodecLimit(
                    `CryptoKey retained memory limit (${MAX_SUBTLE_BYTES} bytes) exceeded`,
                  );
                }
                const id = nextKeyId++;
                if (id > MAX_INT32) {
                  throw new SubtleCodecLimit('CryptoKey handle id space exhausted');
                }
                keys.set(id, { key: obj, bytes: estBytes });
                retainedKeyBytes += estBytes;
                added.push({ id, bytes: estBytes });
                return {
                  id,
                  type: obj.type,
                  extractable: obj.extractable,
                  algorithm: obj.algorithm,
                  usages: obj.usages,
                };
              },
              MAX_WIRE_BYTES,
            );
            deliver(opId, true, bytes);
          } catch (encodeError) {
            rollback();
            deliver(opId, false, encodeSubtleError(encodeError));
          }
        },
        (error) => {
          activeOps--;
          inFlightBytes -= reservedBytes;
          if (closed) return;
          deliver(opId, false, encodeSubtleError(error));
        },
      );

      return opId;
    },

    release(keyId: unknown): void {
      if (!isInt(keyId, 1, MAX_INT32))
        refuse('subtleRelease: keyId must be an integer in 1..2^31-1');
      if (closed) return;
      const entry = keys.get(keyId);
      if (entry !== undefined) {
        keys.delete(keyId);
        retainedKeyBytes -= entry.bytes;
      }
    },

    supports(argsBytes: unknown): Uint8Array {
      if (!(argsBytes instanceof Uint8Array)) {
        refuse('subtleSupports: args must be a Uint8Array');
      }
      if (argsBytes.byteLength > MAX_SUBTLE_SUPPORTS_BYTES) {
        refuse('subtleSupports: args exceed limit');
      }
      let args: unknown[];
      try {
        args = decodeSubtleArgs(argsBytes, resolveKey, MAX_SUBTLE_SUPPORTS_BYTES);
      } catch (error) {
        if (error instanceof SubtleCodecMalformed || error instanceof SubtleCodecLimit) {
          refuse(`subtleSupports: ${error.message}`);
        }
        refuse('subtleSupports: malformed arguments');
      }
      if (typeof hostSupports !== 'function' || HostSubtleCrypto === undefined) {
        return encodeSupportsResult(false, new TypeError('SubtleCrypto.supports is unavailable'));
      }
      try {
        return encodeSupportsResult(
          true,
          Boolean(Reflect.apply(hostSupports, HostSubtleCrypto, args)),
        );
      } catch (error) {
        return encodeSupportsResult(false, error);
      }
    },

    close(): void {
      closed = true;
      keys.clear();
      retainedKeyBytes = 0;
    },

    pendingCount(): number {
      return activeOps;
    },
  };
}
