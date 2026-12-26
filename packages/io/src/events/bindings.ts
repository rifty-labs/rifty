/**
 * Bindings of Node v24.16.0's generated `events` (`generated/node-events.js`, ADR-0580): what its
 * modules read outside the generated set. An id outside {@link BINDING_TABLE} throws by name.
 *
 * - `primordials`: this io copy's one object, Node's own `per_context/primordials.js`
 *   (`../primordials/node-primordials.ts`), passed as is.
 * - `internal/{assert,errors,validators}`: the realm's one copy, with `util`'s `inspect`/`format` and
 *   the table's three kinds (`../internals/bindings.ts`).
 * - `process`: the registered rifty process at call time (ADR-0458), each member read and called per
 *   call on that process. A realm where runtime-js never registered one runs no guest code (host-side
 *   emitters only): there a warning goes to the host console in Node's text and `nextTick` to the host
 *   microtask queue.
 * - `async_context_frame` (V8's continuation-preserved embedder data): the realm's frame cell
 *   (`../util/async-context.ts`), so `AsyncLocalStorage` and `AsyncResource` are Node's own over it.
 * - `internal/event_target`: Node's own where the realm's `EventTarget` is Node's (the isolate,
 *   {@link bindNodeEventTarget}); elsewhere the host's: `isEventTarget` its brand (prototype
 *   ancestry of the captured `EventTarget.prototype`; Node reads `constructor[kIsEventTarget]`),
 *   `kEvents` a symbol a host target lacks (`getEventListeners`/`listenerCount` of one then throw
 *   where Node reads its list), `kResistStopPropagation` the host's symbol once
 *   {@link bindHostEventTargetResistSymbol} binds it (otherwise a fresh ignored symbol).
 */
import { readBuiltinUncached } from '../builtin-registry.ts';
import { NotImplementedError } from '../errors.ts';
import {
  type Entry,
  type Fn,
  type Host,
  type InternalsId,
  type Mod,
  P,
  ReflectApply,
  binder,
  captureHost,
  fail,
  isInternalsId,
  nodeInternals,
  utilBinding,
} from '../internals/bindings.ts';
import { type SafeFinalizationRegistryLike, primordials } from '../primordials/node-primordials.ts';
import {
  type DomainHook,
  type DomainRuns,
  asyncContext,
  enterFrame,
} from '../util/async-context.ts';
import createNodeEvents from './generated/node-events.js';

/** The `process` members called. */
export const PROCESS_METHODS = ['nextTick', 'emitWarning'] as const;
type ProcessMethod = (typeof PROCESS_METHODS)[number];

/** With no process (a host-side realm, no guest): Node's effect on the host. */
const FALLBACK: Readonly<Record<ProcessMethod, (host: Host, args: unknown[]) => unknown>> = {
  nextTick: (host, args) =>
    ReflectApply(host.queueMicrotask, undefined, [
      () => ReflectApply(args[0] as Fn, undefined, P().ArrayPrototypeSlice(args, 1)),
    ]),
  emitWarning: (host, args) => {
    const w = args[0] as { name?: unknown; message?: unknown } | string;
    return ReflectApply(host.warn, host.console, [
      typeof w === 'string'
        ? `${P().String(args[1])}: ${w}`
        : `${P().String(w.name)}: ${P().String(w.message)}`,
    ]);
  },
};

/** The registered process at call time (ADR-0458: the registry factory, uncached); `null` in a host-side realm. */
export const activeProcess = (): Mod | null => readBuiltinUncached('process');

/** `process` as the set reads it: each member of the active one at call time, called on it. */
function processBinding(
  host: Host,
): Readonly<Record<ProcessMethod, Fn>> & { readonly noDeprecation: unknown } {
  // Node's `deprecate` calls the method bare; its own reads no `this`, an embedder's may.
  const forward =
    (method: ProcessMethod): Fn =>
    (...args) => {
      const p = activeProcess();
      return p === null ? FALLBACK[method](host, args) : ReflectApply(p[method] as Fn, p, args);
    };
  return {
    nextTick: forward('nextTick'),
    emitWarning: forward('emitWarning'),
    get noDeprecation() {
      return activeProcess()?.noDeprecation;
    },
  };
}

