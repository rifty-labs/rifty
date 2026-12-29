/**
 * What Node's `MessagePort` has beyond the browser's, for a sync bridge (synckit, esbuild `*Sync`):
 * `on`/`once`/`off`, one account of `'message'` listeners however added (the first starts the port,
 * the last one's leaving stops it), and the synchronous read of `receiveMessageOnPort` (ADR-0653).
 * A port of a pair split between threads posts twice: through the port, and as bytes into a log
 * (`message-port-log.ts`) the other end reads while its thread cannot take events. Both carry every message
 * in one order, so counts alone tell what was read.
 */

import { NotImplementedError } from '@riftydev/io';
import {
  asyncContext,
  queueMicrotask,
  runTurn,
  turnEvents,
  turnMustWait,
} from '@riftydev/io/internal';
import { isActiveProcessExiting } from '../builtins/process-lifecycle-events.ts';
import { pollCallbackQueue } from '../builtins/timers-poll.ts';
import { clearImmediate, setImmediate } from '../builtins/timers.ts';
import type { MovedPort } from './message-port-link.ts';
import { PortLogReader, PortLogWriter } from './message-port-log.ts';
import { hostSetTimeout } from './node-ipc-inbox.ts';
import { invalidArgType } from './node-received.ts';
import { handled } from './turn-events.ts';

// A DOM environment (happy-dom, jsdom) puts its own over the global ones; a port takes the realm's.
const NativeEvent = globalThis.Event;
const NativeMessageEvent = globalThis.MessageEvent;

type Listener = ((value: unknown) => unknown) | { handleEvent(value: unknown): unknown };
/** What a moved port's posts need of `worker_threads`, which not every realm holds. */
export interface PortMessageCodec {
  /**
   * The value's bytes in parts; `[null]` = they cannot carry it. `plainOnly`: it is not cloned yet; `undefined` =
   * reading it could run the program's code, or the port will refuse it. `late` takes the ports and the shared memory,
   * in whose place the bytes have their number.
   */
  encode(
    value: unknown,
    plainOnly: boolean,
    late?: unknown[],
  ): readonly (Uint8Array | null)[] | undefined;
  /** `postMessage`'s second argument, read and refused as Node's. */
  transferList(argument: unknown, port: object): readonly Transferable[];
  /** A clone's refusal in Node's words. */
  refusal(error: unknown): unknown;
}

interface Outbox {
  /** The clone the port is about to post; answers what of it bytes cannot carry. */
  record(clone: unknown): readonly unknown[];
  /** Plain data needs no clone of its own: written as it is, or `false`. */
  recordPlain(value: unknown): boolean;
  transferList: PortMessageCodec['transferList'];
  refusal(error: unknown): unknown;
  /** The port refused what was recorded. */
  undo(): void;
  readonly writer: PortLogWriter;
}

/** Tells one from a program's value, in every thread. */
export const LADEN = 'rifty.worker_threads.laden';
/** A message of a linked port that holds ports or shared memory, as the port itself carries it. */
export interface Laden {
  readonly [LADEN]: true;
  readonly value: unknown;
  readonly late: readonly unknown[];
  readonly ports: readonly MovedPort[];
}
/** One read synchronously: its event brings the rest. */
export interface LateMessage {
  /** The loop goes on until then. */
  hold(): void;
  arrive(late: readonly unknown[]): void;
}
/** Ports that `message-port-late.ts` gives in place of ones on their way. */
export const latePorts = new WeakSet<object>();

/** What goes with an end: its way out and its way in, each absent where messages were before the split. */
export interface PortLogs {
  readonly writes?: SharedArrayBuffer | null;
  readonly reads?: SharedArrayBuffer | null;
}

/** `'close'` is asked of a pair split any way but by `worker_threads`. */
export const CLOSE_UNTOLD =
  'the other end went elsewhere than into a thread by worker_threads, and the browser does not tell that it closed';

/** An end of a pair made here. */
export interface PairEnd {
  /** Either end was closed. */
  readonly closed: boolean;
  readonly moved: boolean;
  /** Messages it posted here. */
  readonly posted: number;
  readonly port: MessagePort;
  readonly peer: PairEnd;
}

