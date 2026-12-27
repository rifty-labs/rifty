import type { SameRealmCallbacks } from '../builtins/process-bootstrap-identity.ts';
import { runtimeProxy } from './proxy-identity.ts';
/**
 * ADR-0447: Node's manual `MessagePort` reference API (`ref`/`unref`/`hasRef`)
 * in Node child realms, and the same hold by a `'message'` listener. A referenced
 * port holds one ADR-0152 keepalive ref until it is unref'd or closes, the other
 * end of its pair after its `'close'` event. Pairs are recorded by the
 * guest-visible `MessageChannel` Proxy. Chromium has no close/detach signal, so a
 * release beyond a transfer is unobservable: moving a referenced pair, or
 * referencing a port of a split pair, is a named throw, never a hang; there a
 * listener holds nothing.
 */

import { NotImplementedError, browserGlobals, realmRecord } from '@riftydev/io';
import { asyncContext } from '@riftydev/io/internal';
import { captureClosings } from '../builtins/timers.ts';
import { ref as keepaliveRef, unref as keepaliveUnref } from './event-loop-keepalive.ts';
import { type MessagePortSync, type PairEnd, installMessagePortSync } from './message-port-sync.ts';
import { markUncountedSource } from './pending-imports.ts';

interface PortRecord {
  readonly owner: SameRealmCallbacks | undefined;
  /** The async context it was made in: Node's for its events. */
  readonly frame: typeof asyncContext.c;
  referenced: boolean;
  /** Only by its `'message'` listener: let go, unlike `ref()`'s, when the pair is split. */
  heard: boolean;
  /** Either end was closed. */
  closed: boolean;
  /** This end closed, its `'close'` event included: it holds nothing any more. */
  over: boolean;
  /** This end was transferred away; its copy lives elsewhere. */
  moved: boolean;
  /** Its transfer runs (a getter of the value may ask for the other end's); how, if it leaves. */
  leaving: Leaving | 'moved' | null;
  /** The other end went into a Worker by its constructor: this one stays (ADR-0653 §7). */
  stays: boolean;
  /** What it posted here: its peer's messages did not all come from where it moved. */
  posted: number;
  readonly port: MessagePort;
  peer: PortRecord;
}

/** The other end of a pair made here, which stays here. */
export interface KeptPeer {
  readonly port: MessagePort;
  /** All it hears will come from the thread the moved end goes to. */
  readonly fresh: boolean;
}

interface MessagePortRefState {
  readonly channel: typeof MessageChannel;
  readonly clone: Record<Leaving, NativeMethod>;
  readonly owner: (port: object) => SameRealmCallbacks | undefined;
  /** A port closed by its own `close()`, or a recorded port moved away. */
  readonly detached: (port: object) => boolean;
  readonly peer: (port: object) => KeptPeer | undefined;
  readonly sync: MessagePortSync;
  /** `captureHeldPorts`. */
  readonly capture: () => () => void;
}

/** How a listed port leaves this realm: in a message, or with `new Worker`. */
export type Leaving = 'posted' | 'constructed';
type NativeMethod = (this: unknown, ...args: unknown[]) => unknown;
export type Forward = (list: readonly unknown[]) => unknown;

const STATE = Symbol.for('rifty.runtime-js.message-port-ref.v1');
// Primordials captured at load: the wrappers run after guest code may have patched
// `Reflect`, `Object`, `Array.prototype` or the array iterator; guest-observable
// reads are only the ones the native WebIDL conversion would make, once.
const apply = Reflect.apply;
const objectCreate = Object.create;
const defineProperty = Object.defineProperty;
const SymbolIterator: typeof Symbol.iterator = Symbol.iterator;
const NativeArrayBuffer = ArrayBuffer;

