/**
 * Built-in registry — source of truth for `node:<name>` lookups.
 *
 * Lives in `@riftydev/io` (ADR-0035) so higher layers register their
 * Node-shape exports via a forward import, keeping the layer direction
 * top-down: `@riftydev/runtime-js` calls `loadBuiltin`, `@riftydev/net` calls
 * `registerBuiltin`, both depend on `@riftydev/io`.
 *
 * Process-wide singleton. Re-registering a name discards its cached namespace
 * so the next `loadBuiltin` invokes the new factory.
 */

import { NotImplementedError } from './errors.ts';
import type { HttpParserFile, HttpParserHost } from './http-parser-file.ts';
import { type Primordials, type SafeMapLike, primordials } from './primordials/node-primordials.ts';

export type BuiltinFactory<T = unknown> = () => T;

/** Builtins a realm carries or leaves out together. */
export interface BuiltinGroup {
  /** In `module.builtinModules` order. `undefined` keeps the place of a name another group has. */
  readonly builtins: Readonly<Record<string, BuiltinFactory | undefined>>;
  /** What the group hands to code that runs without it too. Once, after its builtins. */
  readonly install?: () => void;
  /** Stands for an uncomposed capability (`absentBuiltins`): never replaces a module a realm has. */
  readonly absent?: true;
  /** The no-COI capability it is the part or the absence of (ADR-0622); base: none. */
  readonly capability?: string;
}

// Its lookups run on the paths Node's generated `events` reaches (`events/bindings.ts`), after a
// guest may have replaced intrinsics: written against the shared primordials
// (`tools/checks/primordials-only.mjs`), read when called and the cache made on first use, so a
// bundle that only registers keeps no primordials (the SDK document and service-worker entries
// carry neither; every bundle that looks a builtin up already carries node:events).
const P = (): Primordials => primordials;
let cacheMap: SafeMapLike<string, Record<string, unknown>> | undefined;
const cache = (): SafeMapLike<string, Record<string, unknown>> => {
  cacheMap ??= new (P().SafeMap)<string, Record<string, unknown>>();
  return cacheMap;
};
/** Null prototype: `factories.toString` is no factory. */
const factories: Record<string, BuiltinFactory<unknown> | undefined> = {
  __proto__: null,
} as unknown as Record<string, BuiltinFactory<unknown> | undefined>;
const bareName = (specifier: string): string =>
  P().StringPrototypeStartsWith(specifier, 'node:')
    ? P().StringPrototypeSlice(specifier, 5)
    : specifier;
/**
 * A name with a `:` is an embedder's own module (`rifty:host`, ADR-0591), no Node builtin: no list
 * or `isBuiltin` names it, and a user's `node:` specifier does not reach it (`isNodeBuiltinSpecifier`).
 */
const ownModule = (name: string): boolean => P().StringPrototypeIncludes(name, ':');
/** Node 24.16.0's builtins that exist only as `node:<name>`: the bare name is a package's. */
const SCHEME_ONLY = {
  __proto__: null,
  sea: true,
  sqlite: true,
  test: true,
  'test/reporters': true,
} as unknown as Record<string, true>;
const isSchemeOnlyBuiltin = (name: string): boolean => name in SCHEME_ONLY;

/**
 * Plug a higher-layer package's Node-shape exports into the loader so user code
 * can `require('node:http')`. Keeping the registry here decouples
 * `@riftydev/runtime-js` from those layers (ADR-0035).
 *
 * Generic over the return type so registration sites keep the concrete module
 * shape and TS catches typos. Storage erases to `BuiltinFactory<unknown>`;
 * `loadBuiltin` returns `Record<string, unknown> | null`, so callers project
 * the namespace at the boundary.
 */
export function registerBuiltin<T>(specifier: string, factory: BuiltinFactory<T>): void {
  const name = bareName(specifier);
  factories[name] = factory as BuiltinFactory<unknown>;
  cache().delete(name);
}

/** The next `loadBuiltin` makes it anew: it held what one program did. */
export function forgetBuiltin(name: string): void {
  cache().delete(name);
}

let registeredGroups: SafeMapLike<BuiltinGroup, true> | undefined;

/** An entry's list: each group once per realm, in order; what replaced one of its names since stays. */
export function registerBuiltins(groups: readonly BuiltinGroup[]): void {
  registeredGroups ??= new (P().SafeMap)<BuiltinGroup, true>();
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i] as BuiltinGroup;
    if (registeredGroups.has(group)) continue;
    registeredGroups.set(group, true);
    const names = P().ObjectKeys(group.builtins);
    for (let j = 0; j < names.length; j++) {
      const name = names[j] as string;
      const factory = group.builtins[name];
      if (group.absent && factories[name] !== undefined) continue;
      if (factory !== undefined) registerBuiltin(name, factory);
      else if (!(name in factories)) factories[name] = undefined;
    }
    group.install?.();
  }
}

export function isBuiltinSpecifier(specifier: string): boolean {
  return !isSchemeOnlyBuiltin(specifier) && factories[bareName(specifier)] !== undefined;
}

export function loadBuiltin(specifier: string): Record<string, unknown> | null {
  const name = bareName(specifier);
  const cached = cache().get(name);
  if (cached) return cached;
  const factory = factories[name];
  if (!factory) return null;
  const ns = factory() as Record<string, unknown>;
  cache().set(name, ns);
  return ns;
}

