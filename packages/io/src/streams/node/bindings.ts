import { streamEventKeys } from '../../abort-signal-patch.ts';
import { Buffer } from '../../buffer.ts';
import { loadBuiltin } from '../../builtin-registry.ts';
import { NotImplementedError, kIsNodeError } from '../../errors.ts';
import { EventEmitter } from '../../event-emitter.ts';
import { resistingOnceOptions } from '../../node-event-target-symbols.ts';
import { primordials } from '../../primordials/node-primordials.ts';
/**
 * Bindings of Node v24.16.0's generated stream core (ADR-0575 §2; `generated/node-streams.js`): the
 * `internalBinding(id)` and `require(id)` of what its modules read outside the generated set. A host
 * creates its core as Node does, one per process, over that process object itself (a member call
 * site's receiver is the process, an unbound one's is none):
 * `createNodeStreamCore(b.internalBinding, b.bind, process)` with `b = coreBindings()`. The
 * `primordials` are no parameter: the generated file imports io's one object itself
 * (`primordials/node-primordials.ts`, Node's own `per_context/primordials.js` unedited, ADR-0580).
 *
 * Two capture moments:
 * - module evaluation (before guest code): JS intrinsics — the bindings' own reads come from that
 *   object; plus `LOAD_GLOBALS`. A guest's later `Array.prototype.push = …` or
 *   `globalThis.Promise = …` does not reach the core. Chromium 108 floor gaps
 *   (`SymbolDispose`, `SymbolAsyncDispose`, `PromiseWithResolvers`) are seeded in
 *   `node-primordials.ts` only when absent on the engine.
 * - the first `coreBindings()` (after the host installs its web classes — the isolate guest's
 *   `setUp()` — and before guest code): `HOST_GLOBALS`, and the rifty members re-bound as Node
 *   internals (`util.inspect`/`format`/`debuglog`, `util/types` brands, `Buffer[Symbol.species]`): io's
 *   own test loads this module with no `util` registered. One the realm lacks then throws by name.
 *
 * The rest repeats Node's bindings by hand: each is a captured host object, a primordial or a rifty
 * module (member), or a brand check, symbol, data table or named gap probed against Node's
 * (`tests/integration/node-streams-differential/bindings-vs-node.mts`). The rifty code behind the
 * bindings does not capture: `buffer`, `events`' hosts, `fs`, process' `nextTick`, vfs, …
 * (`runtime-js/post-guest-paths-use-replaceable-intrinsics`).
 * - `rifty-io/errors`: the realm's one `kIsNodeError` (ADR-0581), in place of `internal/errors`' own.
 * - io owns events, string_decoder and the captured util members. Public buffer and async_hooks
 *   follow the registry after registration. Hosts provide fs and url when used.
 * - EventTarget keys are shared by the generated core and the host's later installation.
 * - Named gaps:
 *   `FileHandle` (no rifty one: nothing is an instance); StreamBase handles (`stream_wrap`),
 *   `uv.errname`/`getErrorMap`, `emitWarningSync` throw `NotImplementedError` — no path the core
 *   runs without a native handle reaches them.
 */
import { AsyncResource } from '../../util/async-resource.ts';
import { debuglog } from '../../util/debuglog.ts';
import { format } from '../../util/inspect.ts';
import { inspect } from '../../util/inspect.ts';
import stringDecoderModule from '../../util/string_decoder.ts';
import { isNativeError, isPromise } from '../../util/util-types.ts';

type Mod = Record<string, unknown>;
type Uncurried = (self: unknown, ...args: unknown[]) => unknown;
type Table = Readonly<Record<string, () => unknown>>;

const P = primordials as unknown as {
  ArrayBufferIsView: (v: unknown) => boolean;
  ArrayBufferPrototypeGetByteLength: Uncurried;
  ArrayPrototypeSort: (self: string[]) => string[];
  Error: ErrorConstructor;
  Int32Array: Int32ArrayConstructor;
  ObjectKeys: (value: object) => string[];
  ReflectGetOwnPropertyDescriptor: typeof Reflect.getOwnPropertyDescriptor;
  Symbol: SymbolConstructor;
  SymbolHasInstance: symbol;
  SymbolSpecies: symbol;
  TypedArrayPrototypeGetSymbolToStringTag: Uncurried;
  uncurryThis: (fn: unknown) => Uncurried;
};

