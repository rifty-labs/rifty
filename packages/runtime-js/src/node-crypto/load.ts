/**
 * `node-crypto.wasm`: Node's own crypto (OpenSSL, `src/crypto/*.cc`, `lib/internal/crypto`), one
 * file fetched, compiled and evaluated by the first call that needs it (ADR-0630). This is the
 * part every bundle carries; the file's `rifty:lib` section holds the rest.
 */
import {
  Duplex,
  NotImplementedError,
  Transform,
  Writable,
  admitPool,
  kConnect,
  kMaxLength,
  loadBuiltin,
  primordials,
  rootStreamTick,
} from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { StringDecoder, debuglog } from '@riftydev/io/internal';
import { Buffer } from '../builtins/buffer.ts';
import { constants } from '../builtins/crypto-constants.ts';
import { publicNodeProcess } from '../builtins/process-public.ts';
import { queueIoCompletion } from '../builtins/timers.ts';
import { types } from '../builtins/util-types.ts';
import { format, inspect } from '../builtins/util.ts';
import { type AssetFile, atLoad, loadAsset, wasmLibrary } from '../internal/asset-file.ts';
import { viewBytes } from './bytes.ts';
import { nodeCryptoAssetUrl } from './generated/asset-url.ts';
import { type NodeCrypto, loadedNodeCrypto, setLoadedNodeCrypto } from './loaded.ts';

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
  /** A turn of its own, which holds the process: the end of a job, `Environment::SetImmediate`. */
  readonly schedule: (run: () => void) => void;
  readonly emitWarning: (...args: unknown[]) => void;
  /** `process.env` */
  readonly env: () => Readonly<Record<string, string | undefined>>;
  /** `process.argv` */
  readonly argv: () => readonly string[];
  readonly process: () => object;
  readonly kConnect: typeof kConnect;
  readonly nextTick: typeof rootStreamTick;
  readonly queueMicrotask: typeof queueMicrotask;
  readonly debuglog: typeof debuglog;
  /** The program's built-ins, for `tls`. */
  readonly builtin: (id: string) => Record<string, unknown>;
  readonly StringDecoder: typeof StringDecoder;
  readonly Duplex: typeof Duplex;
  readonly Transform: typeof Transform;
  readonly Writable: typeof Writable;
  readonly gap: (feature: string) => never;
}

const HostFunction = Function;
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
  env: () => (publicNodeProcess() as { env: Record<string, string | undefined> }).env,
  argv: () => (publicNodeProcess() as { argv: string[] }).argv,
  process: () => publicNodeProcess() as object,
  kConnect,
  nextTick: rootStreamTick,
  queueMicrotask: globalThis.queueMicrotask.bind(globalThis),
  debuglog,
  builtin: (id) => loadBuiltin(id) as Record<string, unknown>,
  StringDecoder,
  Duplex,
  Transform,
  Writable,
  gap: (feature) => {
    throw new NotImplementedError(feature);
  },
};

const FILE: AssetFile = {
  name: 'node-crypto.wasm',
  neededBy: 'node:crypto',
  sibling: atLoad(nodeCryptoAssetUrl),
};

/** Loads the asset on the first call; a failure is not kept (`loadAsset`). */
export function nodeCrypto(): NodeCrypto {
  const known = loadedNodeCrypto();
  if (known !== undefined) return known;
  const asset = loadAsset(FILE, (bytes) => {
    const [module, js] = wasmLibrary(bytes);
    const create = new HostFunction('module', 'deps', js) as (
      module: WebAssembly.Module,
      deps: NodeCryptoDeps,
    ) => NodeCrypto;
    return create(module, deps);
  });
  setLoadedNodeCrypto(asset);
  return asset;
}
