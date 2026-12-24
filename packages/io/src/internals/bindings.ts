/**
 * The realm's one copy of Node v24.16.0's `internal/{assert,errors,validators}` (`generated/`,
 * `tools/publishing/generate-node-internals.mjs`, ADR-0580 conveyor), and what it reads outside
 * itself: no `process`. Every generated set of the runtime (events, streams, webstreams, perf, readline)
 * binds these ids to {@link nodeInternals}, so an error class is one class whoever throws it; a set that
 * carries its own copy does not generate (`tools/publishing/node-internals.mjs`). `internal/util` is
 * each set's own (ADR-0661 §3).
 *
 * - `primordials`: this io copy's one object, Node's own `per_context/primordials.js`.
 * - `internal/util/inspect`: rifty's `inspect`/`format`, captured by {@link bindNodeInternalsUtil}
 *   before guest code; a guest's later `util.inspect = …` reaches no message (Node's internal inspect
 *   is not the public slot). `inspect(value, { depth: -1 })` (the MaxListeners warning's emitter,
 *   `ERR_INVALID_ARG_TYPE`'s object without a constructor name) is {@link emitterName}, not rifty's
 *   public inspect. Unbound (a host-side realm), a message names the value by its constructor.
 */
import { Buffer } from '../buffer.ts';
import { loadBuiltin } from '../builtin-registry.ts';
import { NotImplementedError, kIsNodeError } from '../errors.ts';
import { type Primordials, primordials } from '../primordials/node-primordials.ts';
import { isAsyncFunction, isRegExp } from '../util/util-types.ts';
import createNodeErrors from './generated/node-errors.js';

export type Fn = (...args: unknown[]) => unknown;
export type Mod = Record<string, unknown>;

/**
 * The shared primordials, read when called, not at module top: a bundle that never creates the set
 * keeps none (trap io-treeshake-side-effect). Everything below reads intrinsics only through it
 * (`tools/checks/primordials-only.mjs`), but `captureHost`.
 */
export const P = (): Primordials => primordials;
export const ReflectApply = (
  fn: (...a: never[]) => unknown,
  self: unknown,
  args: ArrayLike<unknown>,
): unknown => P().ReflectApply(fn, self, args);
export const fail = (message: string): never => {
  throw new (P().Error)(message);
};

/** Host values outside the primordials, captured when a set is created (io load: before guest code). */
export interface Host {
  readonly queueMicrotask: (callback: () => void) => void;
  readonly console: Console;
  readonly warn: Console['warn'];
  readonly EventTarget: { prototype: object } | undefined;
}
export const captureHost = (): Host => ({
  queueMicrotask: globalThis.queueMicrotask,
  console: globalThis.console,
  warn: globalThis.console.warn,
  EventTarget: (globalThis as { EventTarget?: { prototype: object } }).EventTarget,
});

interface UtilFns {
  readonly inspect: Fn;
  readonly format: Fn;
}
let util: UtilFns | undefined;
/** rifty's `util.inspect`/`format` as Node's internal ones, captured now; called before guest code. */
export function bindNodeInternalsUtil(u: {
  readonly inspect: unknown;
  readonly format: unknown;
}): void {
  util = { inspect: u.inspect as Fn, format: u.format as Fn };
}
/** io's own, for a realm runtime-js never binds (`streams/node/bindings.ts`, which carries them). */
export function bindDefaultInternalsUtil(u: { inspect: unknown; format: unknown }): void {
  if (util === undefined) bindNodeInternalsUtil(u);
}
/** A host-side realm's stand-in (no guest runs there): `[Ctor]` as Node's `depth: -1` names an object. */
export const hostSideUtil: UtilFns = {
  inspect: (value) => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function'))
      return P().String(value);
    const name = (value as { constructor?: { name?: unknown } }).constructor?.name;
    return `[${typeof name === 'string' && name !== '' ? name : 'Object'}]`;
  },
  format: (...args) => {
    let out = '';
    for (let i = 0; i < args.length; i++) out += (i > 0 ? ' ' : '') + P().String(args[i]);
    return out;
  },
};
/**
 * Node's `isInstanceof` over `value`'s collected chain: a `Symbol.hasInstance` of the guest is called
 * (read live, as Node), the default one compares prototypes; no throw.
 */
function isInstance(chain: readonly object[], ctor: { prototype: unknown }): boolean {
  try {
    const key = P().SymbolHasInstance;
    const has = P().ReflectGet(ctor, key);
    if (has !== undefined && has !== null && has !== P().ReflectGet(P().FunctionPrototype, key))
      return P().Boolean(ReflectApply(has as Fn, ctor, [chain[0]]));
    const { prototype } = ctor;
    for (let i = 1; i < chain.length; i++) if (chain[i] === prototype) return true;
  } catch {
    // Node's: not an instance.
  }
  return false;
}
/** A longer chain is not walked: a Proxy's `getPrototypeOf` can return itself, or never end. */
const MAX_CHAIN = 1000;
/**
 * `[Name]` of an object by Node's `getConstructorName` rule (v24.16.0 `internal/util/inspect`) without
 * its `wellKnownPrototypes` shortcut: the first own data `constructor` up the chain that is a named
 * function `value` is an instance of. So a guest that altered a built-in prototype's `constructor` or
 * `Symbol.hasInstance` sees another name and one call of its `hasInstance` (declared, ADR-0580, with
 * Node's type-specific prints). Reads no keys. A trap (or a `name` getter) that throws reaches no
 * caller, a chain past {@link MAX_CHAIN} is not followed: `[Object]`.
 */
