import type { SameRealmCallbacks } from '../builtins/process-bootstrap-identity.ts';
import { runtimeProxy } from './proxy-identity.ts';
/**
 * ADR-0447: Node's manual `MessagePort` reference API (`ref`/`unref`/`hasRef`)
 * in Node child realms, and the same hold by a `'message'` listener. A referenced
 * port holds one ADR-0152 keepalive ref until it is unref'd or closes, the other
 * end of its pair after its `'close'` event. Pairs are recorded by the
 * guest-visible `MessageChannel` Proxy. Chromium has no close/detach signal: a pair
 * that `worker_threads` splits shares words that tell it (`message-port-link.ts`). One
 * split another way is lost: moving an end whose other end is referenced, or
 * referencing it, is a named throw, never a hang; a listener holds nothing.
 */

import { NotImplementedError, browserGlobals, realmRecord } from '@riftydev/io';
import { asyncContext } from '@riftydev/io/internal';
import { ref as keepaliveRef, unref as keepaliveUnref } from './event-loop-keepalive.ts';
import {
  type MovedPort,
  type PortEnd,
  PortEnds,
  type SentEnd,
  asSent,
  countGiven,
  countPost,
  endOver,
  isLost,
  isOver,
  isSettled,
  isUnread,
  keyOf,
  linkPair,
  loseEnd,
  onSettled,
  otherOf,
  postedBy,
  stopWaiting,
} from './message-port-link.ts';
import { createPortLog } from './message-port-log.ts';
import {
  CLOSE_UNTOLD,
  LADEN,
  type Laden,
  type MessagePortSync,
  type PairEnd,
  type PortMessageCodec,
  installMessagePortSync,
} from './message-port-sync.ts';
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
  /** What it posted here: its peer's messages did not all come from where it moved. */
  posted: number;
  /** Since `worker_threads` moves an end of the pair. */
  end: PortEnd | null;
  /** The ends of the thread the other one lives in: a port sent through this one goes there. */
  there?: { readonly ends: ThreadEnds; readonly codec: PortMessageCodec };
  /** Those sent so, until a program is given them. */
  sent?: PortEnds<SentEnd>;
  readonly port: MessagePort;
  /** Itself: it came from another thread. */
  peer: PortRecord;
}

/** The pairs that `worker_threads` splits, in every thread the same way. */
export interface PortLinks {
  /** Runs `send`, which moves the listed ports with their ends. */
  move<T>(
    transfer: readonly unknown[],
    codec: PortMessageCodec,
    send: (ports: readonly MovedPort[]) => T,
  ): T;
  /** The ends went into the thread whose `ends` these are. */
  sent(ends: ThreadEnds, ports: readonly PortEnd[], codec: PortMessageCodec): void;
  /** They came from it. */
  received(ends: ThreadEnds, ports: readonly PortEnd[]): void;
  /** Before the program gets the message they came in. */
  adopt(ports: readonly MovedPort[], codec: PortMessageCodec): void;
  /** Nobody takes that message: Node closes its ports. */
  drop(ports: readonly MovedPort[]): void;
  /** This thread ends, and with it every end here: its creator, which would tell, may be blocked. */
  end(): void;
  /** The thread ended: so did its ends. `then`, once each other end here was told that has its messages coming. */
  over(ends: ThreadEnds, then?: () => void): void;
}
/** Ends that live in a thread this realm made, or in one below it. */
export type ThreadEnds = PortEnds;

interface MessagePortRefState {
  readonly channel: typeof MessageChannel;
  readonly clone: NativeMethod;
  readonly links: PortLinks;
  readonly owner: (port: object) => SameRealmCallbacks | undefined;
  /** A port closed by its own `close()`, or a recorded port moved away. */
  readonly detached: (port: object) => boolean;
  readonly sync: MessagePortSync;
  /** `captureHeldPorts`. */
  readonly capture: () => () => void;
}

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

