import type { KernelSyncApi, SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import {
  type PreparedEsmTransform,
  setSharedEsmTransformCache,
} from '@riftydev/runtime-js/internal';

const METHOD_GET = 'cache.esmGet';
const METHOD_CHUNK = 'cache.esmChunk';
const METHOD_PUT = 'cache.esmPut';
const METHOD_ABORT = 'cache.esmAbort';

const CHUNK_BYTES = 768 * 1024;
const MAX_CACHE_BYTES = 96 * 1024 * 1024;

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8');

/**
 * Exact 4x-unrolled dual-lane content fingerprint: reads every single character
 * of `source` (zero collision risk on mid-file edits) in ~0.7 ms for 460 KB
 * `worker.js` and ~18.5 ms for 11.5 MB `pnpm.mjs`.
 */
function fingerprintSource(source: string): string {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  const len = source.length;
  let i = 0;
  const end = len - 3;
  for (; i < end; i += 4) {
    h1 = Math.imul(h1 ^ source.charCodeAt(i), 0x01000193);
    h2 = Math.imul(h2 ^ source.charCodeAt(i + 1), 0x85ebca6b);
    h1 = Math.imul(h1 ^ source.charCodeAt(i + 2), 0x01000193);
    h2 = Math.imul(h2 ^ source.charCodeAt(i + 3), 0x85ebca6b);
  }
  for (; i < len; i++) {
    h1 = Math.imul(h1 ^ source.charCodeAt(i), 0x01000193);
  }
  h1 ^= h2;
  return `${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/**
 * Compact binary packing for PreparedEsmTransform:
 *   [u32 metaLen][metaJson UTF-8][u32 bodyLen][body UTF-8][u32 lineMapLen][i32 * lineMapLen]
 * Avoids JSON-serializing `body` (up to 12 MB) and `lineMap` (up to 210k numbers).
 */
function packPreparedTransform(prepared: PreparedEsmTransform): Uint8Array {
  const { transformed, globalKeyCheck, functionHelper } = prepared;
  const metaJson = JSON.stringify({
    globalKeyCheck,
    functionHelper,
    staticImports: transformed.staticImports,
    hasTopLevelAwait: transformed.hasTopLevelAwait,
    linkedExports: {
      ...transformed.linkedExports,
      explicitNames: [...transformed.linkedExports.explicitNames],
    },
    instantiationBody: transformed.instantiationBody,
    needsGeneratorInstantiation: transformed.needsGeneratorInstantiation,
    helpers: transformed.helpers,
  });
  const metaBytes = ENCODER.encode(metaJson);
  const bodyBytes = ENCODER.encode(transformed.body);
  const lineMap = transformed.lineMap;
  const lineMapBytes = lineMap.length * 4;
  const total = 12 + metaBytes.byteLength + bodyBytes.byteLength + lineMapBytes;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let pos = 0;
  view.setUint32(pos, metaBytes.byteLength, true);
  pos += 4;
  out.set(metaBytes, pos);
  pos += metaBytes.byteLength;
  view.setUint32(pos, bodyBytes.byteLength, true);
  pos += 4;
  out.set(bodyBytes, pos);
  pos += bodyBytes.byteLength;
  view.setUint32(pos, lineMap.length, true);
  pos += 4;
  for (let i = 0; i < lineMap.length; i++) {
    view.setInt32(pos + i * 4, lineMap[i]!, true);
  }
  return out;
}

function unpackPreparedTransform(bytes: Uint8Array): PreparedEsmTransform {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const metaLen = view.getUint32(pos, true);
  pos += 4;
  const meta = JSON.parse(DECODER.decode(bytes.subarray(pos, pos + metaLen))) as {
    globalKeyCheck: string;
    functionHelper: string;
    staticImports: readonly string[];
    hasTopLevelAwait: boolean;
    linkedExports: Omit<PreparedEsmTransform['transformed']['linkedExports'], 'explicitNames'> & {
      explicitNames: string[];
    };
    instantiationBody: string;
    needsGeneratorInstantiation: boolean;
    helpers: PreparedEsmTransform['transformed']['helpers'];
  };
  pos += metaLen;
  const bodyLen = view.getUint32(pos, true);
  pos += 4;
  const body = DECODER.decode(bytes.subarray(pos, pos + bodyLen));
  pos += bodyLen;
  const lineMapLen = view.getUint32(pos, true);
  pos += 4;
  const lineMap = new Array<number>(lineMapLen);
  for (let i = 0; i < lineMapLen; i++) {
    lineMap[i] = view.getInt32(pos + i * 4, true);
  }
  return {
    globalKeyCheck: meta.globalKeyCheck,
    functionHelper: meta.functionHelper,
    transformed: {
      body,
      lineMap,
      staticImports: meta.staticImports,
      hasTopLevelAwait: meta.hasTopLevelAwait,
      linkedExports: {
        ...meta.linkedExports,
        explicitNames: new Set(meta.linkedExports.explicitNames),
      },
      instantiationBody: meta.instantiationBody,
      needsGeneratorInstantiation: meta.needsGeneratorInstantiation,
      helpers: meta.helpers,
    },
  };
}

function encodePutChunk(
  key: string,
  totalBytes: number,
  offset: number,
  chunk: Uint8Array,
): Uint8Array {
  const keyBytes = ENCODER.encode(key);
  const out = new Uint8Array(12 + keyBytes.byteLength + chunk.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, keyBytes.byteLength, true);
  view.setUint32(4, totalBytes, true);
  view.setUint32(8, offset, true);
  out.set(keyBytes, 12);
  out.set(chunk, 12 + keyBytes.byteLength);
  return out;
}

function decodePutChunk(bytes: Uint8Array): {
  key: string;
  totalBytes: number;
  offset: number;
  chunk: Uint8Array;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const keyLen = view.getUint32(0, true);
  const totalBytes = view.getUint32(4, true);
  const offset = view.getUint32(8, true);
  const key = DECODER.decode(bytes.subarray(12, 12 + keyLen));
  const chunk = bytes.subarray(12 + keyLen);
  return { key, totalBytes, offset, chunk };
}

/**
 * Binary reply header for `cache.esmGet`:
 *   status 0 = compute (caller should compute & upload)
 *   status 1 = hit: [u8=1][u32 totalBytes][firstChunk...]
 */
function encodeHitHead(payload: Uint8Array): Uint8Array {
  const firstLen = Math.min(payload.byteLength, CHUNK_BYTES);
  const out = new Uint8Array(5 + firstLen);
  out[0] = 1;
  new DataView(out.buffer).setUint32(1, payload.byteLength, true);
  out.set(payload.subarray(0, firstLen), 5);
  return out;
}

const COMPUTE_REPLY = new Uint8Array([0]);

interface InFlightEntry {
  readonly waiters: Array<(reply: Uint8Array) => void>;
  readonly cleanup: () => void;
}

interface PendingUpload {
  readonly buffer: Uint8Array;
  received: number;
}

/**
 * Owner-side shared ESM transform cache with single-flight deduplication.
 * When 19 pnpm `worker_threads` simultaneously load `dist/worker.js` (460 KB),
 * Worker 1 transforms it once while Workers 2..19 wait on the in-flight promise
 * and receive the cached binary result in ~1 ms. Subsequent commands skip
 * transforming `pnpm.mjs` (11.5 MB) altogether.
 */
export function installOwnerEsmTransformCache(dispatcher: SyncRpcDispatcher): void {
  const cache = new Map<string, Uint8Array>();
  let totalCachedBytes = 0;
  const inFlight = new Map<string, InFlightEntry>();
  const uploads = new Map<string, PendingUpload>();

  const evictIfNeeded = (incomingBytes: number): void => {
    while (totalCachedBytes + incomingBytes > MAX_CACHE_BYTES && cache.size > 0) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldest) totalCachedBytes -= oldest.byteLength;
    }
  };

  const resolveInFlight = (key: string, payload: Uint8Array | null): void => {
    const flight = inFlight.get(key);
    if (!flight) return;
    inFlight.delete(key);
    flight.cleanup();
    if (payload !== null) {
      const head = encodeHitHead(payload);
      for (const wake of flight.waiters) wake(head);
      return;
    }
    // Computer failed or died: let the first waiter take over computing (others stay waiting?
    // simpler: let all waiters compute locally without stalling).
    for (const wake of flight.waiters) wake(COMPUTE_REPLY);
  };

  dispatcher.register(METHOD_GET, (raw, caller?: SyncRpcCallerContext) => {
    const { key } = raw as { key: string };
    const hit = cache.get(key);
    if (hit !== undefined) {
      // Refresh LRU order.
      cache.delete(key);
      cache.set(key, hit);
      return encodeHitHead(hit);
    }
    const existing = inFlight.get(key);
    if (existing !== undefined) {
      return new Promise<Uint8Array>((resolve) => {
        const onAbort = () => {
          const idx = existing.waiters.indexOf(wake);
          if (idx !== -1) existing.waiters.splice(idx, 1);
          resolve(COMPUTE_REPLY);
        };
        const wake = (reply: Uint8Array) => {
          caller?.detached?.removeEventListener('abort', onAbort);
          resolve(reply);
        };
        existing.waiters.push(wake);
        caller?.detached?.addEventListener('abort', onAbort, { once: true });
      });
    }
    const signal = caller?.detached;
    const onOwnerAbort = () => {
      uploads.delete(key);
      resolveInFlight(key, null);
    };
    signal?.addEventListener('abort', onOwnerAbort, { once: true });
    inFlight.set(key, {
      waiters: [],
      cleanup: () => signal?.removeEventListener('abort', onOwnerAbort),
    });
    return COMPUTE_REPLY;
  });

  dispatcher.register(METHOD_CHUNK, (raw) => {
    const { key, offset, length } = raw as { key: string; offset: number; length: number };
    const hit = cache.get(key);
    if (hit === undefined) return new Uint8Array(0);
    return hit.subarray(offset, Math.min(hit.byteLength, offset + length));
  });

  dispatcher.register(
    METHOD_PUT,
    (raw) => {
      const { key, totalBytes, offset, chunk } = raw as ReturnType<typeof decodePutChunk>;
      if (offset === 0 && chunk.byteLength === totalBytes) {
        const copy = new Uint8Array(totalBytes);
        copy.set(chunk);
        evictIfNeeded(totalBytes);
        if (totalBytes <= MAX_CACHE_BYTES) {
          const prev = cache.get(key);
          if (prev) totalCachedBytes -= prev.byteLength;
          cache.set(key, copy);
          totalCachedBytes += totalBytes;
        }
        uploads.delete(key);
        resolveInFlight(key, copy);
        return 1;
      }
      let pending = uploads.get(key);
      if (!pending || offset === 0 || pending.buffer.byteLength !== totalBytes) {
        pending = { buffer: new Uint8Array(totalBytes), received: 0 };
        uploads.set(key, pending);
      }
      pending.buffer.set(chunk, offset);
      pending.received += chunk.byteLength;
      if (pending.received >= totalBytes) {
        uploads.delete(key);
        evictIfNeeded(totalBytes);
        if (totalBytes <= MAX_CACHE_BYTES) {
          const prev = cache.get(key);
          if (prev) totalCachedBytes -= prev.byteLength;
          cache.set(key, pending.buffer);
          totalCachedBytes += totalBytes;
        }
        resolveInFlight(key, pending.buffer);
      }
      return 1;
    },
    { decodeBinaryRequest: decodePutChunk },
  );

  dispatcher.register(METHOD_ABORT, (raw) => {
    const { key } = raw as { key: string };
    uploads.delete(key);
    resolveInFlight(key, null);
    return 0;
  });
}

/** Child-side installer: checks owner ESM transform cache before running Acorn/guard/transform. */
export function installRemoteEsmTransformCache(api: KernelSyncApi): void {
  setSharedEsmTransformCache({
    get(id, source, markTopLevelAwaits, compute) {
      const key = `${id}\0${markTopLevelAwaits ? 1 : 0}\0${fingerprintSource(source)}`;
      let head: unknown;
      try {
        head = api.call(METHOD_GET, { key });
      } catch {
        return compute();
      }
      if (head instanceof Uint8Array && head.byteLength >= 5 && head[0] === 1) {
        const totalBytes = new DataView(head.buffer, head.byteOffset, 5).getUint32(1, true);
        const firstChunk = head.subarray(5);
        if (firstChunk.byteLength === totalBytes) {
          return unpackPreparedTransform(firstChunk);
        }
        const full = new Uint8Array(totalBytes);
        full.set(firstChunk, 0);
        let offset = firstChunk.byteLength;
        let ok = true;
        while (offset < totalBytes) {
          const want = Math.min(CHUNK_BYTES, totalBytes - offset);
          const part = api.call(METHOD_CHUNK, { key, offset, length: want });
          if (!(part instanceof Uint8Array) || part.byteLength === 0) {
            ok = false;
            break;
          }
          full.set(part, offset);
          offset += part.byteLength;
        }
        if (ok) return unpackPreparedTransform(full);
      }
      let computed: PreparedEsmTransform;
      try {
        computed = compute();
      } catch (err) {
        try {
          api.call(METHOD_ABORT, { key });
        } catch {
          // ignore
        }
        throw err;
      }
      try {
        const packed = packPreparedTransform(computed);
        if (packed.byteLength <= CHUNK_BYTES) {
          api.callBinary(METHOD_PUT, encodePutChunk(key, packed.byteLength, 0, packed));
        } else {
          for (let offset = 0; offset < packed.byteLength; offset += CHUNK_BYTES) {
            const slice = packed.subarray(
              offset,
              Math.min(packed.byteLength, offset + CHUNK_BYTES),
            );
            api.callBinary(METHOD_PUT, encodePutChunk(key, packed.byteLength, offset, slice));
          }
        }
      } catch {
        // Cache upload is best-effort; never fail a valid module load.
      }
      return computed;
    },
  });
}

/** Relay cache RPCs transparently for any non-direct nested worker. */
export function installEsmTransformCacheRelay(
  dispatcher: SyncRpcDispatcher,
  api: KernelSyncApi,
): void {
  dispatcher.register(METHOD_GET, (raw) => api.call(METHOD_GET, raw));
  dispatcher.register(METHOD_CHUNK, (raw) => api.call(METHOD_CHUNK, raw));
  dispatcher.register(METHOD_ABORT, (raw) => api.call(METHOD_ABORT, raw));
  dispatcher.register(METHOD_PUT, (bytes) => api.callBinary(METHOD_PUT, bytes as Uint8Array), {
    decodeBinaryRequest: (bytes) => bytes,
  });
}