export function emitterName(value: object): string {
  const chain: object[] = [];
  try {
    for (let o: object | null = value; o !== null; o = P().ObjectGetPrototypeOf(o)) {
      if (chain.length === MAX_CHAIN) return '[Object]';
      P().ArrayPrototypePush(chain, o);
    }
    for (let i = 0; i < chain.length; i++) {
      const own = P().ObjectGetOwnPropertyDescriptor(chain[i] as object, 'constructor');
      const ctor: unknown = own?.value;
      if (typeof ctor === 'function' && ctor.name !== '' && isInstance(chain, ctor))
        return `[${P().String(ctor.name)}]`;
    }
  } catch {
    return '[Object]';
  }
  return chain.length === 1 ? '[Object: null prototype]' : '[Object <Complex prototype>]';
}
/** `internal/util/inspect`'s `inspect`/`format`: rifty's, but `depth: -1` ({@link emitterName}). */
export const utilBinding: UtilFns = {
  inspect: (...args) => {
    const value = args[0];
    if (
      (args[1] as { depth?: unknown } | undefined)?.depth === -1 &&
      (typeof value === 'function' || (typeof value === 'object' && value !== null))
    )
      return emitterName(value);
    return ReflectApply((util ?? hostSideUtil).inspect, undefined, args);
  },
  format: (...args) => ReflectApply((util ?? hostSideUtil).format, undefined, args),
};

type Kind = 'captured' | 'registry' | 'rifty';
/** A binding and where it comes from. */
export interface Entry {
  /**
   * - `captured`: a host value captured when the set is created (io load, before guest code);
   * - `registry`: rifty's module through io's builtin registry, read when first required (as Node's
   *   lazy `require`);
   * - `rifty`: hand-written.
   */
  readonly kind: Kind;
  readonly make: (host: Host) => unknown;
}
/** `require(id)` of an id outside the set (the generator's `BINDINGS`). */
export const INTERNALS_TABLE: Readonly<Record<string, Entry>> = {
  __proto__: null,
  buffer: { kind: 'registry', make: () => loadBuiltin('buffer') ?? { Buffer } },
  'internal/util/inspect': { kind: 'rifty', make: () => utilBinding },
  'internal/util/types': {
    kind: 'rifty',
    make: () => ({ isArrayBufferView: P().ArrayBufferIsView, isAsyncFunction, isRegExp }),
  },
  // rifty never builds a startup snapshot; Node's reads its flag buffer (`0`, not `false`).
  'internal/v8/startup_snapshot': {
    kind: 'captured',
    make: () => ({ namespace: { isBuildingSnapshot: () => 0 } }),
  },
  // ADR-0581 §3: the realm's one `kIsNodeError`, for `internal/errors` (its prelude).
  'rifty/io-errors': { kind: 'captured', make: () => ({ kIsNodeError }) },
  // `getSystemErrorName`, of a system error.
  util: { kind: 'registry', make: () => loadBuiltin('util') ?? gap('util') },
} as unknown as Readonly<Record<string, Entry>>;
const gap = (feature: string): never => {
  throw new NotImplementedError(feature);
};
const uv = { errname: () => gap('uv.errname'), getErrorMap: () => gap('uv.getErrorMap') };
/** `require` over `table`, `overrides` replacing its entries. */
export function binder(
  label: string,
  table: Readonly<Record<string, Entry>>,
  host: Host,
  overrides?: Readonly<Record<string, Entry['make']>>,
): (id: string) => unknown {
  // `table` has a null prototype: a read finds only its own entries.
  return (id) => (overrides?.[id] ?? (table[id] ?? fail(`${label}: no binding ${id}`)).make)(host);
}

export type InternalsId = 'internal/assert' | 'internal/errors' | 'internal/validators';
/** Which of a set's bound ids {@link nodeInternals} answers. */
export const isInternalsId = (id: string): id is InternalsId =>
  id === 'internal/errors' || id === 'internal/validators' || id === 'internal/assert';

type Load = (id: string) => unknown;
/** What the set reads outside itself, `modules` replacing entries of {@link INTERNALS_TABLE}. */
export const internalsBindings = (
  modules?: Readonly<Record<string, Entry['make']>>,
): { readonly bind: Load; readonly internalBinding: Load } => ({
  bind: binder('node-internals', INTERNALS_TABLE, captureHost(), modules),
  internalBinding: (id) => (id === 'uv' ? uv : fail(`node-internals: no internalBinding ${id}`)),
});
/** A fresh copy (`modules`: the mutation runner's). */
export function createNodeInternals(modules?: Readonly<Record<string, Entry['make']>>): Load {
  const { bind, internalBinding } = internalsBindings(modules);
  return createNodeErrors(primordials, internalBinding, bind, {});
}

let realm: Load | undefined;
/** A module of this io copy's one set (created on first read: io load). */
export function nodeInternals(id: InternalsId): Mod {
  realm ??= createNodeInternals();
  return realm(id) as Mod;
}