const { TypedArrayPrototypeGetSymbolToStringTag } = P;
/** `uncurryThis` of a prototype getter; it throws on a value without the slot it reads. */
const getterOf = (C: unknown, key: string): Uncurried | undefined => {
  const get =
    typeof C === 'function'
      ? P.ReflectGetOwnPropertyDescriptor((C as { prototype: object }).prototype, key)?.get
      : undefined;
  return get === undefined ? undefined : P.uncurryThis(get);
};
/** JS globals the bindings read that are no primordial, captured when this module evaluates. */
export const LOAD_GLOBALS = ['SharedArrayBuffer'] as const;
// Node's file skips `SharedArrayBuffer` (absent without cross-origin isolation).
const sharedArrayBufferByteLength = /* @__PURE__ */ (() =>
  getterOf((globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer, 'byteLength'))();
/** The host's web classes the bindings read, captured at the first `coreBindings()`. */
export const HOST_GLOBALS = [
  'AbortController',
  'AbortSignal',
  'TextEncoder',
  'ReadableStream',
  'WritableStream',
  'ByteLengthQueuingStrategy',
  'CountQueuingStrategy',
  'queueMicrotask',
  'Blob',
] as const;
/** `value`, or a throw naming what the realm lacks: no binding is an `undefined` captured in silence. */
function present<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new P.Error(`node-streams: this realm has no ${what} when the core is created`);
  return value;
}
function captureHost() {
  const g = globalThis as unknown as Record<(typeof HOST_GLOBALS)[number], unknown>;
  const global = (name: (typeof HOST_GLOBALS)[number]) => present(g[name], name);
  // No such getter (the isolate's ceiling classes, ADR-0557): nothing is one of theirs.
  const getter = (name: (typeof HOST_GLOBALS)[number], key: string) => getterOf(global(name), key);
  const Controller = global('AbortController') as typeof AbortController;
  const Signal = global('AbortSignal') as typeof AbortSignal;
  // operators.js map() composes zero or one signal. Chromium 108 can drop a
  // weakly held result even with a live Request observing its cancellation.
  const relay = {
    any(sources: readonly AbortSignal[]) {
      const controller = new Controller();
      const source = sources[0];
      if (source) {
        const forward = () => controller.abort(source.reason);
        if (source.aborted) forward();
        else source.addEventListener('abort', forward, resistingOnceOptions());
      }
      return controller.signal;
    },
  };
  return {
    AbortController: Controller,
    AbortSignal: typeof Signal.any === 'function' ? Signal : relay,
    TextEncoder: global('TextEncoder'),
    ReadableStream: global('ReadableStream'),
    WritableStream: global('WritableStream'),
    ByteLengthQueuingStrategy: global('ByteLengthQueuingStrategy'),
    CountQueuingStrategy: global('CountQueuingStrategy'),
    queueMicrotask: global('queueMicrotask'),
    blobSize: getter('Blob', 'size'),
    readableLocked: getter('ReadableStream', 'locked'),
    writableLocked: getter('WritableStream', 'locked'),
  };
}
let hostAtCreation: ReturnType<typeof captureHost> | undefined;
const host = (): ReturnType<typeof captureHost> => hostAtCreation as ReturnType<typeof captureHost>;

/** True when `get(value)` does not throw: `value` carries the slot the getter checks. */
function branded(get: Uncurried | undefined, value: unknown): boolean {
  if (get === undefined) return false;
  try {
    get(value);
    return true;
  } catch {
    return false;
  }
}
/** `f` without the name a property key would give it (Node's C++ and returned arrows have none). */
const anonymous = <T>(f: T): T => f;
const gap = (feature: string) => () => {
  throw new NotImplementedError(feature);
};
/** A class whose construction is a named gap (a StreamBase handle rifty has no native for). */
const gapClass = (feature: string) =>
  class {
    constructor() {
      throw new NotImplementedError(feature);
    }
  };

/**
 * A rifty module by bare id through io's builtin registry (cached below; `primordials-only`).
 */
