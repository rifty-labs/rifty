/**
 * The open project's ESM transform store (ADR-0631): plan records guest realms made, served to
 * the project's other realms. Opaque bytes, never parsed here. Lives while the project is open:
 * close unregisters both methods and drops every record.
 */
import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { ESM_STORE_GET, ESM_STORE_PUT, decodeEsmStorePut } from '@riftydev/runtime-js/internal';

/** Bytes of records + keys (UTF-16 units) the store keeps; least recently used leaves first. */
export const ESM_STORE_MAX_BYTES = 16 * 1024 * 1024;
const MAX_KEY = 4096;
const MISS = new Uint8Array(0);

export interface OwnerEsmTransformStore {
  /** The only writer. */
  admit(key: string, record: Uint8Array): void;
  read(key: string): Uint8Array | undefined;
  readonly bytes: number;
}

export function createOwnerEsmTransformStore(
  maxBytes = ESM_STORE_MAX_BYTES,
): OwnerEsmTransformStore {
  const records = new Map<string, Uint8Array>();
  let bytes = 0;
  const sizeOf = (key: string, record: Uint8Array) => key.length + record.length;
  const read = (key: string): Uint8Array | undefined => {
    const record = records.get(key);
    if (record === undefined) return undefined;
    records.delete(key);
    records.set(key, record);
    return record;
  };
  return {
    admit(key, record) {
      const size = sizeOf(key, record);
      // A held key's record stays and counts as used: a refill does not evict the parts it has put.
      if (read(key) !== undefined || size > maxBytes) return;
      for (const [oldKey, old] of records) {
        if (bytes + size <= maxBytes) break;
        records.delete(oldKey);
        bytes -= sizeOf(oldKey, old);
      }
      records.set(key, record);
      bytes += size;
    },
    read,
    get bytes() {
      return bytes;
    },
  };
}

/** Serve a fresh store over `dispatcher`; the returned function ends it. */
export function installProjectEsmTransformStore(
  dispatcher: SyncRpcDispatcher,
  store: OwnerEsmTransformStore = createOwnerEsmTransformStore(),
): () => void {
  dispatcher.register(ESM_STORE_GET, (request) => {
    const key = (request as { key?: unknown } | null)?.key;
    return (typeof key === 'string' && store.read(key)) || MISS;
  });
  dispatcher.register(
    ESM_STORE_PUT,
    (put) => {
      // A decoded frame only; a JSON put, or a frame that did not decode, is ignored.
      const { key, record } = (put ?? {}) as { key?: unknown; record?: unknown };
      if (typeof key === 'string' && key.length <= MAX_KEY && record instanceof Uint8Array) {
        store.admit(key, record);
      }
      return null;
    },
    { decodeBinaryRequest: decodeEsmStorePut },
  );
  return () => {
    dispatcher.unregister(ESM_STORE_GET);
    dispatcher.unregister(ESM_STORE_PUT);
  };
}