/** The realm's bookkeeping of its ports (`message-port-ref.ts`). */
export interface PortRealm {
  /** The port was closed or moved here. */
  detached(port: object): boolean;
  /** An end whose pair was made here and is still here whole. */
  whole(port: object): PairEnd | undefined;
  /** The other end of a pair split between threads, unless it is lost. */
  far(port: object): { readonly over: boolean; readonly posted: number } | undefined;
  /** The async context a port was made in, one that came by a transfer: the current one. */
  frame(port: object): typeof asyncContext.c;
  /** Its `'close'` event was: `ref` holds nothing any more. */
  over(port: object): void;
  /** Before the program gets the message they came in. */
  adopt(ports: readonly MovedPort[]): void;
  /** Its first `'message'` listener came, or its last one left: as Node, `ref()` or `unref()`. */
  hears(port: object, on: boolean): void;
}

interface Added {
  readonly type: string;
  readonly listener: Listener;
  readonly capture: boolean;
  readonly web: boolean;
  readonly native: (event: Event) => void;
}
interface AddOptions {
  readonly capture?: boolean;
  readonly once?: boolean;
  readonly signal?: AbortSignal;
}

const addOptions = (options: unknown): AddOptions =>
  typeof options === 'object' && options !== null ? options : { capture: Boolean(options) };

interface Held {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
  /** Theirs of a linked pair, the program's once it has the message. */
  readonly moved: readonly MovedPort[];
}
interface PortState {
  /** `on`'s listeners, and `addEventListener`'s of `'message'` and `'close'`: one list, as in Node. */
  readonly added: Added[];
  /** Messages that arrived and no listener or synchronous read has taken yet. */
  readonly held: Held[];
  /** Turns posted for them. */
  due: number;
  /** Messages that arrived. */
  arrived: number;
  /** `start()` with no listener: what arrives is lost, as in Node. */
  flowing: boolean;
  inbox: PortLogReader | null;
  /** One for each message read synchronously whose event is on its way: what that brings, if anything. */
  readonly late: (LateMessage | null)[];
  /** `close()` came before it: the port would lose it. */
  closing: (() => void) | null;
}

export interface MessagePortSync {
  /** From now on what it posts goes into `writes` too, and what it hears is in `reads`. */
  log(port: MessagePort, logs: PortLogs, codec: PortMessageCodec): void;
  logs(port: object): PortLogs;
  /** Neither end is in sight: nobody writes or reads them. */
  dropLogs(logs: PortLogs): void;
  /** Messages it received. */
  arrived(port: object): number;
  /** A port that came from another thread, with that count. */
  begin(port: MessagePort, arrived: number): void;
  /** Its other end, in another thread, ended. */
  ended(port: MessagePort): void;
  /** Its other end went where nobody can tell, and it waits for the close. */
  lost(port: MessagePort): void;
  /** `then`, once each of `ports` whose messages are on their way had its `'close'`. */
  afterEnds(ports: readonly MessagePort[], then: () => void): void;
  /** `null`: nothing unread. */
  receive(
    port: MessagePort,
    decode: (bytes: Uint8Array) => { readonly value: unknown; readonly late: LateMessage | null },
  ): { readonly value: unknown } | null;
  /** A port whose posts are written. */
  outbox(port: object): Outbox | undefined;
  /** Before a transfer of `port`. */
  leaving(port: object): void;
  /** Node closes the object a port moved from. `sent`: its logs went with it. */
  left(port: object, sent: boolean): void;
  /** `on` listens to its `'close'`: its other end, moved, could not tell it. */
  hearsClose(port: object): boolean;
  /** `close` waits for the rest of a message read synchronously; what is posted until then is dropped. */
  closesLater(port: object, close?: () => void): boolean;
  /** Before `port.close(callback)` takes effect. */
  closing(port: object, callback: unknown): void;
  /** After it. */
  closed(port: object): void;
  /** Returns what drops the `'close'` events on their way since: the program that waits for them ended. */
  capture(): () => void;
}

const RECEIVE = 'worker_threads.receiveMessageOnPort';
/** Turns of the loop with no message: none is on its way. A posted one takes two at most. */
const LOST_AFTER = 1000;
/** Node's other emitter methods: by name, no program needs them yet. */
const ABSENT = [
  ['emit', 2],
  ['eventNames', 0],
  ['listenerCount', 1],
  ['setMaxListeners', 1],
  ['getMaxListeners', 0],
  ['removeAllListeners', 1],
] as const;