interface NodeEventTarget {
  readonly isEventTarget: (value: unknown) => boolean;
  readonly kEvents: symbol;
  readonly kResistStopPropagation: symbol;
}
let eventTarget: NodeEventTarget | undefined;
let eventTargetRead = false;
let hostResistSymbol: symbol | undefined;
/**
 * Node's `internal/event_target` where the realm's `EventTarget` is Node's (the isolate guest,
 * ADR-0579), before guest code. After the first read Node's events caches its members: a late bind
 * would leave them stale, so it throws.
 */
export function bindNodeEventTarget(module: NodeEventTarget): void {
  if (eventTargetRead) fail('node-events: internal/event_target bound after its first read');
  eventTarget = module;
}
/**
 * Binds only `kResistStopPropagation` over the host `EventTarget` (native Node or Cs),
 * keeping the host `isEventTarget` brand and unbound `kEvents`. Throws if read already.
 */
export function bindHostEventTargetResistSymbol(symbol: symbol): void {
  if (eventTargetRead) fail('node-events: internal/event_target bound after its first read');
  if (eventTarget !== undefined) fail('node-events: internal/event_target already bound');
  hostResistSymbol = symbol;
}
/** A host `EventTarget`: its brand; optional resist symbol; no Node `kEvents`. */
const hostEventTarget = (host: Host): NodeEventTarget => ({
  isEventTarget: (value) =>
    host.EventTarget !== undefined &&
    P().ObjectPrototypeIsPrototypeOf(host.EventTarget.prototype, value),
  kEvents: P().Symbol('kEvents'),
  kResistStopPropagation: hostResistSymbol ?? P().Symbol('kResistStopPropagation'),
});

/**
 * What `AsyncResource` reads of Node's `internal/async_hooks`: the one hook there can be is
 * `node:domain`'s (no `createHook`, backlog runtime-js/async-hooks-silent-stubs). Its ids print as 0;
 * `asyncId()`/`triggerAsyncId()` throw by name (`util/async-resource.ts`).
 */
const asyncHooksBinding = (): Mod => {
  const hooked = (): boolean => asyncContext.domains !== undefined;
  /** Asked for only where `hooked()`. */
  const hook = (): DomainHook => (asyncContext.domains as DomainRuns).hook;
  let ids = 0;
  let collected: SafeFinalizationRegistryLike<number> | undefined;
  return {
    symbols: {
      async_id_symbol: P().Symbol('async_id_symbol'),
      trigger_async_id_symbol: P().Symbol('trigger_async_id_symbol'),
    },
    newAsyncId: (): number => (hooked() ? ++ids : 0),
    getDefaultTriggerAsyncId: (): number => 0,
    emitInit: (id: number, type: string, trigger: number, resource: object): void =>
      hook().init(id, type, trigger, resource),
    emitBefore: (id: number): void => asyncContext.domains?.hook.before(id),
    emitAfter: (id: number): void => hook().after(id),
    emitDestroy: (id: number): void => asyncContext.domains?.hook.destroy(id),
    registerDestroyHook(resource: object, id: number): void {
      collected ??= new (P().SafeFinalizationRegistry)(hook().destroy);
      collected.register(resource, id);
    },
    hasAsyncIdStack: hooked,
    initHooksExist: hooked,
    destroyHooksExist: hooked,
  };
};

