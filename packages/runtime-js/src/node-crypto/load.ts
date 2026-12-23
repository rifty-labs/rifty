/**
 * `node-crypto.wasm`: Node's own crypto (OpenSSL, `src/crypto/*.cc`, `lib/internal/crypto`), one
 * file fetched, compiled and evaluated by the first call that needs it (ADR-0630). This is the
 * part every bundle carries; the file's `rifty:lib` section holds the rest.
 */
import { NotImplementedError, Writable, admitPool, primordials } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { Buffer } from '../builtins/buffer.ts';
import { constants } from '../builtins/crypto-constants.ts';
import { publicNodeProcess } from '../builtins/process-public.ts';
import { queueIoCompletion } from '../builtins/timers.ts';
import { types } from '../builtins/util-types.ts';
import { format, inspect } from '../builtins/util.ts';
import { type AssetFile, loadAsset } from '../internal/asset-file.ts';
import { viewBytes } from './bytes.ts';
import { nodeCryptoAssetUrl } from './generated/asset-url.ts';
import { type NodeCrypto, loadedNodeCrypto, setLoadedNodeCrypto } from './loaded.ts';

/** What the asset takes from the realm: rifty's own modules, one identity with the program's. */
export interface NodeCryptoDeps {
  readonly primordials: typeof primordials;
  readonly Buffer: typeof Buffer;
  readonly constants: object;
  readonly format: unknown;
  readonly inspect: unknown;
  readonly kIsNodeError: symbol;
  readonly types: typeof types;
  readonly now: () => number;
  readonly randomFill: (bytes: Uint8Array) => void;
  readonly viewBytes: typeof viewBytes;
  readonly schedule: (run: () => void) => void;
  readonly deprecate: (message: string, code: string) => void;
  readonly Writable: typeof Writable;
  readonly gap: (feature: string) => never;
}

const { Module } = WebAssembly;
const { customSections } = Module;
const HostFunction = Function;
const HostTextDecoder = TextDecoder;
const platformCrypto = globalThis.crypto;
const platformRandom = platformCrypto?.getRandomValues.bind(platformCrypto);

/** False in the isolate guest, whose build replaces this module: it has no file or network. */
export const nodeCryptoAvailable: boolean = true;

function randomFill(bytes: Uint8Array): void {
  for (let at = 0; at < bytes.length; at += 65536)
    platformRandom(bytes.subarray(at, at + 65536) as Uint8Array<ArrayBuffer>);
}

const deps: NodeCryptoDeps = {
  primordials,
  Buffer,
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
  deprecate: (message, code) => {
    const process = publicNodeProcess() as {
      emitWarning(message: string, type: string, code: string): void;
    };
    process.emitWarning(message, 'DeprecationWarning', code);
  },
  Writable,
  gap: (feature) => {
    throw new NotImplementedError(feature);
  },
};

const FILE: AssetFile = {
  name: 'node-crypto.wasm',
  neededBy: 'node:crypto',
  sibling: nodeCryptoAssetUrl,
};

/** Loads the asset on the first call; a failure is not kept (`loadAsset`). */
export function nodeCrypto(): NodeCrypto {
  const known = loadedNodeCrypto();
  if (known !== undefined) return known;
  const asset = loadAsset(FILE, (bytes) => {
    const module = new Module(bytes);
    const [lib] = customSections(module, 'rifty:lib');
    if (lib === undefined) throw new Error('not the node-crypto module');
    const create = new HostFunction('module', 'deps', new HostTextDecoder().decode(lib)) as (
      module: WebAssembly.Module,
      deps: NodeCryptoDeps,
    ) => NodeCrypto;
    return create(module, deps);
  });
  setLoadedNodeCrypto(asset);
  return asset;
}
