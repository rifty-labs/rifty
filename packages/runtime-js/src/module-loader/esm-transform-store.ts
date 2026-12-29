/**
 * Guest side of the session's ESM transform store (ADR-0631): a realm asks its host for the plan
 * another realm made of the same source, and offers the plan it made. The loader seam is
 * {@link EsmTransformStore}; this client speaks it over the kernel's sync RPC.
 *
 * Key: transform code identity (`CODE_ID`), the top-level-await marking, the source
 * length, SHA-512 of the source's UTF-8 (well-formed sources only: UTF-8 is injective there).
 * Asked only for sources of at least {@link ESM_STORE_MIN_SOURCE} code units at a path the host
 * admits (a path the project's guests can write). Any refusal or failure of the transport turns
 * the client off for its realm: the loader transforms as without a store.
 */
import { Sha512 } from '../builtins/crypto-sha512.ts';
import { type EsmPlanRecord, decodeEsmPlanRecord, encodeEsmPlanRecord } from './esm-plan-record.ts';

export const ESM_STORE_GET = 'esmStore.get';
export const ESM_STORE_PUT = 'esmStore.put';
/** Below it two round trips and the hash cost more than the transform (ADR-0631). */
export const ESM_STORE_MIN_SOURCE = 64 * 1024;
/** A put is one ring frame: method header + key + record stay under the 1 MiB ring payload. */
export const ESM_STORE_MAX_FRAME = 1024 * 1024 - 64 * 1024;

/** The loader's seam (`ModuleLoaderOptions.esmTransformStore`). No method throws. */
export interface EsmTransformStore {
  /**
   * The module file `id` was read: `source` is what a replacing UTF-8 decoder gives for `bytes`, all
   * of them. Its key may be made from them; a store that makes none so has no use for this.
   */
  decoded?(id: string, source: string, bytes: Uint8Array): void;
  /** The record stored for `source` loaded as `id`, or `undefined`. */
  get(id: string, source: string, markTopLevelAwaits: boolean): EsmPlanRecord | undefined;
  /** Offers the record this realm just made from `source`. */
  put(id: string, source: string, markTopLevelAwaits: boolean, record: EsmPlanRecord): void;
}

export interface EsmTransformStoreClientOptions {
  readonly call: (method: string, payload: unknown) => unknown;
  readonly callBinary: (method: string, payload: Uint8Array) => unknown;
  /** Whether a module at `id` may use the store (its path is one a guest can write). */
  readonly admits: (id: string) => boolean;
  /** Transform code identity; tests set another. */
  readonly codeId?: string;
}

/**
 * This module's URL. A build serves it in a content-hashed chunk whose hash covers the chunks it
 * imports (the transform, the record codec); every realm of one owner session loads one
 * deployment. Dev: an edited module reloads the page, ending the owner and its store.
 */
const CODE_ID = import.meta.url;
const reflectApply = Reflect.apply;
const bytesIndexOf = Uint8Array.prototype.indexOf;
const regExpTest = RegExp.prototype.test;
const stringIncludes = String.prototype.includes;
/** A lone surrogate (ES2018 `u` mode reads a pair as one code point). */
const LONE_SURROGATE = /\p{Cs}/u;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const Uint8ArrayCtor = Uint8Array;

/**
 * UTF-8 of `source` (`bytes`) is its alone: no lone surrogate, which encodes as U+FFFD (EF BF BD).
 * The pattern runs only when the bytes hold a U+FFFD.
 */
function wellFormed(source: string, bytes: Uint8Array): boolean {
  for (
    let i = reflectApply(bytesIndexOf, bytes, [0xef]) as number;
    i !== -1;
    i = reflectApply(bytesIndexOf, bytes, [0xef, i + 1]) as number
  ) {
    if (bytes[i + 1] === 0xbf && bytes[i + 2] === 0xbd)
      return !reflectApply(regExpTest, LONE_SURROGATE, [source]);
  }
  return true;
}

function hex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += (bytes[i] as number).toString(16).padStart(2, '0');
  return out;
}