function rifty(id: string): Mod {
  const m = loadBuiltin(id);
  if (m === null) throw new P.Error(`node-streams: node:${id} is not registered in this realm`);
  return m;
}
/** `require(id)` of an id outside the generated set (the generator's `EXPECTED.bindings`). */
const MODULES = {
  __proto__: null,
  async_hooks: () => loadBuiltin('async_hooks') ?? { AsyncResource },
  // The live module, as Node's core reads its `buffer`: a guest's patch made before zlib.js loads
  // (`kMaxLength`, `Buffer`) reaches it.
  buffer: () => loadBuiltin('buffer') ?? { Buffer },
  events: () => EventEmitter,
  fs: () => rifty('fs'),
  // ADR-0581: this realm's `kIsNodeError`, in place of `internal/errors`' module-local one.
  'rifty-io/errors': () => ({ kIsNodeError }),
  string_decoder: () => stringDecoderModule,
  url: () => rifty('url'),
  util: () => rifty('util'),
  'internal/abort_controller': () => ({
    AbortController: host().AbortController,
    AbortSignal: host().AbortSignal,
  }),
  // Node's `internalBinding('symbols').owner_symbol`: the key a zlib handle names its stream by.
  'internal/async_hooks': () => ({ symbols: { owner_symbol: P.Symbol('owner_symbol') } }),
  // Node: `object?.[kHandle] !== undefined`, the brand of its own Blob; here the host's (or the
  // isolate's Node) Blob brand.
  'internal/blob': () => ({ isBlob: (object: unknown) => branded(host().blobSize, object) }),
  'internal/buffer': () => ({ FastBuffer: atCreation().FastBuffer }),
  'internal/encoding': () => ({ TextEncoder: host().TextEncoder }),
  'internal/event_target': streamEventKeys,
  'internal/fs/promises': () => ({
    FileHandle: class FileHandle {
      constructor() {
        throw new NotImplementedError('fs.promises.FileHandle');
      }
      static [P.SymbolHasInstance](): boolean {
        return false;
      }
    },
    kRef: P.Symbol('kRef'),
    kUnref: P.Symbol('kUnref'),
  }),
  'internal/process/task_queues': () => ({ queueMicrotask: host().queueMicrotask }),
  'internal/process/warning': () => ({ emitWarningSync: gap('process.emitWarningSync') }),
  // Node's public `util.debuglog` is this function; rifty's `util.debuglog`.
  'internal/util/debuglog': () => ({ debuglog: atCreation().debuglog }),
  // Node's errors read `internal/util/inspect`, not the public `util` object: a guest's later
  // `util.inspect = …` does not reach an `ERR_*` text.
  'internal/util/inspect': () => ({ inspect: atCreation().inspect, format: atCreation().format }),
  // Node's internal/util/types.js: `isUint8Array` by the TypedArray tag getter,
  // `isArrayBufferView` = `P.ArrayBufferIsView`; `isAnyArrayBuffer` (C++) by the byteLength brands.
  'internal/util/types': () => ({
    // C++: no name, length 0.
    isAnyArrayBuffer: anonymous(
      (...args: unknown[]) =>
        branded(P.ArrayBufferPrototypeGetByteLength, args[0]) ||
        branded(sharedArrayBufferByteLength, args[0]),
    ),
    isArrayBufferView: P.ArrayBufferIsView,
    // `stream._isUint8Array`. Named by its key: a bundler renames a top-level function on a collision.
    isUint8Array: (value: unknown) =>
      TypedArrayPrototypeGetSymbolToStringTag(value) === 'Uint8Array',
  }),
  // rifty never builds a startup snapshot; Node's reads its flag buffer (`0`, not `false`).
  'internal/v8/startup_snapshot': () => ({ namespace: { isBuildingSnapshot: () => 0 } }),
  'internal/webstreams/queuingstrategies': () => ({
    ByteLengthQueuingStrategy: host().ByteLengthQueuingStrategy,
    CountQueuingStrategy: host().CountQueuingStrategy,
  }),
  'internal/webstreams/readablestream': () => ({
    ReadableStream: host().ReadableStream,
    // Node's: the arrow `isBrandCheck` returns (no name).
    isReadableStream: anonymous((value: unknown) => branded(host().readableLocked, value)),
  }),
  'internal/webstreams/writablestream': () => ({
    WritableStream: host().WritableStream,
    isWritableStream: anonymous((value: unknown) => branded(host().writableLocked, value)),
  }),
} as unknown as Table;
/**
 * Of Node's `internalBinding('constants').zlib`, what the core reads: `ZLIB_FAILURES` (adapters.js:94),
 * `Z_NEED_DICT` and every negative code, Node's values and order. The whole table comes with zlib
 * (`../zlib.ts`): a core without it carries none (ADR-0616).
 */