/** `list[index] = value` without consulting `Array.prototype` setters. */
export function setOwn(list: unknown[], index: number, value: unknown): void {
  defineProperty(list, index, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
}

/** Copy of `args` into a fresh array literal: no `slice`, no species, no iterator. */
export function copyList(args: readonly unknown[]): unknown[] {
  const copy: unknown[] = [];
  for (let i = 0; i < args.length; i++) setOwn(copy, i, args[i]);
  return copy;
}

/**
 * A null-prototype iterable over `list` for the native sequence conversion: the
 * native call iterates it with these methods, never with the realm's (guest-
 * patchable) `Array.prototype[@@iterator]` / `%ArrayIteratorPrototype%.next`.
 */
function sequenceOf(list: readonly unknown[]): object {
  let index = 0;
  const next = (): IteratorResult<unknown> =>
    index < list.length
      ? ({ __proto__: null, value: list[index++], done: false } as IteratorResult<unknown>)
      : ({ __proto__: null, value: undefined, done: true } as IteratorResult<unknown>);
  const iterator = { __proto__: null, next };
  return { __proto__: null, [SymbolIterator]: () => iterator };
}
const TRANSFERRED_HINT =
  'rifty cannot observe the release of a MessagePort whose pair was split by a transfer (ADR-0447)';

function isObject(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function nativeGetter(target: object, key: PropertyKey): NativeMethod {
  const get = Object.getOwnPropertyDescriptor(target, key)?.get;
  if (get === undefined) throw new Error(`message-port-ref: no native ${String(key)} getter`);
  return get as NativeMethod;
}

export function ownerOf(object: object, key: PropertyKey): object | null {
  for (let owner: object | null = object; owner !== null; owner = Object.getPrototypeOf(owner)) {
    if (Object.prototype.hasOwnProperty.call(owner, key)) return owner;
  }
  return null;
}

/**
 * Replace a method in place, keeping its descriptor attributes, `name` and
 * `length`. The wrapper is a method (no `prototype`, not constructible).
 */
export function wrapMethod(
  owner: object,
  key: string,
  wrap: (native: NativeMethod, receiver: unknown, args: unknown[]) => unknown,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  const native = descriptor?.value as NativeMethod | undefined;
  if (typeof native !== 'function') return;
  const wrapper = {
    [key](this: unknown, ...args: unknown[]): unknown {
      return wrap(native, this, args);
    },
  }[key] as NativeMethod;
  Object.defineProperty(wrapper, 'length', { value: native.length });
  Object.defineProperty(owner, key, { ...descriptor, value: wrapper });
}

/**
 * WebIDL sequence conversion, read once: stops at the first non-object, where the
 * native conversion throws its own TypeError when handed the list.
 */
function readSequence(iterable: object, method: NativeMethod): unknown[] {
  const iterator = apply(method, iterable, []);
  if (!isObject(iterator))
    throw new TypeError('Result of the Symbol.iterator method is not an object');
  const next = (iterator as { next?: unknown }).next as NativeMethod;
  const list: unknown[] = [];
  for (;;) {
    const step = apply(next, iterator, []);
    if (!isObject(step)) throw new TypeError(`Iterator result ${String(step)} is not an object`);
    if ((step as IteratorResult<unknown>).done) return list;
    const value = (step as IteratorResult<unknown>).value;
    setOwn(list, list.length, value);
    if (!isObject(value)) return list;
  }
}

/**
 * Read a transfer argument exactly once and build the argument the native call
 * gets instead. `null` = nothing to read (native handles `undefined`/`null`/
 * primitives itself). Non-iterable shapes are forwarded so native throws its own
 * TypeError. Options keep the caller's object as prototype, so any other member
 * the native reads (`includeUserActivation`) is read from it, once. A read list
 * is forwarded as a primordial-only iterable (`sequenceOf`).
 */
export function readTransfer(
  argument: unknown,
  sequenceOverload: boolean,
): { readonly list: readonly unknown[]; readonly forward: Forward } | null {
  if (!isObject(argument)) return null;
  if (sequenceOverload) {
    const method = (argument as { [Symbol.iterator]?: unknown })[SymbolIterator];
    if (method !== undefined && method !== null) {
      if (typeof method !== 'function') {
        return { list: [], forward: () => ({ __proto__: null, [SymbolIterator]: method }) };
      }
      return { list: readSequence(argument, method as NativeMethod), forward: sequenceOf };
    }
  }
  const options = (transfer: unknown): object =>
    objectCreate(argument, {
      __proto__: null,
      [SymbolIterator]: { __proto__: null, value: undefined },
      transfer: { __proto__: null, value: transfer },
    } as unknown as PropertyDescriptorMap);
  const transfer = (argument as { transfer?: unknown }).transfer;
  if (!isObject(transfer)) return { list: [], forward: () => options(transfer) };
  const method = (transfer as { [Symbol.iterator]?: unknown })[SymbolIterator];
  if (typeof method !== 'function') {
    return { list: [], forward: () => options({ __proto__: null, [SymbolIterator]: method }) };
  }
  return {
    list: readSequence(transfer, method as NativeMethod),
    forward: (list) => options(sequenceOf(list)),
  };
}

/** `require('node:worker_threads').MessageChannel`: the recorded constructor once installed. */
export function nodeMessageChannel(): typeof MessageChannel | undefined {
  const state = (realmRecord as { [STATE]?: MessagePortRefState })[STATE];
  return state?.channel ?? globalThis.MessageChannel;
}

const nativeStructuredClone = globalThis.structuredClone;

/** The clone of what leaves this realm next; the listed ports leave now, by the rules of `how`. */
export function cloneLeaving(value: unknown, transfer: readonly unknown[], how: Leaving): unknown {
  const state = (realmRecord as { [STATE]?: MessagePortRefState })[STATE];
  const options = { transfer: copyList(transfer) as Transferable[] };
  return state === undefined
    ? nativeStructuredClone(value, options)
    : apply(state.clone[how], undefined, [value, options]);
}

/** Delivery runs after the creating child's synchronous process scope. */
export function messagePortOwner(port: object) {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.owner(port);
}

export function keptPeer(port: object): KeptPeer | undefined {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.peer(port);
}

/** The realm's synchronous reads (`message-port-sync.ts`); absent on a host with Node's own ports. */
export function messagePortSync(): MessagePortSync | undefined {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.sync;
}

/** Node's "already detached" port: its own `close()` ran, or (recorded ports) an earlier transfer moved it. */
export function isDetachedMessagePort(port: object): boolean {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.detached(port) === true;
}

/** Returns what ends a process that shares its realm: its ports that hold the loop are closed, its close callbacks dropped. */
export function captureHeldPorts(): () => void {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.capture() ?? (() => {});
}

/**
 * Install ADR-0447 in this realm (Node child realms, pre-entry). Skipped where
 * ports already have `ref` (the Node host, or a second bundle in the realm).
 */
export function installMessagePortReference(
  readOwner?: () => SameRealmCallbacks | undefined,
): void {
  const realm = globalThis;
  const Port = realm.MessagePort;
  const Channel = realm.MessageChannel;
  if (typeof Port !== 'function' || typeof Channel !== 'function') return;
  if ('ref' in Port.prototype || realmRecord[STATE] !== undefined) return;

  const records = new WeakMap<object, PortRecord>();
  const portBrand = nativeGetter(Port.prototype, 'onmessage');
  const startPort = Port.prototype.start as NativeMethod;
  const closePort = Port.prototype.close as NativeMethod;
  const port1 = nativeGetter(Channel.prototype, 'port1');
  const port2 = nativeGetter(Channel.prototype, 'port2');
  // Detach test of the transfer probe only — this module's own native fixed-length
  // 1-byte buffer, never a guest's: its `byteLength` is 0 exactly when detached.
  // Not `ArrayBuffer.prototype.detached`: Chrome 114, the ADR-0469 floor is 108.
  const byteLength = nativeGetter(NativeArrayBuffer.prototype, 'byteLength');

  const recordOf = (port: unknown): PortRecord | undefined => {
    Reflect.apply(portBrand, port, []); // TypeError: Illegal invocation, as in Node
    return records.get(port as object);
  };
  const unheld = {
    owner: undefined,
    frame: null,
    referenced: false,
    heard: false,
    closed: false,
    over: false,
    moved: false,
    leaving: null,
    stays: false,
    posted: 0,
  };
  const held = new Set<PortRecord>();
  const letGo = (record: PortRecord): void => {
    if (!record.referenced) return;
    record.referenced = false;
    held.delete(record);
    keepaliveUnref();
  };
  const release = (record: PortRecord): void => {
    record.over = true;
    letGo(record);
  };

  const channel = runtimeProxy(Channel, {
    construct(target, args, newTarget) {
      const created = Reflect.construct(target, args, newTarget) as MessageChannel;
      markUncountedSource();
      const owner = readOwner?.();
      const frame = asyncContext.c;
      const record = (port: MessagePort) => ({ ...unheld, owner, frame, port }) as PortRecord;
      const first = record(Reflect.apply(port1, created, []) as MessagePort);
      const second = record(Reflect.apply(port2, created, []) as MessagePort);
      first.peer = second;
      second.peer = first;
      records.set(first.port, first);
      records.set(second.port, second);
      return created;
    },
  });

  const methods = {
    ref(this: unknown): void {
      const record = recordOf(this);
      if (record?.over === true) return;
      if (record === undefined || record.peer.moved) {
        throw new NotImplementedError('MessagePort.ref.transferred', TRANSFERRED_HINT);
      }
      record.heard = false;
      if (record.referenced) return;
      record.referenced = true;
      held.add(record);
      keepaliveRef();
      // One that came by `adopt` lets go when it hears its pair's end: a stopped port hears nothing.
      if (record.peer.port === record.port) apply(startPort, record.port, []);
    },
    unref(this: unknown): void {
      const record = recordOf(this);
      if (record !== undefined) letGo(record);
    },
    hasRef(this: unknown): boolean {
      return recordOf(this)?.referenced === true;
    },
  };
  for (const [key, value] of Object.entries(methods)) {
    Object.defineProperty(Port.prototype, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }

  // Node detaches only the end closed (or moved), never its peer.
  const closedEnds = new WeakSet<object>();
  const detached = (port: object): boolean =>
    closedEnds.has(port) || records.get(port)?.moved === true;
  const whole = (port: object): PairEnd | undefined => {
    const record = records.get(port);
    // One that came by `adopt` is its own peer here.
    if (record === undefined || record.moved || record.peer.moved) return undefined;
    return record.peer.port === record.port ? undefined : record;
  };
  const sync = installMessagePortSync(Port, {
    detached,
    whole,
    frame(port) {
      const record = records.get(port);
      return record ? record.frame : asyncContext.c;
    },
    over(port) {
      const record = records.get(port);
      if (record !== undefined) release(record);
    },
    hears(port, on) {
      const record = records.get(port);
      if (record === undefined || record.over || record.peer.moved) return;
      if (on) apply(methods.ref, port, []);
      else letGo(record);
      record.heard = on;
    },
    own(port) {
      const record = { ...unheld, posted: 1, port } as PortRecord;
      record.peer = { ...unheld, posted: 1, port } as PortRecord;
      records.set(port, record);
      return () => release(record);
    },
  });
  // Node: closing either end closes the pair. A moved end's close is a native no-op.
  wrapMethod(Port.prototype, 'close', (native, receiver, args) => {
    if (isObject(receiver)) sync.closing(receiver, args[0]);
    const result = Reflect.apply(native, receiver, args);
    if (isObject(receiver)) closedEnds.add(receiver);
    const record = records.get(receiver as object);
    if (record !== undefined && !record.moved) {
      record.closed = true;
      record.peer.closed = true;
      // Of a whole pair each end lets go with its `'close'` event.
      if (whole(record.port) === undefined) {
        release(record);
        release(record.peer);
      }
    }
    if (isObject(receiver)) sync.closed(receiver);
    return result;
  });

  const branded =
    (brand: NativeMethod) =>
    (receiver: unknown): boolean => {
      try {
        Reflect.apply(brand, receiver, []);
        return true;
      } catch {
        return false;
      }
    };

  /**
   * A thread a constructor gave a port hears the pair's end from the other end's `close()`: that one
   * stays here (ADR-0653 §7). Asked where a port leaves, whatever the way.
   */
  const isPort = branded(portBrand);
  const oneEndStays = (list: readonly unknown[], how: Leaving): void => {
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!isObject(item) || detached(item)) continue;
      const record = records.get(item);
      if (how === 'posted' && (record?.stays || record?.peer.leaving === 'constructed'))
        throw new NotImplementedError(
          'MessagePort.transfer.kept',
          "its pair's other end went into a Worker by the constructor's transferList: neither thread would hear that the other ended",
        );
      if (how === 'posted' || !isPort(item)) continue;
      let here = record !== undefined && !record.peer.moved && record.peer.leaving === null;
      // One that came by `adopt` is its own peer here.
      for (let j = 0; j < list.length; j++) if (list[j] === record?.peer.port) here = false;
      if (!here)
        throw new NotImplementedError(
          'worker_threads.Worker.transferList.MessagePort',
          "the pair's other end is not known to be in this thread (it moved, or came from another): neither thread would hear that the other ended",
        );
    }
  };

  /**
   * One transfer check for every entry point that moves a port. A referenced
   * pair is refused before anything detaches; recorded ports that really moved
   * (a probe buffer rides along: Chromium drops a closed port's transfer) are
   * released as closed. The native return value is kept.
   */
  const transferring =
    (receiverOk: (receiver: unknown) => boolean, sequenceOverload: boolean, how: Leaving | null) =>
    (native: NativeMethod, receiver: unknown, args: unknown[]): unknown => {
      if (args.length < 2 || !receiverOk(receiver)) return apply(native, receiver, args);
      const read = readTransfer(args[1], sequenceOverload);
      if (read === null) return apply(native, receiver, args);
      if (how !== null) oneEndStays(read.list, how);
      const moving: PortRecord[] = [];
      const synced: object[] = [];
      for (let i = 0; i < read.list.length; i++) {
        const item = read.list[i];
        if (isObject(item) && sync.leaving(item)) setOwn(synced, synced.length, item);
        const record = records.get(read.list[i] as object);
        if (record === undefined) continue;
        // One that came by `adopt` is its own peer here: it moves on, and lets go.
        const kept = ({ referenced, heard }: PortRecord) => referenced && !heard;
        if (record.peer.port !== record.port && (kept(record) || kept(record.peer))) {
          throw new NotImplementedError(
            'MessagePort.transfer.referenced',
            'a referenced MessagePort pair cannot be transferred in rifty (ADR-0447)',
          );
        }
        if (!record.closed && sync.hearsClose(record.peer.port))
          throw new NotImplementedError(
            'MessagePort.close-event',
            "the other end listens to 'close', and the browser does not tell it that an end in another thread closed",
          );
        setOwn(moving, moving.length, record);
      }
      const forwarded = copyList(args);
      if (moving.length === 0 && synced.length === 0) {
        setOwn(forwarded, 1, read.forward(read.list));
        return apply(native, receiver, forwarded);
      }
      const probe = new NativeArrayBuffer(1);
      const withProbe = copyList(read.list);
      setOwn(withProbe, withProbe.length, probe);
      setOwn(forwarded, 1, read.forward(withProbe));
      // A getter may run a transfer of the same port inside this one: each puts back what it found.
      const outer: PortRecord['leaving'][] = [];
      for (let i = 0; i < moving.length; i++) {
        const record = moving[i] as PortRecord;
        setOwn(outer, i, record.leaving);
        record.leaving = how === 'constructed' ? how : (record.leaving ?? how ?? 'moved');
      }
      let gone = false;
      try {
        const result = apply(native, receiver, forwarded);
        gone = apply(byteLength, probe, []) === 0;
        return result;
      } finally {
        for (let i = 0; i < moving.length; i++) {
          const record = moving[i] as PortRecord;
          record.leaving = outer[i] as PortRecord['leaving'];
          if (!gone) continue;
          record.moved = true;
          if (how === 'constructed') record.peer.stays = true;
          record.closed = true;
          if (record.peer.heard) letGo(record.peer);
          sync.left(record.port);
        }
        for (let i = 0; gone && i < synced.length; i++) sync.moved(synced[i] as object);
      }
    };

  wrapMethod(Port.prototype, 'postMessage', transferring(branded(portBrand), true, 'posted'));
  wrapMethod(Port.prototype, 'postMessage', (native, receiver, args) => {
    const record = records.get(receiver as object);
    const outbox = sync.outbox(receiver as object);
    if (outbox === undefined || args.length === 0) {
      const result = apply(native, receiver, args);
      if (record?.closed === false) record.posted += 1; // a refused post, or a closed pair's, sent nothing
      return result;
    }
    // One clone for both ways: a getter runs once, and what the port refuses is never recorded.
    const list = outbox.transferList(args[1], receiver as object);
    let sent: { value: unknown; transfer: unknown[] };
    try {
      sent = cloneLeaving({ value: args[0], transfer: list }, list, 'posted') as typeof sent;
    } catch (error) {
      throw outbox.refusal(error);
    }
    outbox.record(sent.value);
    return apply(native, receiver, [sent.value, sent.transfer]);
  });
  const WorkerCtor = browserGlobals().Worker;
  if (typeof WorkerCtor === 'function') {
    const workerBrand = nativeGetter(WorkerCtor.prototype, 'onmessage');
    wrapMethod(
      WorkerCtor.prototype,
      'postMessage',
      transferring(branded(workerBrand), true, 'posted'),
    );
  }
  // Realm operations (`postMessage` on the worker global, `structuredClone`).
  const isRealm = (receiver: unknown): boolean =>
    receiver === undefined || receiver === null || receiver === realm;
  const nativeClone = realm.structuredClone as unknown as NativeMethod;
  const cloning = (how: Leaving): NativeMethod =>
    function clone(...args) {
      return transferring(isRealm, false, how)(nativeClone, realm, args);
    };
  for (const [key, sequenceOverload, how] of [
    ['postMessage', true, 'posted'],
    ['structuredClone', false, null], // what it moves stays here
  ] as const) {
    const owner = ownerOf(realm, key);
    const operation = transferring(isRealm, sequenceOverload, how);
    if (owner !== null) {
      wrapMethod(owner, key, (native, receiver, args) =>
        operation(native, receiver ?? realm, args),
      );
    }
  }

  const prototypeConstructor = Object.getOwnPropertyDescriptor(Channel.prototype, 'constructor');
  Object.defineProperty(Channel.prototype, 'constructor', {
    ...prototypeConstructor,
    value: channel,
  });
  const globalChannel = Object.getOwnPropertyDescriptor(realm, 'MessageChannel');
  Object.defineProperty(realm, 'MessageChannel', { ...globalChannel, value: channel });
  Object.defineProperty(realmRecord, STATE, {
    value: {
      channel,
      clone: { posted: cloning('posted'), constructed: cloning('constructed') },
      detached,
      owner: (port) => records.get(port)?.owner,
      peer: (port) => {
        const record = records.get(port);
        return record === undefined || record.peer.moved || record.peer.closed
          ? undefined
          : { port: record.peer.port, fresh: !record.posted };
      },
      sync,
      capture() {
        const before = new Set(held);
        const dropClosings = captureClosings();
        return () => {
          dropClosings();
          for (const record of held) {
            if (before.has(record)) continue;
            letGo(record);
            apply(closePort, record.port, []);
          }
        };
      },
    } satisfies MessagePortRefState,
  });
}