/** Installs the event methods on `Port.prototype`. */
export function installMessagePortSync(
  Port: typeof MessagePort,
  realm: PortRealm,
): MessagePortSync {
  const states = new WeakMap<object, PortState>();
  const outboxes = new WeakMap<object, Outbox>();
  /** Ports whose `'close'` event is over. */
  const told = new WeakSet<object>();
  const { addEventListener, removeEventListener, dispatchEvent, start } = Port.prototype;
  const onmessage = Object.getOwnPropertyDescriptor(Port.prototype, 'onmessage') as {
    get(this: MessagePort): unknown;
    set(this: MessagePort, value: unknown): void;
  };

  // On a port of no pair too: it went on, its messages on their way.
  const ladenOf = ({ data }: MessageEvent): Laden | undefined =>
    (data as Laden | null)?.[LADEN] === true ? data : undefined;
  const listeners = (port: MessagePort, state: PortState): number =>
    state.added.filter(({ type }) => type === 'message').length +
    (onmessage.get.call(port) === null ? 0 : 1);
  const listened = (port: MessagePort, state: PortState): boolean => listeners(port, state) > 0;

  const stateOf = (port: MessagePort): PortState => {
    let state = states.get(port);
    if (state !== undefined) return state;
    const created: PortState = {
      added: [],
      held: [],
      due: 0,
      arrived: 0,
      flowing: false,
      inbox: null,
      late: [],
      closing: null,
    };
    state = created;
    // Added before every other listener, so called first (a port has no capture phase). Two or more hear
    // the message from `give`: the browser runs ticks and promise jobs between them, Node after the last.
    // One alone (each port of rifty's own) hears the browser's event.
    const arrive = (event: Event): void => {
      const { inbox } = created;
      if (!event.isTrusted) return; // the program's own, or a held one's turn
      created.arrived += 1;
      const laden = ladenOf(event as MessageEvent);
      if (inbox?.delivered() === false) {
        event.stopImmediatePropagation(); // read synchronously already
        const late = created.late.shift();
        if (laden) {
          realm.adopt(laden.ports);
          late?.arrive(laden.late);
        }
        const { closing } = created;
        if (closing && !created.late.some(Boolean)) {
          created.closing = null;
          closing();
        }
        endIfClosed(port);
        return;
      }
      const hear = listeners(port, created);
      if (hear === 0 && created.flowing) return;
      const next = () => give(port, created);
      const { data, ports } = event as MessageEvent;
      const given = { data: laden ? laden.value : data, ports, moved: laden?.ports ?? [] };
      const first = created.held.push(given) === 1;
      const waits = hear === 0 || !first || turnMustWait(next);
      if (!waits && hear === 1 && !laden) {
        created.held.pop();
        return;
      }
      event.stopImmediatePropagation();
      if (!waits) runTurn(next);
      else if (hear > 0 && !first) replay(port, created);
    };
    turnEvents.opensOwnTurn.add(arrive); // put off, it could not stop the event
    // Set before this module was installed (the process's own port): it moves behind.
    const handler = onmessage.get.call(port);
    if (handler !== null) onmessage.set.call(port, null);
    addEventListener.call(port, 'message', arrive);
    if (handler !== null) onmessage.set.call(port, handler);
    states.set(port, created);
    return created;
  };

  const turn = pollCallbackQueue();

  /** The oldest message, to every listener there is. */
  const give = (port: MessagePort, state: PortState): void => {
    const heard = listened(port, state);
    if (realm.detached(port) || !(heard || state.flowing)) return;
    const held = state.held.shift();
    if (held === undefined || !heard) return;
    realm.adopt(held.moved);
    dispatchEvent.call(
      port,
      new NativeMessageEvent('message', { data: held.data, ports: [...held.ports] }),
    );
  };

  /** It hears that its other end closed. */
  const paired = (port: object): boolean => Boolean(realm.whole(port) ?? realm.far(port));
  const hearsClose = (port: object, web: boolean): boolean =>
    states.get(port)?.added.some((one) => one.type === 'close' && (web || !one.web)) === true;

  /**
   * Node tells both ends of a closed pair, each once it has its messages. The browser tells neither:
   * what the other end posted is counted.
   */
  const end = (port: MessagePort): void => {
    if (told.has(port)) return;
    const pair = realm.whole(port);
    if (paired(port) && !realm.detached(port)) {
      if (!(pair ? told.has(pair.peer.port) : realm.far(port)?.over)) return; // it will ask
      // It asks again when somebody listens, or what was read synchronously arrives.
      if (unread(port)) return;
    }
    told.add(port);
    realm.over(port);
    dispatchEvent.call(port, new NativeEvent('close'));
    const state = states.get(port);
    if (state) state.inbox = null; // its listener keeps the state while the program keeps the port
    states.delete(port);
    outboxes.delete(port);
    if (pair) endSoon(pair.peer.port, false);
  };
  /** Messages the other end posted to it. */
  const posted = (port: MessagePort): number =>
    (realm.whole(port)?.peer ?? realm.far(port))?.posted ?? 0;
  /** Some did not arrive, or no listener took them. */
  const unread = (port: MessagePort): boolean => {
    const state = states.get(port);
    return (state?.arrived ?? 0) < posted(port) || Boolean(state?.held.length);
  };
  /**
   * What the other end posted here is on its way to this one's listener. One the program kept from
   * `arrive` (a listener it added past this module stopped it) never comes, and Node ends all the same.
   */
  const awaiting = (port: MessagePort): (() => boolean) => {
    let turns = 0;
    let arrived = 0;
    return () => {
      const state = states.get(port);
      if (!state || !paired(port) || realm.detached(port)) return false;
      const heard = listened(port, state);
      const holds = heard && state.held.length > 0;
      if (!holds && !((heard || state.flowing) && state.arrived < posted(port))) return false;
      if (state.arrived > arrived || holds) turns = 0;
      arrived = state.arrived;
      turns += 1;
      if (turns > LOST_AFTER) state.arrived = posted(port);
      return turns <= LOST_AFTER;
    };
  };
  /** Turns of `inTurn` to come. */
  const ending = new Set<ReturnType<typeof setImmediate>>();
  const inTurn = (port: MessagePort, holds: boolean, run: () => void): void => {
    const { c } = asyncContext;
    asyncContext.c = realm.frame(port);
    const turn = setImmediate(() => {
      ending.delete(turn);
      run();
    });
    ending.add(turn);
    asyncContext.c = c;
    if (!holds) turn.unref();
  };
  /**
   * `end`, in a turn of its own, behind what is on its way `to` an end. `holds`: Node's loop waits for
   * the end that was closed, for the other one only while the port is referenced.
   */
  const endSoon = (port: MessagePort, holds: boolean, to = port): void => {
    if (told.has(port)) return;
    const waits = awaiting(to);
    // Another thread's messages take time, not turns.
    const again = realm.far(to) ? () => hostSetTimeout(queue, 0) : () => queue();
    const queue = (): void => inTurn(port, holds, () => (waits() ? again() : end(port)));
    queue();
  };
  const endIfClosed = (port: MessagePort): void => {
    if ((realm.whole(port)?.closed || realm.far(port)?.over) && !realm.detached(port))
      endSoon(port, false);
  };

  /** The messages a stopped port held, each in a task of its own, while somebody listens. */
  const replay = (port: MessagePort, state: PortState): void => {
    const holds = !realm.far(port); // its listener does, or was told not to
    for (; state.due < state.held.length; state.due += 1)
      turn(() => {
        state.due -= 1;
        give(port, state);
      }, holds);
  };

  /** Runs `change`; the first `'message'` listener starts the port. */
  const changing = (port: MessagePort, state: PortState, change: () => void): void => {
    const before = listened(port, state);
    change();
    const after = listened(port, state);
    if (before === after) return;
    state.flowing = false;
    realm.hears(port, after);
    if (!after) return;
    start.call(port);
    replay(port, state);
    endIfClosed(port);
  };

  const add = (
    given: MessagePort,
    type: string,
    listener: Listener,
    { capture = false, once = false, signal }: AddOptions,
    web: boolean,
  ): void => {
    const port = turnEvents.behind(given) as MessagePort;
    const state = stateOf(port);
    const same = (one: Added) =>
      one.type === type && one.listener === listener && one.capture === capture;
    if (signal?.aborted) return;
    signal?.addEventListener('abort', () => remove(port, type, listener, capture), { once: true });
    if (state.added.some(same)) return;
    const native = (event: Event): unknown => {
      // The listener before it called `exit()`. Not `addEventListener`'s: rifty's own ports
      // work on while the process ends (its children's output).
      if (!web && isActiveProcessExiting()) return undefined;
      if (once) remove(port, type, listener, capture);
      const value = !web && event instanceof NativeMessageEvent ? event.data : event;
      return typeof listener === 'function'
        ? Reflect.apply(listener, port, [value])
        : handled(listener, value as Event);
    };
    changing(port, state, () => {
      addEventListener.call(port, type, native, { capture });
      state.added.push({ type, listener, capture, web, native });
    });
  };

  const remove = (given: MessagePort, type: string, listener: unknown, options: unknown): void => {
    const port = turnEvents.behind(given) as MessagePort;
    const state = states.get(port);
    const capture = Boolean(addOptions(options).capture);
    const at = state?.added.findIndex(
      (one) => one.type === type && one.listener === listener && one.capture === capture,
    );
    if (state === undefined || at === undefined || at === -1) return;
    changing(port, state, () => {
      const [gone] = state.added.splice(at, 1);
      removeEventListener.call(port, type, (gone as Added).native, { capture });
    });
  };

  const on = (port: MessagePort, type: string, listener: Listener, once: boolean): MessagePort => {
    if (listener === undefined || listener === null) return port;
    if (typeof listener !== 'function' && typeof listener !== 'object')
      throw invalidArgType('"listener" argument', 'an instance of EventListener', listener);
    if (type === 'close' && !paired(port) && !told.has(port) && !realm.detached(port))
      throw new NotImplementedError('MessagePort.close-event', CLOSE_UNTOLD);
    add(port, type, listener, { once }, false);
    return port;
  };
  const methods: Record<string, (this: MessagePort, ...args: never[]) => unknown> = {
    on(this: MessagePort, type: string, listener: Listener) {
      return on(this, `${type}`, listener, false);
    },
    addListener(this: MessagePort, type: string, listener: Listener) {
      return on(this, `${type}`, listener, false);
    },
    once(this: MessagePort, type: string, listener: Listener) {
      return on(this, `${type}`, listener, true);
    },
    off(this: MessagePort, type: string, listener: Listener, options?: unknown) {
      remove(this, `${type}`, listener, options);
      return this;
    },
    removeListener(this: MessagePort, type: string, listener: Listener, options?: unknown) {
      remove(this, `${type}`, listener, options);
      return this;
    },
    addEventListener(this: MessagePort, type: string, listener: Listener, options?: unknown) {
      const kind = typeof listener;
      const name = `${type}`;
      if (
        (name !== 'message' && name !== 'close') ||
        !listener ||
        (kind !== 'function' && kind !== 'object')
      )
        addEventListener.call(this, type, listener as EventListener, options as AddOptions);
      else add(this, name, listener, addOptions(options), true);
    },
    removeEventListener(this: MessagePort, type: string, listener: Listener, options?: unknown) {
      removeEventListener.call(this, type, listener as EventListener, options as AddOptions);
      remove(this, `${type}`, listener, options);
    },
    start(this: MessagePort) {
      start.call(this);
      const state = stateOf(this);
      if (listened(this, state)) return;
      state.flowing = true;
      replay(this, state);
      endIfClosed(this);
    },
  };
  for (const [name, length] of ABSENT) {
    methods[name] = {
      [name](): never {
        throw new NotImplementedError(`MessagePort.${name}`);
      },
    }[name] as () => never;
    Object.defineProperty(methods[name], 'length', { value: length });
  }
  for (const [name, value] of Object.entries(methods)) {
    // Node has them on a prototype above `MessagePort.prototype`: no own key of its own there.
    Object.defineProperty(Port.prototype, name, {
      value,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  Object.defineProperty(Port.prototype, 'onmessage', {
    ...onmessage,
    set(this: MessagePort, value: unknown) {
      const port = turnEvents.behind(this) as MessagePort;
      changing(port, stateOf(port), () => onmessage.set.call(port, value));
    },
  });

  return {
    log(port, { writes, reads }, codec) {
      if (reads) stateOf(port).inbox = new PortLogReader(reads);
      if (!writes) return;
      const writer = new PortLogWriter(writes);
      const record = (value: unknown, plainOnly: boolean, late?: unknown[]): boolean => {
        const parts = codec.encode(value, plainOnly, late);
        if (parts) writer.append(...parts);
        return parts !== undefined;
      };
      outboxes.set(port, {
        record(clone) {
          const late: unknown[] = [];
          record(clone, false, late);
          return late;
        },
        recordPlain: (value) => record(value, true),
        transferList: codec.transferList,
        refusal: codec.refusal,
        undo: () => writer.undo(),
        writer,
      });
    },
    logs: (port) => ({
      writes: outboxes.get(port)?.writer.buffer,
      reads: states.get(port)?.inbox?.buffer,
    }),
    dropLogs({ writes, reads }) {
      if (writes) new PortLogWriter(writes).end();
      if (reads) new PortLogReader(reads).close();
    },
    arrived: (port) => states.get(port)?.arrived ?? 0,
    begin(port, arrived) {
      stateOf(port).arrived = arrived;
    },
    ended: endIfClosed,
    lost: (port) =>
      inTurn(port, false, () => {
        throw new NotImplementedError('MessagePort.close-event', CLOSE_UNTOLD);
      }),
    afterEnds(ports, then) {
      const waits = (port: MessagePort): boolean => {
        const far = realm.far(port);
        if (far === undefined || told.has(port) || realm.detached(port)) return false;
        const state = states.get(port);
        return !unread(port) || Boolean(state && (state.flowing || listened(port, state)));
      };
      const ask = (): void => {
        if (ports.some(waits)) hostSetTimeout(ask, 0);
        else then();
      };
      ask();
    },
    outbox: (port) => outboxes.get(port),
    receive(port, decode) {
      const state = states.get(port);
      if (!state?.inbox && (told.has(port) || realm.detached(port))) return null;
      if (!state?.inbox)
        throw new NotImplementedError(
          RECEIVE,
          'it reads a port whose pair worker_threads split between threads before the other end posted, while there is memory for its messages',
        );
      if (state.held.length > 0) {
        const { data, moved } = state.held.shift() as Held;
        realm.adopt(moved);
        endIfClosed(port);
        return { value: data };
      }
      // The port has its own copy of what is read here: started, it lets go of it.
      start.call(port);
      let message: ReturnType<typeof decode> | undefined;
      const read = state.inbox.take((bytes) => {
        message = decode(bytes);
        if (!message.late) return;
        if (realm.detached(port))
          throw new NotImplementedError(
            `${RECEIVE}.message`,
            'the port was closed, and what the message holds (a port, shared memory) comes only by its event',
          );
        message.late.hold();
      });
      if (read === 'none') return null;
      if (read === 'opaque')
        throw new NotImplementedError(
          `${RECEIVE}.message`,
          'the message holds what bytes cannot carry (a platform object); a "message" listener gets it',
        );
      if (read === 'gap')
        throw new NotImplementedError(
          `${RECEIVE}.unread`,
          'over 64 MiB of messages unread, or the other end went elsewhere than into a thread by worker_threads; a "message" listener gets them',
        );
      const { late, value } = message as ReturnType<typeof decode>;
      state.late.push(late);
      return { value };
    },
    leaving(port) {
      if (latePorts.has(port))
        throw new NotImplementedError(
          'MessagePort.transfer.late',
          'a port that receiveMessageOnPort read before its message came does not move on',
        );
      const state = states.get(port);
      if (state?.held.length || state?.late.some(Boolean))
        throw new NotImplementedError(
          'MessagePort.transfer.read',
          'messages that came while the port had no listener (it had one before, or was read synchronously), or are on their way, cannot move with it',
        );
    },
    left(port, sent) {
      const state = states.get(port);
      if (!sent) {
        state?.inbox?.close();
        outboxes.get(port)?.writer.end();
      }
      if (state) state.inbox = null;
      outboxes.delete(port);
      endSoon(port as MessagePort, true);
    },
    hearsClose: (port) => hearsClose(port, false),
    closesLater(port, close) {
      const state = states.get(port);
      // Every post asks, however many messages were read.
      if (!close || !state?.late.some(Boolean)) return Boolean(state?.closing);
      state.closing ??= close;
      return true;
    },
    closing(port, callback) {
      if (typeof callback === 'function')
        add(port as MessagePort, 'close', callback as Listener, { once: true }, false);
      const state = states.get(port);
      state?.inbox?.close();
      // Its memory goes now: a program may open and close thousands before its loop turns.
      if (state?.inbox?.empty && state.held.length === 0) state.inbox = null;
      outboxes.delete(port);
      // Node closes on a later turn: what is unread can be read until then.
      if (!paired(port)) queueMicrotask(() => states.delete(port));
    },
    closed(port) {
      if (paired(port) || hearsClose(port, true))
        endSoon(port as MessagePort, true, realm.whole(port)?.peer.port);
    },
    capture() {
      const before = new Set(ending);
      return () => {
        for (const turn of ending) {
          if (before.has(turn)) continue;
          clearImmediate(turn);
          ending.delete(turn);
        }
      };
    },
  };
}
