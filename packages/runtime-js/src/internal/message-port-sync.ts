/**
 * What Node's `MessagePort` has beyond the browser's, for a sync bridge (synckit, esbuild `*Sync`):
 * `on`/`once`/`off`, one account of `'message'` listeners however added (the first starts the port,
 * the last one's leaving stops it), and the synchronous read of `receiveMessageOnPort` (ADR-0653).
 * A port moved into a Worker by its constructor's `transferList` posts twice: through the port, and
 * as bytes into a log (`message-port-log.ts`) the kept end reads while its thread cannot take events. Both
 * carry every message in one order, so counts alone tell what was read.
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
import { PortLogReader, PortLogWriter } from './message-port-log.ts';
import { invalidArgType } from './node-received.ts';

// A DOM environment (happy-dom, jsdom) puts its own over the global ones; a port takes the realm's.
const NativeEvent = globalThis.Event;
const NativeMessageEvent = globalThis.MessageEvent;

type Listener = ((value: unknown) => unknown) | { handleEvent(value: unknown): unknown };
/** What a moved port's posts need of `worker_threads`, which not every realm holds. */
export interface PortMessageCodec {
  /** `null` = bytes cannot carry the value. */
  encode(value: unknown): Uint8Array | null;
  /** `postMessage`'s second argument, read and refused as Node's. */
  transferList(argument: unknown, port: object): readonly Transferable[];
  /** A clone's refusal in Node's words. */
  refusal(error: unknown): unknown;
}

interface Outbox {
  /** The clone the port is about to post. */
  record(clone: unknown): void;
  transferList: PortMessageCodec['transferList'];
  refusal(error: unknown): unknown;
  end(): void;
}

/** What `new Worker` sends beside a port it moves. */
export interface PortLink {
  /** `null`: the port had posted before, so counts would not match; the kept end only listens. */
  readonly log: SharedArrayBuffer | null;
  /** The kept end's last message, never shown: it closed. Only the two ends know it. */
  readonly closed: string;
}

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
  /** The async context a port was made in, one that came by a transfer: the current one. */
  frame(port: object): typeof asyncContext.c;
  /** Its `'close'` event was: `ref` holds nothing any more. */
  over(port: object): void;
  /** Its first `'message'` listener came, or its last one left: as Node, `ref()` or `unref()`. */
  hears(port: object, on: boolean): void;
  /** `ref`/`unref` work on a port that came by `adopt`; returns its release for good. */
  own(port: MessagePort): () => void;
}

