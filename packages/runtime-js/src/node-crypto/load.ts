/**
 * `node-crypto.wasm`: Node's own crypto (OpenSSL, `src/crypto/*.cc`, `lib/internal/crypto`), one
 * file fetched, compiled and evaluated by the first call that needs it (ADR-0630). This is the
 * part every bundle carries; the file's `rifty:lib` section holds the rest.
 */
import {
  NotImplementedError,
  Transform,
  Writable,
  admitPool,
  kMaxLength,
  primordials,
} from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { StringDecoder } from '@riftydev/io/internal';
import { Buffer } from '../builtins/buffer.ts';
import { constants } from '../builtins/crypto-constants.ts';
import { publicNodeProcess } from '../builtins/process-public.ts';
import { queueIoCompletion } from '../builtins/timers.ts';
import { types } from '../builtins/util-types.ts';
import { format, inspect } from '../builtins/util.ts';
import { viewBytes } from './bytes.ts';
import { nodeCryptoAssetUrl } from './generated/asset-url.ts';
import { type NodeCrypto, loadedNodeCrypto, setLoadedNodeCrypto } from './loaded.ts';

/** Global key of a host that serves the file elsewhere than beside its bundle's files. */
export const NODE_CRYPTO_WASM_URL_ENV = '__RIFTY_NODE_CRYPTO_WASM_URL' as const;

/** What the asset takes from the realm: rifty's own modules, one identity with the program's. */
export interface NodeCryptoDeps {
  readonly primordials: typeof primordials;
  readonly Buffer: typeof Buffer;
  readonly kMaxLength: number;
  readonly constants: object;
  readonly format: unknown;
  readonly inspect: unknown;
  readonly kIsNodeError: symbol;
  readonly types: typeof types;
  readonly now: () => number;
  readonly randomFill: (bytes: Uint8Array) => void;
  readonly viewBytes: typeof viewBytes;
  readonly schedule: (run: () => void) => void;
  readonly emitWarning: (...args: unknown[]) => void;
  readonly StringDecoder: typeof StringDecoder;
  readonly Transform: typeof Transform;
  readonly Writable: typeof Writable;
  readonly gap: (feature: string) => never;
}

type ReadFile = (path: string | URL) => Uint8Array<ArrayBuffer>;
// Captured at load, before a program's globals: a browser worker's request, else Node's file read.
const HostXhr = typeof XMLHttpRequest === 'function' ? XMLHttpRequest : undefined;
const readNodeFile = ((): ReadFile | undefined => {
  if (HostXhr !== undefined || typeof process === 'undefined') return undefined;
  const { getBuiltinModule } = process as unknown as {
    getBuiltinModule?: (id: string) => { readFileSync: ReadFile };
  };
  return getBuiltinModule?.('node:fs').readFileSync;
})();
const { Module } = WebAssembly;
const { customSections } = Module;
const HostFunction = Function;
const HostTextDecoder = TextDecoder;
const HostURL = URL;
const platformCrypto = globalThis.crypto;
const platformRandom = platformCrypto?.getRandomValues.bind(platformCrypto);

/** False in the isolate guest, whose build replaces this module: it has no file or network. */
export const nodeCryptoAvailable: boolean = true;

function assetUrl(): string {
  const configured = (globalThis as Record<string, unknown>)[NODE_CRYPTO_WASM_URL_ENV];
  if (typeof configured === 'string' && configured.length > 0) return configured;
  return nodeCryptoAssetUrl();
}

function readAsset(url: string): BufferSource {
  if (readNodeFile !== undefined)
    return readNodeFile(url.startsWith('file:') ? new HostURL(url) : url);
  // A worker's synchronous request takes a `responseType`; only a window's does not.
  const xhr = new (HostXhr as typeof XMLHttpRequest)();
  xhr.open('GET', url, false);
  xhr.responseType = 'arraybuffer';
  xhr.send();
  if (xhr.status !== 200) throw new Error(`HTTP ${xhr.status}`);
  return xhr.response as ArrayBuffer;
}

function randomFill(bytes: Uint8Array): void {
  for (let at = 0; at < bytes.length; at += 65536)
    platformRandom(bytes.subarray(at, at + 65536) as Uint8Array<ArrayBuffer>);
}

const deps: NodeCryptoDeps = {
  primordials,
  Buffer,
  kMaxLength,
  constants,
  format,
  inspect,
  kIsNodeError: kIsNodeError as unknown as symbol,
  types,
  now: primordials.DateNow as () => number,
  randomFill,
  viewBytes,
  schedule: (run) => {
    queueIoCompletion(() => admitPool(run));
  },
  emitWarning: (...args) =>
    (publicNodeProcess() as { emitWarning(...args: unknown[]): void }).emitWarning(...args),
  StringDecoder,
  Transform,
  Writable,
  gap: (feature) => {
    throw new NotImplementedError(feature);
  },
};

/** Loads the asset on the first call. A failure names the URL and is not kept: the next call retries. */
export function nodeCrypto(): NodeCrypto {
  const known = loadedNodeCrypto();
  if (known !== undefined) return known;
  const url = assetUrl();
  try {
    const module = new Module(readAsset(url));
    const [lib] = customSections(module, 'rifty:lib');
    if (lib === undefined) throw new Error('not the node-crypto module');
    const create = new HostFunction('module', 'deps', new HostTextDecoder().decode(lib)) as (
      module: WebAssembly.Module,
      deps: NodeCryptoDeps,
    ) => NodeCrypto;
    const asset = create(module, deps);
    setLoadedNodeCrypto(asset);
    return asset;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`rifty: node:crypto could not load ${url}: ${reason}`, { cause });
  }
}