/** The clone of what leaves this realm next; the listed ports leave now. */
export function cloneLeaving(value: unknown, transfer: readonly unknown[]): unknown {
  const state = (realmRecord as { [STATE]?: MessagePortRefState })[STATE];
  const options = { transfer: copyList(transfer) as Transferable[] };
  return state === undefined
    ? nativeStructuredClone(value, options)
    : apply(state.clone, undefined, [value, options]);
}

/** Absent on a host with Node's own ports. */
export function portLinks(): PortLinks | undefined {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.links;
}

/** Delivery runs after the creating child's synchronous process scope. */
export function messagePortOwner(port: object) {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.owner(port);
}

/** The realm's synchronous reads (`message-port-sync.ts`); absent on a host with Node's own ports. */
export function messagePortSync(): MessagePortSync | undefined {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.sync;
}

/** Node's "already detached" port: its own `close()` ran, or (recorded ports) an earlier transfer moved it. */
export function isDetachedMessagePort(port: object): boolean {
  return (realmRecord as { [STATE]?: MessagePortRefState })[STATE]?.detached(port) === true;
}

/** Returns what ends a process that shares its realm: its ports that hold the loop are closed. */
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
    posted: 0,
    end: null,
  };
  const held = new Set<PortRecord>();
  const letGo = (record: PortRecord): void => {
    if (!record.referenced) return;
    record.referenced = false;
    held.delete(record);
    keepaliveUnref('MessagePort');
  };
  const release = (record: PortRecord): void => {
    record.over = true;
    letGo(record);
    if (record.end === null || record.moved) return;
    here.delete(keyOf(record.end));
    known.delete(record.end.id);
    endOver(record.end);
    stopWaiting(otherOf(record.end));
  };
  /** Linked ends in this thread whose pair is split. */
  const here = new Map<string, PortRecord>();
  /** Pairs with an end that is, or was, in this thread or passed it: where the other one is, is known. */
  const known = new PortEnds();
  const know = (end: PortEnd): void => {
    if (!known.has(end.id))
      known.add(end.id, end, (one) => {
        const other = otherOf(one);
        return isOver(one) || isOver(other) || (isSettled(one) && isSettled(other));
      });
  };
  /** Until its other end is over, which alone waits for it; one here may still wait for its `'close'`. */
  const lives = (ends: ThreadEnds, end: PortEnd): void =>
    ends.add(keyOf(end), end, (one) => {
      const other = otherOf(one);
      return isOver(other) || (isSettled(one) && !here.has(keyOf(other)));
    });
  const wholePair = (record: PortRecord): boolean =>
    record.peer !== record && !record.moved && !record.peer.moved;
  /** The other end, in another thread: it tells when it ends. */
  const farEnd = (record: PortRecord): PortEnd | null => {
    if (record.end === null || record.moved || wholePair(record)) return null;
    const other = otherOf(record.end);
    return isLost(other) ? null : other;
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
      // One moved away holds the loop until the 'close' of the object left behind.
      if (record === undefined || !(record.moved || wholePair(record) || farEnd(record))) {
        throw new NotImplementedError('MessagePort.ref.transferred', TRANSFERRED_HINT);
      }
      record.heard = false;
      if (record.referenced) return;
      record.referenced = true;
      held.add(record);
      keepaliveRef('MessagePort');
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
    return record !== undefined && wholePair(record) ? record : undefined;
  };
  /** Of the first linked port here: a message with others comes only through such a one. */
  let codec: PortMessageCodec | undefined;
  const sync = installMessagePortSync(Port, {
    detached,
    whole,
    frame(port) {
      const record = records.get(port);
      return record ? record.frame : asyncContext.c;
    },
    far(port) {
      const record = records.get(port);
      const other = record && farEnd(record);
      return other ? { over: isOver(other), posted: postedBy(other) } : undefined;
    },
    over(port) {
      const record = records.get(port);
      if (record === undefined) return;
      release(record);
      closedEnds.add(port); // no transfer list takes it any more
      // Node's is closed; and what a thread posts while it is stopped comes to nobody.
      if (record.end !== null && !record.moved) apply(closePort, port, []);
    },
    adopt: (ports) => codec && links.adopt(ports, codec),
    hears(port, on) {
      const record = records.get(port);
      if (record === undefined || record.over || !(wholePair(record) || farEnd(record))) return;
      if (on) apply(methods.ref, port, []);
      else letGo(record);
      record.heard = on;
    },
  });
  const unread = (record: PortRecord): SentEnd[] =>
    [...(record.sent?.values() ?? [])].filter(isUnread);
  /** Node: a message nobody takes ends its ports. `other`, which it went to, closed or is out of sight. */
  const dropUnread = (record: PortRecord, other: PortEnd): void => {
    for (const end of unread(record)) (isLost(other) ? loseEnd : endOver)(end);
  };
  const otherLost = (record: PortRecord): void => {
    here.delete(keyOf(record.end as PortEnd));
    const waits = (record.referenced && !record.heard) || sync.hearsClose(record.port);
    letGo(record);
    if (waits) sync.lost(record.port);
  };
  /** `record`'s pair is split, and its other end will tell. */
  const follow = (record: PortRecord): void => {
    const end = record.end as PortEnd;
    here.set(keyOf(end), record);
    const other = otherOf(end);
    const told = (): void => {
      // `stopWaiting`: this end closed, and what it sent may still be read.
      if (!isSettled(other)) {
        if (unread(record).length > 0) onSettled(other, told);
        return;
      }
      dropUnread(record, other);
      if (record.moved || record.over) return;
      if (isLost(other)) otherLost(record);
      else sync.ended(record.port);
    };
    onSettled(other, told);
  };
  // Node: closing either end closes the pair. A moved end's close is a native no-op.
  wrapMethod(Port.prototype, 'close', (native, receiver, args) => {
    const again = (): unknown => apply(Port.prototype.close as NativeMethod, receiver, args);
    if (isObject(receiver) && sync.closesLater(receiver, again)) return undefined;
    if (isObject(receiver)) sync.closing(receiver, args[0]);
    const result = Reflect.apply(native, receiver, args);
    if (isObject(receiver)) closedEnds.add(receiver);
    const record = records.get(receiver as object);
    if (record !== undefined && !record.moved) {
      record.closed = true;
      record.peer.closed = true;
      // Each end lets go with its `'close'` event, one of a lost pair now.
      if (!wholePair(record) && farEnd(record) === null) {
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

  /** Records whose end travels beside the port. */
  const linking = new Set<PortRecord>();
  /**
   * One transfer check for every entry point that moves a port. One whose other
   * end waits for its close and would never hear it is refused before anything
   * detaches; recorded ports that really moved (a probe buffer rides along:
   * Chromium drops a closed port's transfer) are released as closed. The native
   * return value is kept.
   */
  const transferring =
    (receiverOk: (receiver: unknown) => boolean, sequenceOverload: boolean) =>
    (native: NativeMethod, receiver: unknown, args: unknown[]): unknown => {
      if (args.length < 2 || !receiverOk(receiver)) return apply(native, receiver, args);
      const read = readTransfer(args[1], sequenceOverload);
      if (read === null) return apply(native, receiver, args);
      const moving: PortRecord[] = [];
      for (let i = 0; i < read.list.length; i++) {
        const item = read.list[i];
        if (isObject(item)) sync.leaving(item);
        const record = records.get(item as object);
        if (record === undefined) continue;
        if (!record.closed && !linking.has(record) && wholePair(record)) {
          if (record.peer.referenced && !record.peer.heard)
            throw new NotImplementedError(
              'MessagePort.transfer.referenced',
              'a MessagePort whose other end is referenced moves to a thread only by worker_threads (ADR-0447)',
            );
          if (sync.hearsClose(record.peer.port))
            throw new NotImplementedError('MessagePort.close-event', CLOSE_UNTOLD);
        }
        setOwn(moving, moving.length, record);
      }
      const forwarded = copyList(args);
      if (moving.length === 0) {
        setOwn(forwarded, 1, read.forward(read.list));
        return apply(native, receiver, forwarded);
      }
      const probe = new NativeArrayBuffer(1);
      const withProbe = copyList(read.list);
      setOwn(withProbe, withProbe.length, probe);
      setOwn(forwarded, 1, read.forward(withProbe));
      let gone = false;
      try {
        const result = apply(native, receiver, forwarded);
        gone = apply(byteLength, probe, []) === 0;
        return result;
      } finally {
        for (let i = 0; gone && i < moving.length; i++) moveAway(moving[i] as PortRecord);
      }
    };
  const moveAway = (record: PortRecord): void => {
    if (record.moved) return;
    const { peer, end } = record;
    const stays = wholePair(record);
    record.moved = true;
    record.closed = true;
    if (end !== null) here.delete(keyOf(end));
    const sent = linking.has(record);
    if (sent) {
      if (stays) follow(peer);
    } else {
      if (end !== null) loseEnd(end);
      if (peer !== record && peer.heard) letGo(peer);
    }
    sync.left(record.port, sent);
  };

  wrapMethod(Port.prototype, 'postMessage', transferring(branded(portBrand), true));
  wrapMethod(Port.prototype, 'postMessage', (native, receiver, args) => {
    const record = records.get(receiver as object);
    // Its thread is being stopped, and the other end was told so.
    if (record?.end && !record.closed && isOver(record.end)) return undefined;
    if (record?.end && sync.closesLater(record.port)) return undefined;
    const post = (list: unknown[]): unknown => {
      const result = apply(native, receiver, list);
      // A refused post, or a closed pair's, sent nothing.
      if (record?.closed === false) {
        record.posted += 1;
        if (record.end !== null) countPost(record.end);
      }
      return result;
    };
    const outbox = sync.outbox(receiver as object);
    if (outbox === undefined || args.length === 0) return post(args);
    // One clone for both ways: a getter runs once, and what the port refuses is never recorded.
    const list = outbox.transferList(args[1], receiver as object);
    const postRecorded = (message: unknown[]): unknown => {
      try {
        return post(message);
      } catch (error) {
        outbox.undo();
        throw outbox.refusal(error);
      }
    };
    if (list.length === 0 && outbox.recordPlain(args[0])) return postRecorded([args[0]]);
    const send = (ports: readonly MovedPort[]): unknown => {
      let sent: { value: unknown; transfer: unknown[]; ports: MovedPort[] } | null;
      try {
        sent = cloneLeaving({ value: args[0], transfer: list, ports }, list) as typeof sent;
      } catch (error) {
        throw outbox.refusal(error);
      }
      // Chromium's answer to a value nested too deep.
      sent ??= { value: null, transfer: [], ports: [] };
      if (sync.outbox(receiver as object) !== outbox) return undefined; // a getter closed or moved it
      const { value, transfer } = sent;
      const late = outbox.record(value);
      if (late.length === 0 && ports.length === 0) return postRecorded([value, transfer]);
      return postRecorded([
        { [LADEN]: true, value, late, ports: sent.ports } satisfies Laden,
        transfer,
      ]);
    };
    const there = record?.there;
    if (list.length === 0 || !there || !record.end || isLost(otherOf(record.end))) return send([]);
    const other = otherOf(record.end);
    return links.move(list, there.codec, (ports) => {
      const ends = ports.map(asSent);
      const result = send(ports);
      links.sent(there.ends, ports, there.codec);
      record.sent ??= new PortEnds();
      for (const end of ends) record.sent.add(keyOf(end), end, (one) => !isUnread(one));
      if (isOver(other)) dropUnread(record, other);
      return result;
    });
  });
  const WorkerCtor = browserGlobals().Worker;
  if (typeof WorkerCtor === 'function') {
    const workerBrand = nativeGetter(WorkerCtor.prototype, 'onmessage');
    wrapMethod(WorkerCtor.prototype, 'postMessage', transferring(branded(workerBrand), true));
  }
  // Realm operations (`postMessage` on the worker global, `structuredClone`).
  const isRealm = (receiver: unknown): boolean =>
    receiver === undefined || receiver === null || receiver === realm;
  const nativeClone = realm.structuredClone as unknown as NativeMethod;
  for (const [key, sequenceOverload] of [
    ['postMessage', true],
    ['structuredClone', false],
  ] as const) {
    const owner = ownerOf(realm, key);
    const operation = transferring(isRealm, sequenceOverload);
    if (owner !== null) {
      wrapMethod(owner, key, (native, receiver, args) =>
        operation(native, receiver ?? realm, args),
      );
    }
  }

  /** What its ends share from now on; a way that carried messages before has no log (ADR-0653). */
  const split = (record: PortRecord, its: PortMessageCodec): void => {
    codec = its;
    const { peer } = record;
    record.end = linkPair(record.posted, peer.posted);
    peer.end = otherOf(record.end);
    know(record.end);
    if (peer.over) endOver(peer.end);
    if (record.closed) return;
    const writes = record.posted ? null : createPortLog();
    const reads = peer.posted ? null : createPortLog();
    sync.log(record.port, { writes, reads }, its);
    sync.log(peer.port, { writes: reads, reads: writes }, its);
  };
  const links: PortLinks = {
    move(transfer, codec, send) {
      const ports: MovedPort[] = [];
      const taken: { readonly record: PortRecord; readonly first: boolean }[] = [];
      for (let i = 0; i < transfer.length; i++) {
        const record = records.get(transfer[i] as object);
        if (record === undefined || detached(record.port)) continue;
        if (record.end === null && wholePair(record)) split(record, codec);
        if (record.end === null || isLost(otherOf(record.end))) continue;
        taken.push({ record, first: !linking.has(record) });
        linking.add(record);
        const { port } = record;
        ports.push({ ...record.end, port, arrived: sync.arrived(port), ...sync.logs(port) });
      }
      let sent = false;
      try {
        const result = send(ports);
        sent = true;
        return result;
      } finally {
        // A getter of the value may have moved it: by a `move` within this one, or out of sight.
        for (const [i, { record, first }] of taken.entries()) {
          if (!((sent || first) && linking.delete(record)) || sent || !record.moved) continue;
          loseEnd(record.end as PortEnd);
          sync.dropLogs(ports[i] as MovedPort);
        }
      }
    },
    sent(ends, ports, codec) {
      for (const { id, side, cells } of ports) {
        const end: PortEnd = { id, side, cells };
        lives(ends, end);
        const mine = here.get(keyOf(otherOf(end)));
        if (mine) mine.there = { ends, codec };
      }
    },
    received(ends, ports) {
      for (const { id, side, cells } of ports) {
        const end: PortEnd = { id, side, cells };
        ends.delete(keyOf(end));
        if (!known.has(id)) lives(ends, otherOf(end));
        know(end);
      }
    },
    adopt(ports, its) {
      codec = its;
      for (const { port, arrived, id, side, cells, writes, reads } of ports) {
        const record = { ...unheld, posted: 1, port, end: { id, side, cells } } as PortRecord;
        record.peer = record;
        know(record.end as PortEnd);
        countGiven(record.end as PortEnd);
        records.set(port, record);
        sync.begin(port, arrived);
        sync.log(port, { writes, reads }, its);
        follow(record);
      }
    },
    drop(ports) {
      for (const end of ports) {
        endOver(end);
        sync.dropLogs({ reads: end.reads }); // what it posted can still be read
      }
    },
    end() {
      for (const { end } of here.values()) endOver(end as PortEnd);
    },
    over(ends, then) {
      const told: MessagePort[] = [];
      for (const end of ends.values()) {
        endOver(end);
        const record = here.get(keyOf(otherOf(end)));
        if (record === undefined) continue;
        told.push(record.port);
        sync.ended(record.port);
      }
      ends.clear();
      if (then) sync.afterEnds(told, then);
    },
  };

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
      clone: (...args) => transferring(isRealm, false)(nativeClone, realm, args),
      links,
      detached,
      owner: (port) => records.get(port)?.owner,
      sync,
      capture() {
        const before = new Set(held);
        const dropEnding = sync.capture();
        return () => {
          dropEnding();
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