const ZLIB_FAILURE_CODES = {
  __proto__: null,
  Z_NEED_DICT: 2,
  Z_ERRNO: -1,
  Z_STREAM_ERROR: -2,
  Z_DATA_ERROR: -3,
  Z_MEM_ERROR: -4,
  Z_BUF_ERROR: -5,
  Z_VERSION_ERROR: -6,
  Z_DEFAULT_COMPRESSION: -1,
  Z_MIN_LEVEL: -1,
  Z_DEFAULT_LEVEL: -1,
  BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_NIBBLE: -1,
  BROTLI_DECODER_ERROR_FORMAT_RESERVED: -2,
  BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_META_NIBBLE: -3,
  BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_ALPHABET: -4,
  BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_SAME: -5,
  BROTLI_DECODER_ERROR_FORMAT_CL_SPACE: -6,
  BROTLI_DECODER_ERROR_FORMAT_HUFFMAN_SPACE: -7,
  BROTLI_DECODER_ERROR_FORMAT_CONTEXT_MAP_REPEAT: -8,
  BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_1: -9,
  BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_2: -10,
  BROTLI_DECODER_ERROR_FORMAT_TRANSFORM: -11,
  BROTLI_DECODER_ERROR_FORMAT_DICTIONARY: -12,
  BROTLI_DECODER_ERROR_FORMAT_WINDOW_BITS: -13,
  BROTLI_DECODER_ERROR_FORMAT_PADDING_1: -14,
  BROTLI_DECODER_ERROR_FORMAT_PADDING_2: -15,
  BROTLI_DECODER_ERROR_FORMAT_DISTANCE: -16,
  BROTLI_DECODER_ERROR_DICTIONARY_NOT_SET: -19,
  BROTLI_DECODER_ERROR_INVALID_ARGUMENTS: -20,
  BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MODES: -21,
  BROTLI_DECODER_ERROR_ALLOC_TREE_GROUPS: -22,
  BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MAP: -25,
  BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_1: -26,
  BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_2: -27,
  BROTLI_DECODER_ERROR_ALLOC_BLOCK_TYPE_TREES: -30,
  BROTLI_DECODER_ERROR_UNREACHABLE: -31,
};
/** `internalBinding(id)` (the generator's `EXPECTED.internalBindings`). */
const INTERNAL = {
  __proto__: null,
  constants: () => ({ zlib: ZLIB_FAILURE_CODES }),
  // StreamBase handles: Node's field indices (src/stream_base.h), no native handle to wrap.
  stream_wrap: () => ({
    WriteWrap: gapClass('stream_wrap.WriteWrap'),
    ShutdownWrap: gapClass('stream_wrap.ShutdownWrap'),
    kReadBytesOrError: 0,
    kArrayBufferOffset: 1,
    kBytesWritten: 2,
    kLastWriteWasAsync: 3,
    streamBaseState: new P.Int32Array(4),
  }),
  // C++ IsNativeError/IsPromise: rifty's `util.types` (its declared brand approximation).
  types: () => ({ isNativeError: atCreation().isNativeError, isPromise: atCreation().isPromise }),
  uv: () => ({ UV_EOF: -4095, errname: gap('uv.errname'), getErrorMap: gap('uv.getErrorMap') }),
  // The engine is runtime-js's (ADR-0573): `../zlib.ts` binds it with Node's lib/zlib.js, never the core.
  zlib: /* @__PURE__ */ gap('zlib engine binding'),
} as unknown as Table;

/** The ids the tables bind (the test holds them to the generated `BINDINGS`/`INTERNAL_BINDINGS`). */
export const boundIds = (): { modules: string[]; internalBindings: string[] } => ({
  modules: P.ArrayPrototypeSort(P.ObjectKeys(MODULES)),
  internalBindings: P.ArrayPrototypeSort(P.ObjectKeys(INTERNAL)),
});

const cached = (table: Table, kind: string) => {
  const done: Record<string, unknown> = { __proto__: null } as unknown as Record<string, unknown>;
  return (id: string): unknown => {
    if (id in done) return done[id];
    const make = table[id];
    if (make === undefined) throw new P.Error(`node-streams: no ${kind} ${id}`);
    const value = make();
    // Standalone io may load the core before runtime-js registers these.
    // The registry owns their cache. Lazy adapters must see the live module.
    if (id !== 'buffer' && id !== 'async_hooks') done[id] = value;
    return value;
  };
};

/** What the core is created over, beside its process (`createNodeStreamCore`). */
export interface CoreBindings {
  readonly internalBinding: (id: string) => unknown;
  readonly bind: (id: string) => unknown;
}
let bindings: CoreBindings | undefined;
let captured: Readonly<Record<string, unknown>> | undefined;
/** The rifty members re-bound as Node internals, as they were at the first `coreBindings()`. */
const atCreation = (): Readonly<Record<string, unknown>> => captured as Readonly<Mod>;
/** The realm's bindings: host globals and rifty members captured at the first call that finds them all. */
export function coreBindings(): CoreBindings {
  if (bindings === undefined) {
    const hostGlobals = captureHost();
    captured = {
      inspect,
      format,
      debuglog,
      isNativeError,
      isPromise,
      FastBuffer: present(
        (Buffer as unknown as Record<symbol, unknown>)[P.SymbolSpecies],
        'buffer.Buffer[Symbol.species]',
      ),
    };
    hostAtCreation = hostGlobals;
    bindings = {
      internalBinding: cached(INTERNAL, 'internalBinding'),
      bind: cached(MODULES, 'binding'),
    };
  }
  return bindings;
}