/** Frame of a put: u32 key length, key UTF-8, record UTF-8. */
export function encodeEsmStorePut(key: string, record: string): Uint8Array {
  const keyBytes = encoder.encode(key);
  const recordBytes = encoder.encode(record);
  const out = new Uint8ArrayCtor(4 + keyBytes.length + recordBytes.length);
  new DataView(out.buffer).setUint32(0, keyBytes.length, true);
  out.set(keyBytes, 4);
  out.set(recordBytes, 4 + keyBytes.length);
  return out;
}

/** The put frame's parts, or `null` when it is not one. */
export function decodeEsmStorePut(
  frame: Uint8Array,
): { readonly key: string; readonly record: Uint8Array } | null {
  if (frame.length < 4) return null;
  const keyLength = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(
    0,
    true,
  );
  if (keyLength === 0 || 4 + keyLength > frame.length) return null;
  return {
    key: decoder.decode(frame.subarray(4, 4 + keyLength)),
    record: frame.slice(4 + keyLength),
  };
}

export function createEsmTransformStoreClient(
  options: EsmTransformStoreClientOptions,
): Required<EsmTransformStore> {
  const { call, callBinary, admits } = options;
  const codeId = options.codeId ?? CODE_ID;
  let on = true;
  // The key of the last source asked: a miss's put follows its get for the same string.
  let last: { readonly source: string; readonly key: string } | undefined;
  // The last large ES module read whole, `bytes` the UTF-8 of `source`: until its key is asked or the
  // next one is read.
  let file: { readonly source: string; readonly bytes: Uint8Array } | undefined;
  // Read again, a loaded module is cached: its bytes are not kept. If its text changed, it is encoded.
  const loaded = Object.create(null) as Record<string, true>;

  /** For good: the transport refused or failed. */
  const turnOff = (): void => {
    on = false;
    file = undefined;
  };

  const keyOf = (id: string, source: string, tla: boolean): string | undefined => {
    // By text, the same string at once. Taken: the bytes go with the module's own load.
    const read = file?.source === source ? file : undefined;
    if (read !== undefined) file = undefined;
    // `admits` first, every time: the last source's key is the bytes', never the path's.
    if (source.length < ESM_STORE_MIN_SOURCE) return undefined;
    loaded[id] = true;
    if (!on || !admits(id)) return undefined;
    if (last?.source === source) return `${tla ? 1 : 0}${last.key}`;
    let bytes = read?.bytes;
    if (bytes === undefined) {
      bytes = encoder.encode(source);
      if (!wellFormed(source, bytes)) return undefined;
    }
    const hash = new Sha512(64);
    hash.update(bytes);
    const key = `\n${source.length}\n${hex(hash.digest())}\n${codeId}`;
    last = { source, key };
    return `${tla ? 1 : 0}${key}`;
  };

  return {
    decoded(id, source, bytes) {
      if (!on || source.length < ESM_STORE_MIN_SOURCE) return;
      // No U+FFFD: the decoder replaced nothing, so `bytes` are what `source` encodes to.
      const lossless = !reflectApply(stringIncludes, source, ['\ufffd']);
      file = lossless && !loaded[id] ? { source, bytes } : undefined;
    },
    get(id, source, markTopLevelAwaits) {
      const key = keyOf(id, source, markTopLevelAwaits);
      if (key === undefined) return undefined;
      let reply: unknown;
      try {
        reply = call(ESM_STORE_GET, { key });
      } catch {
        turnOff();
        return undefined;
      }
      if (!(reply instanceof Uint8ArrayCtor)) {
        turnOff();
        return undefined;
      }
      return reply.length === 0
        ? undefined
        : (decodeEsmPlanRecord(decoder.decode(reply)) ?? undefined);
    },
    put(id, source, markTopLevelAwaits, record) {
      const key = keyOf(id, source, markTopLevelAwaits);
      if (key === undefined) return;
      const frame = encodeEsmStorePut(key, encodeEsmPlanRecord(record));
      if (frame.length > ESM_STORE_MAX_FRAME) return;
      try {
        callBinary(ESM_STORE_PUT, frame);
      } catch {
        turnOff();
      }
    },
  };
}