/**
 * Fresh factory value, cache untouched (ADR-0458). For io's own reads of a
 * realm-bound entry: `process` follows the active bootstrap, so a cached read
 * inside a same-realm child would pin that child's process realm-wide.
 */
export function readBuiltinUncached(specifier: string): Record<string, unknown> | null {
  const factory = factories[bareName(specifier)];
  return factory ? (factory() as Record<string, unknown>) : null;
}

export function listBuiltins(): string[] {
  const names: string[] = [];
  const keys = P().ObjectKeys(factories);
  for (let i = 0; i < keys.length; i++) {
    const name = keys[i] as string;
    if (factories[name] === undefined || ownModule(name)) continue;
    P().ArrayPrototypePush(names, isSchemeOnlyBuiltin(name) ? `node:${name}` : name);
  }
  return names;
}

/** A Node builtin's specifier (`fs`, `node:fs`): registered, not an embedder's own module. */
export function isNodeBuiltinSpecifier(specifier: string): boolean {
  const name = bareName(specifier);
  return !ownModule(name) && !isSchemeOnlyBuiltin(specifier) && factories[name] !== undefined;
}

/** Loader-local HTTP clients. Host binding only, outside the guest specifier table. */
type HttpBuiltinFactory = (
  readEnv: () => Record<string, string | undefined>,
) => (id: string, source: Record<string, unknown>) => Record<string, unknown>;

/** STARTTLS and its like, between two programs of the project. */
export const NO_OWN_TLS =
  "the browser gives a program no TLS over its own connection; connect without it (nodemailer: `ignoreTLS: true`, smtp-server: `disabledCommands: ['STARTTLS']`)";

/** `tls.connect` to a host outside, by the page's fetch; `undefined`: to a program of the project. */
export let connectHttpTls: ((...args: unknown[]) => object | undefined) | undefined;
/** Throws what Node's `tls.createSecureContext` does of its options. */
export let checkSecureContext = (_options: Record<string, unknown>): void => {
  throw new NotImplementedError('tls.createSecureContext');
};
export function registerHttpTls(
  connect: NonNullable<typeof connectHttpTls>,
  check: typeof checkSecureContext,
): void {
  connectHttpTls = connect;
  checkSecureContext = check;
}

/** `node:tls`'s defaults as it made them: a program can put its own in their place. */
export const tlsDefaults: { ciphers?: string; checkServerIdentity?: unknown } = {};

/** Node's names of the open sockets and servers of `node:net` that hold the event loop. */
export let netHandles: () => string[] = () => [];
export function registerNetHandles(list: typeof netHandles): void {
  netHandles = list;
}

export let createHttpBuiltins: HttpBuiltinFactory | undefined;
export function registerHttpBuiltinFactory(factory: HttpBuiltinFactory): void {
  createHttpBuiltins = factory;
}

/** `net.BlockList` and `net.SocketAddress`, the check of an option that takes a list, a client's WebSocket upgrade. */
export interface NetAddresses {
  readonly BlockList: object;
  readonly SocketAddress: object;
  checkBlockList(value: unknown): void;
  /** `net`'s own `client-upgrade-file.ts`, over its bindings. */
  clientUpgrades(bindings: object): object;
}
/** Getters whose first read loads a file: `import` of the builtin leaves them unread, their value never changes. */
export const fileGetters = new (primordials.SafeWeakSet as unknown as WeakSetConstructor)<object>();
/** Set by runtime-js, which reads their file (ADR-0640); `net` asks at their first use. */
export let netAddresses: (() => NetAddresses) | undefined;
export function registerNetAddresses(read: NonNullable<typeof netAddresses>): void {
  netAddresses = read;
}

/**
 * Base's `FileHandle.readLines` takes readline's internal `Interface` from here: the readline group
 * registers it, its absence a refusal naming the capability (ADR-0621).
 */
export let readLinesInterface: (() => new (options: object) => object) | undefined;
export function registerReadLines(get: NonNullable<typeof readLinesInterface>): void {
  readLinesInterface = get;
}

/** Node's HTTP parser, read at its first call (`http-parser-file.ts`): base registers it, `node:http` asks. */
export let loadHttpParser: ((host: HttpParserHost) => HttpParserFile) | undefined;
export function registerHttpParser(load: NonNullable<typeof loadHttpParser>): void {
  loadHttpParser = load;
}

/** A realm's web streams: Node's (ADR-0613) or their absence's stand-ins (ADR-0621). */
export interface WebStreamsPart {
  /** Onto the realm's globals, once, before Node's fetch (runtime-js `installFetchGlobals`). */
  readonly install: () => void;
  /** The stand-ins: no Node web stream can be made in this realm. */
  readonly absent?: true;
}
/** The 'web-streams' group registers Node's; its absence (`webStreamsAbsent`) its stand-ins. */
export let webStreams: WebStreamsPart | undefined;
export function registerWebStreams(part: WebStreamsPart): void {
  webStreams = part;
}

// Observe only a synchronous call to the built-in resolver for this name.
let resolvingHost: string | undefined;
export function noteDnsLookup(host: string): void {
  if (resolvingHost === host) resolvingHost = undefined;
}
export function delegatesDns(host: string, run: () => void): boolean {
  const outer = resolvingHost;
  resolvingHost = host;
  try {
    run();
    return resolvingHost === undefined;
  } finally {
    resolvingHost = outer;
  }
}
