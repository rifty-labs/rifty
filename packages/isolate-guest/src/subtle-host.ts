/**
 * Host side of isolate guest `crypto.subtle` (ADR-0625): runs real Node v24 WebCrypto inside
 * `createHostBridge`, keeping every `CryptoKey` in a per-call private `Map<number, CryptoKey>`
 * so key material never crosses into the isolate unless explicitly exported, and keys are
 * strictly isolated per call/sandbox and cleared on `close()`.
 */
import { webcrypto } from 'node:crypto';
import {
  type EncodedCryptoKeyMeta,
  MAX_SUBTLE_BYTES,
  MAX_SUBTLE_IN_FLIGHT,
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

const MAX_INT32 = 2 ** 31 - 1;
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
  const keys = new Map<number, CryptoKey>();
  let nextKeyId = 1;
  let nextOpId = 1;
  let inFlight = 0;
  let inFlightBytes = 0;
  let unsettledHostOps = 0;
  let closed = false;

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
      if (argsBytes.byteLength > MAX_SUBTLE_BYTES) {
        refuse('subtleStart: args exceed limit');
      }
      if (hooks.subtleSettle === undefined) {
        refuse('subtleStart: no subtleSettle hook');
      }
      if (closed) return 0;

      const byteLen = argsBytes.byteLength;
      if (inFlight >= MAX_SUBTLE_IN_FLIGHT || inFlightBytes + byteLen > MAX_SUBTLE_BYTES) {
        refuse('subtleStart: in-flight limit exceeded');
      }

      let args: unknown[];
      try {
        args = decodeSubtleArgs(
          argsBytes,
          (keyId) => {
            const k = keys.get(keyId);
            if (k === undefined) throw new SubtleCodecMalformed(`unknown key handle ${keyId}`);
            return k;
          },
          MAX_SUBTLE_BYTES,
        );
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

      inFlight++;
      inFlightBytes += byteLen;
      unsettledHostOps++;

      let promise: Promise<unknown>;
      // Enforce deriveBits output byte cap before OpenSSL allocates.
      if (
        op === 'deriveBits' &&
        args.length >= 3 &&
        typeof args[2] === 'number' &&
        Number.isFinite(args[2]) &&
        args[2] > MAX_SUBTLE_BYTES * 8
      ) {
        promise = Promise.reject(
          new SubtleCodecLimit(`deriveBits length exceeds ${MAX_SUBTLE_BYTES * 8} bits`),
        );
      } else {
        try {
          promise = fn.apply(hostSubtle, args);
        } catch (syncError) {
          promise = Promise.reject(syncError);
        }
      }

      promise.then(
        (value) => {
          unsettledHostOps--;
          inFlight--;
          inFlightBytes -= byteLen;
          if (closed) return;

          const addedIds: number[] = [];
          const rollback = (): void => {
            for (const id of addedIds) keys.delete(id);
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
                const id = nextKeyId++;
                if (id > MAX_INT32) {
                  throw new SubtleCodecLimit('CryptoKey handle id space exhausted');
                }
                keys.set(id, obj);
                addedIds.push(id);
                return {
                  id,
                  type: obj.type,
                  extractable: obj.extractable,
                  algorithm: obj.algorithm,
                  usages: obj.usages,
                };
              },
              MAX_SUBTLE_BYTES,
            );
            deliver(opId, true, bytes);
          } catch (encodeError) {
            rollback();
            deliver(opId, false, encodeSubtleError(encodeError));
          }
        },
        (error) => {
          unsettledHostOps--;
          inFlight--;
          inFlightBytes -= byteLen;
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
      keys.delete(keyId);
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
        args = decodeSubtleArgs(argsBytes, undefined, MAX_SUBTLE_SUPPORTS_BYTES);
      } catch {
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
    },

    pendingCount(): number {
      return unsettledHostOps;
    },
  };
}