/** `require(id)` of an id outside the generated set (the generator's `BINDINGS`) that is no {@link nodeInternals} module. */
export const BINDING_TABLE: Readonly<Record<string, Entry>> = {
  __proto__: null,
  'internal/async_hooks': { kind: 'rifty', make: () => asyncHooksBinding() },
  'internal/event_target': {
    kind: 'rifty',
    make: (host: Host) => {
      eventTargetRead = true;
      eventTarget ??= hostEventTarget(host);
      return eventTarget;
    },
  },
  'internal/process/task_queues': {
    kind: 'captured',
    make: (host: Host) => ({ queueMicrotask: host.queueMicrotask }),
  },
  'internal/options': {
    kind: 'rifty',
    make: () => ({
      getOptionValue: (name: string) =>
        name === '--async-context-frame' ? true : fail(`node-events: no option ${name}`),
    }),
  },
  // Read by `deprecate` for `useEmitSync` callers only: rifty runs none.
  'internal/process/warning': {
    kind: 'rifty',
    make: () => ({
      emitWarningSync: () => {
        throw new NotImplementedError('process.emitWarningSync');
      },
    }),
  },
  util: { kind: 'rifty', make: () => utilBinding },
} as unknown as Readonly<Record<string, Entry>>;

/** The ids the table binds (held to the generated `BINDINGS` by the bindings test). */
export const boundIds = (): string[] => P().ArrayPrototypeSort(P().ObjectKeys(BINDING_TABLE));

/** V8's continuation-preserved embedder data: the realm's frame cell. */
const contextFrameBinding = {
  getContinuationPreservedEmbedderData: (): object | null => asyncContext.c,
  setContinuationPreservedEmbedderData: (frame: object | null | undefined): void => {
    enterFrame(frame ?? null);
  },
};
function internalBinding(id: string): unknown {
  return id === 'async_context_frame'
    ? contextFrameBinding
    : fail(`node-events: no internalBinding ${id}`);
}

/** What a set was created with (the bindings test holds `primordials` to io's one). */
export interface SetInputs {
  readonly primordials: Readonly<Mod>;
  readonly host: Host;
  readonly process: object;
}
/**
 * A fresh generated set over the bindings, `overrides` replacing table entries or `process` (the
 * mutation runner's mutants; the copy's one set is {@link nodeEventsSet}'s).
 */
export function createNodeEventsSet(
  overrides: {
    readonly modules?: Readonly<Record<string, Entry['make']>>;
    readonly process?: (host: Host) => object;
    readonly internals?: (id: InternalsId) => unknown;
  } = {},
): { readonly load: ReturnType<typeof createNodeEvents>; readonly inputs: SetInputs } {
  const host = captureHost();
  const internals = overrides.internals ?? nodeInternals;
  const own = binder('node-events', BINDING_TABLE, host, overrides.modules);
  const bind = (id: string): unknown => (isInternalsId(id) ? internals(id) : own(id));
  const inputs: SetInputs = {
    primordials,
    host,
    process: overrides.process?.(host) ?? processBinding(host),
  };
  return {
    load: createNodeEvents(inputs.primordials, internalBinding, bind, inputs.process),
    inputs,
  };
}

let realm: ReturnType<typeof createNodeEventsSet> | undefined;
let shapeMode: symbol | undefined;
/** This io copy's one generated set (created on first read: io load). */
export function nodeEventsSet(): ReturnType<typeof createNodeEventsSet> {
  if (realm === undefined) {
    realm = createNodeEventsSet();
    shapeMode = realm.load.moduleOf('events').internals?.kShapeMode as symbol | undefined;
  }
  return realm;
}
/**
 * Node's module-local `kShapeMode` of the set, by identity (the generator's `events` epilogue);
 * `undefined` while no set exists — then no emitter of Node's does either. Reading it keeps no set
 * in a bundle (`retireEventEmitterListeners` is in the SDK document entry).
 */
export const nodeShapeMode = (): symbol | undefined => shapeMode;

/**
 * A module of this copy's set another Node-source set shares by identity: `kFirstEventParam` is a
 * module-local `Symbol` that `events.on` checks; `addAbortListener` is events' own. Or one that is
 * `node:async_hooks`' (`util/async-resource.ts`).
 */
export function nodeEventsShared(
  id:
    | 'async_hooks'
    | 'internal/async_context_frame'
    | 'internal/async_local_storage/async_context_frame'
    | 'internal/errors'
    | 'internal/events/abort_listener'
    | 'internal/events/symbols',
): Readonly<Mod> {
  return nodeEventsSet().load(id) as Readonly<Mod>;
}