interface Inbox {
  readonly reader: PortLogReader;
  /** `'message'` events this port received since the log exists. */
  delivered: number;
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

interface PortState {
  /** `on`'s listeners, and `addEventListener`'s of `'message'` and `'close'`: one list, as in Node. */
  readonly added: Added[];
  /** Messages that arrived and no listener or synchronous read has taken yet. */
  readonly held: MessageEvent[];
  /** Turns posted for them. */
  due: number;
  /** Messages that arrived. */
  arrived: number;
  /** `start()` with no listener: what arrives is lost, as in Node. */
  flowing: boolean;
  /** The kept end of such a pair: its last message. */
  kept: string | null;
  inbox: Inbox | null;
  /** In the thread: what its kept end's `close()` looks like, and what it does. */
  end: { readonly closed: string; release(): void } | null;
}

export interface MessagePortSync {
  /** The kept end of a pair whose other end moves into a thread, which writes the log. */
  keep(port: MessagePort, link: PortLink): void;
  /** In that thread: the moved end. */
  adopt(port: MessagePort, link: PortLink, codec: PortMessageCodec): void;
  /** `null`: nothing unread. */
  receive(port: MessagePort): { readonly bytes: Uint8Array } | { readonly value: unknown } | null;
  /** A port `adopt` took. */
  outbox(port: object): Outbox | undefined;
  /** Before a transfer of `port`; `true` = `moved` wants to know that it happened. */
  leaving(port: object): boolean;
  moved(port: object): void;
  /** Node closes the object a port moved from. */
  left(port: object): void;
  /** `on` listens to its `'close'`: its other end, moved, could not tell it. */
  hearsClose(port: object): boolean;
  /** Before `port.close(callback)` takes effect. */
  closing(port: object, callback: unknown): void;
  /** After it. */
  closed(port: object): void;
  /** Returns what drops the `'close'` events on their way since: the program that waits for them ended. */
  capture(): () => void;
}

// A program may replace the global one (vitest's jsdom does).
const { MessageEvent } = globalThis;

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
  const { addEventListener, removeEventListener, dispatchEvent, start, postMessage } =
    Port.prototype;
  const onmessage = Object.getOwnPropertyDescriptor(Port.prototype, 'onmessage') as {
    get(this: MessagePort): unknown;
    set(this: MessagePort, value: unknown): void;
  };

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
      kept: null,
      inbox: null,
      end: null,
    };
    state = created;
    // Added before every other listener, so called first (a port has no capture phase). Two or more hear
    // the message from `give`: the browser runs ticks and promise jobs between them, Node after the last.
    // One alone (each port of rifty's own) hears the browser's event.
    const arrive = (event: Event): void => {
      const { inbox, end } = created;
      if (!event.isTrusted) return; // the program's own, or a held one's turn
      const over = end !== null && (event as MessageEvent).data === end.closed;
      if (inbox !== null && !over) inbox.delivered += 1;
      const read = inbox !== null && inbox.delivered <= inbox.reader.taken; // synchronously already
      if (over || read) {
        event.stopImmediatePropagation();
        if (over) end.release();
        return;
      }
      inbox?.reader.skip();
      created.arrived += 1;
      const hear = listeners(port, created);
      if (hear === 0 && created.flowing) return;
      const next = () => give(port, created);
      const first = created.held.push(event as MessageEvent) === 1;
      const waits = hear === 0 || !first || turnMustWait(next);
      if (!waits && hear === 1) {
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
    if (held !== undefined && heard)
      dispatchEvent.call(
        port,
        new NativeMessageEvent('message', { data: held.data, ports: [...held.ports] }),
      );
  };

  const hearsClose = (port: object, web: boolean): boolean =>
    states.get(port)?.added.some((one) => one.type === 'close' && (web || !one.web)) === true;

  /**
   * Node tells both ends of a closed pair, each once it has its messages. The browser tells neither:
   * what the other end posted is counted.
   */
  const end = (port: MessagePort): void => {
    if (told.has(port)) return;
    const pair = realm.whole(port);
    if (pair !== undefined && !realm.detached(port)) {
      if (!told.has(pair.peer.port)) return; // it will ask
      const state = states.get(port);
      // It asks again when somebody listens.
      if ((state?.arrived ?? 0) < pair.peer.posted || state?.held.length) return;
    }
    told.add(port);
    realm.over(port);
    dispatchEvent.call(port, new NativeEvent('close'));
    states.delete(port);
    if (pair) endSoon(pair.peer.port, false);
  };
  /**
   * What the other end posted here is on its way to this one's listener. One the program kept from
   * `arrive` (a listener it added past this module stopped it) never comes, and Node ends all the same.
   */
  const awaiting = (port: MessagePort): (() => boolean) => {
    let turns = 0;
    let arrived = 0;
    return () => {
      const pair = realm.whole(port);
      const state = states.get(port);
      if (!pair || !state || realm.detached(port)) return false;
      const heard = listened(port, state);
      const holds = heard && state.held.length > 0;
      if (!holds && !((heard || state.flowing) && state.arrived < pair.peer.posted)) return false;
      if (state.arrived > arrived || holds) turns = 0;
      arrived = state.arrived;
      turns += 1;
      if (turns > LOST_AFTER) state.arrived = pair.peer.posted;
      return turns <= LOST_AFTER;
    };
  };
  /** Turns of `endSoon` to come. */
  const ending = new Set<ReturnType<typeof setImmediate>>();
  /**
   * `end`, in a turn of its own, behind what is on its way `to` an end. `holds`: Node's loop waits for
   * the end that was closed, for the other one only while the port is referenced.
   */
  const endSoon = (port: MessagePort, holds: boolean, to = port): void => {
    if (told.has(port)) return;
    const waits = awaiting(to);
    const queue = (): void => {
      const { c } = asyncContext;
      asyncContext.c = realm.frame(port);
      const turn = setImmediate(() => {
        ending.delete(turn);
        if (waits()) queue();
        else end(port);
      });
      ending.add(turn);
      asyncContext.c = c;
      if (!holds) turn.unref();
    };
    queue();
  };
  const endIfClosed = (port: MessagePort): void => {
    if (realm.whole(port)?.closed && !realm.detached(port)) endSoon(port, false);
  };

  /** The messages a stopped port held, each in a task of its own, while somebody listens. */
  const replay = (port: MessagePort, state: PortState): void => {
    const holds = state.end === null; // in a thread its listener holds the port, or was told not to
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
    const native = (event: Event): void => {
      // The listener before it threw, and that was fatal. Not `addEventListener`'s: rifty's own ports
      // work on while the process ends (its children's output).
      if (!web && isActiveProcessExiting()) return;
      if (once) remove(port, type, listener, capture);
      const value = !web && event instanceof NativeMessageEvent ? event.data : event;
      if (typeof listener === 'function') Reflect.apply(listener, port, [value]);
      else listener.handleEvent(value);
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
    if (type === 'close' && !realm.whole(port) && !realm.detached(port))
      throw new NotImplementedError(
        'MessagePort.close-event',
        'the other end is not in this thread, and the browser does not tell that it closed',
      );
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
    keep(port, { log, closed }) {
      const state = stateOf(port);
      state.kept = closed;
      if (log !== null) state.inbox = { reader: new PortLogReader(log), delivered: 0 };
    },
    adopt(port, { log, closed }, codec) {
      stateOf(port).end = { closed, release: realm.own(port) };
      if (log === null) return;
      const writer = new PortLogWriter(log);
      outboxes.set(port, {
        record: (clone) => writer.append(codec.encode(clone)),
        transferList: codec.transferList,
        refusal: codec.refusal,
        end: () => writer.end(),
      });
    },
    outbox: (port) => outboxes.get(port),
    receive(port) {
      const state = states.get(port);
      if (!state?.inbox && realm.detached(port)) return null;
      if (!state?.inbox)
        throw new NotImplementedError(
          RECEIVE,
          "it reads a port whose other end, never posted on before, went into a Worker by the constructor's transferList",
        );
      if (state.held.length > 0) return { value: state.held.shift()?.data };
      // The port has its own copy of what is read here: started, it lets go of it.
      start.call(port);
      const read = state.inbox.reader.take();
      if (read === 'none') return null;
      if (read === 'opaque')
        throw new NotImplementedError(
          `${RECEIVE}.message`,
          'the message holds what bytes cannot carry (a port, shared memory, a platform object); a "message" listener gets it',
        );
      if (read === 'gap')
        throw new NotImplementedError(
          `${RECEIVE}.unread`,
          'over 64 MiB of messages unread, or the other end moved to a third thread; a "message" listener gets them',
        );
      return { bytes: read };
    },
    leaving(port) {
      const state = states.get(port);
      const inbox = state?.inbox;
      if (state?.held.length || (inbox && inbox.delivered < inbox.reader.taken))
        throw new NotImplementedError(
          'MessagePort.transfer.read',
          'messages taken off this port, or held since its last listener left, cannot move with it',
        );
      return Boolean(state?.kept || state?.end);
    },
    moved(port) {
      states.get(port)?.inbox?.reader.close();
      states.delete(port);
      outboxes.get(port)?.end();
      outboxes.delete(port);
    },
    left: (port) => endSoon(port as MessagePort, true),
    hearsClose: (port) => hearsClose(port, false),
    closing(port, callback) {
      if (typeof callback === 'function')
        add(port as MessagePort, 'close', callback as Listener, { once: true }, false);
      const state = states.get(port);
      if (state?.kept && !realm.detached(port)) {
        if (!state.inbox?.reader.closed) postMessage.call(port as MessagePort, state.kept);
        state.inbox?.reader.close();
      }
      outboxes.delete(port);
      // Node closes on a later turn: what is unread can be read until then.
      if (!realm.whole(port)) queueMicrotask(() => states.delete(port));
    },
    closed(port) {
      if (realm.whole(port) || hearsClose(port, true))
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
