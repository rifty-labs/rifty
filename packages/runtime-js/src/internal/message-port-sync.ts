/**
 * What Node's `MessagePort` has beyond the browser's, for a sync bridge (synckit, esbuild `*Sync`):
 * `on`/`once`/`off`, and the synchronous read of `receiveMessageOnPort` (ADR-0653). A port moved
 * into a Worker by its constructor's `transferList` posts twice: through the port, and as bytes
 * into a log (`message-port-log.ts`) the kept end reads while its thread cannot take events. Both
 * carry every message in one order, so counts alone tell what was read.
 */

import { NotImplementedError } from '@riftydev/io';
import { PortLogReader, PortLogWriter } from './message-port-log.ts';
import { invalidArgType } from './node-received.ts';

/** ADR-0447's, on every port of the realm. */
type RefPort = MessagePort & { ref(): void; unref(): void };
type Listener = ((value: unknown) => unknown) | { handleEvent(value: unknown): unknown };
/** What a moved port's posts need of `worker_threads`, which not every realm holds. */
export interface PortMessageCodec {
  /** `null` = bytes cannot carry the value. */
  encode(value: unknown): Uint8Array | null;
  /** A clone's refusal in Node's words. */
  refusal(error: unknown): unknown;
}

interface Outbox {
  /** The clone the port is about to post. */
  record(clone: unknown): void;
  refusal(error: unknown): unknown;
  end(): void;
}

/** What `new Worker` sends beside a port it moves. */
export interface PortLink {
  readonly log: SharedArrayBuffer;
  /** The kept end's last message, never shown: it closed. Only the two ends know it. */
  readonly closed: string;
}

/** The realm's bookkeeping of its ports (`message-port-ref.ts`). */
export interface PortRealm {
  /** The port was closed or moved here. */
  detached(port: object): boolean;
  /** `ref`/`unref` work on a port that came by `adopt`; returns its release for good. */
  own(port: MessagePort): () => void;
}

interface Inbox {
  readonly reader: PortLogReader;
  readonly closed: string;
  /** `'message'` events this port received since the log exists. */
  delivered: number;
}

interface PortState {
  /** `on`/`once` listeners by event, each with its native one. */
  readonly listeners: Map<string, Map<Listener, (event: Event) => void>>;
  /** Its last `on('message')` listener left: Node's port stops, a browser's cannot. */
  stopped: boolean;
  /** Messages that arrived since, for the next listener or synchronous read. */
  readonly held: unknown[];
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
  /** Before `port.close()` takes effect. */
  closing(port: object): void;
}

const RECEIVE = 'worker_threads.receiveMessageOnPort';
/** Node's other emitter methods: they answer for `addEventListener` listeners too, unseen here. */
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
  const { addEventListener, removeEventListener, start, postMessage } = Port.prototype;

  const stateOf = (port: MessagePort): PortState => {
    let state = states.get(port);
    if (state !== undefined) return state;
    const created: PortState = {
      listeners: new Map(),
      stopped: false,
      held: [],
      inbox: null,
      end: null,
    };
    state = created;
    // Capture runs first at the target too: before every guest listener.
    const arrive = (event: Event): void => {
      const { inbox, end } = created;
      if (end !== null && (event as MessageEvent).data === end.closed) {
        event.stopImmediatePropagation();
        end.release();
        return;
      }
      if (inbox !== null) {
        inbox.delivered += 1;
        if (inbox.delivered <= inbox.reader.taken) {
          event.stopImmediatePropagation(); // read synchronously already
          return;
        }
        inbox.reader.skip();
      }
      if (created.stopped && port.onmessage === null)
        created.held.push((event as MessageEvent).data);
    };
    addEventListener.call(port, 'message', arrive, { capture: true });
    states.set(port, created);
    return created;
  };

  const release = (port: MessagePort, state: PortState): void => {
    if (!state.stopped || state.held.length === 0) return;
    // The messages a stopped port held, to the listeners `on` added since.
    queueMicrotask(() => {
      while (state.held.length > 0 && !state.stopped) {
        const event = new MessageEvent('message', { data: state.held.shift() });
        for (const native of [...(state.listeners.get('message')?.values() ?? [])]) {
          try {
            native.call(port, event);
          } catch (error) {
            queueMicrotask(() => {
              throw error;
            });
          }
        }
      }
    });
  };

  const add = (port: MessagePort, type: string, listener: Listener, once: boolean): MessagePort => {
    if (listener === undefined || listener === null) return port;
    if (typeof listener !== 'function' && typeof listener !== 'object')
      throw invalidArgType('"listener" argument', 'an instance of EventListener', listener);
    if (type === 'close')
      throw new NotImplementedError('MessagePort.close-event', 'the browser tells no port its end');
    const state = stateOf(port);
    let ofType = state.listeners.get(type);
    if (ofType === undefined) {
      ofType = new Map();
      state.listeners.set(type, ofType);
    }
    if (!ofType.has(listener)) {
      const native = (event: Event): void => {
        if (once) remove(port, type, listener);
        const value = event instanceof MessageEvent ? event.data : event;
        if (typeof listener === 'function') Reflect.apply(listener, port, [value]);
        else listener.handleEvent(value);
      };
      ofType.set(listener, native);
      addEventListener.call(port, type, native);
      // Node's listener holds any port; elsewhere here none does (ADR-0447).
      if (type === 'message' && ofType.size === 1 && state.end !== null) (port as RefPort).ref();
    }
    if (type === 'message') {
      release(port, state);
      state.stopped = false;
      start.call(port);
    }
    return port;
  };

  const remove = (port: MessagePort, type: string, listener: Listener): MessagePort => {
    const state = states.get(port);
    const ofType = state?.listeners.get(type);
    const native = ofType?.get(listener);
    if (state === undefined || ofType === undefined || native === undefined) return port;
    ofType.delete(listener);
    removeEventListener.call(port, type, native);
    if (type === 'message' && ofType.size === 0) {
      state.stopped = true;
      if (state.end !== null) (port as RefPort).unref();
    }
    return port;
  };

  const methods: Record<string, (this: MessagePort, ...args: never[]) => unknown> = {
    on(this: MessagePort, type: string, listener: Listener) {
      return add(this, `${type}`, listener, false);
    },
    addListener(this: MessagePort, type: string, listener: Listener) {
      return add(this, `${type}`, listener, false);
    },
    once(this: MessagePort, type: string, listener: Listener) {
      return add(this, `${type}`, listener, true);
    },
    off(this: MessagePort, type: string, listener: Listener, _options?: unknown) {
      return remove(this, `${type}`, listener);
    },
    removeListener(this: MessagePort, type: string, listener: Listener, _options?: unknown) {
      return remove(this, `${type}`, listener);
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

  return {
    keep(port, { log, closed }) {
      stateOf(port).inbox = { reader: new PortLogReader(log), closed, delivered: 0 };
    },
    adopt(port, { log, closed }, codec) {
      stateOf(port).end = { closed, release: realm.own(port) };
      const writer = new PortLogWriter(log);
      outboxes.set(port, {
        record: (clone) => writer.append(codec.encode(clone)),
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
          "it reads a port whose other end went into a Worker by the constructor's transferList",
        );
      if (state.held.length > 0) return { value: state.held.shift() };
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
      return Boolean(inbox) || outboxes.has(port);
    },
    moved(port) {
      states.get(port)?.inbox?.reader.close();
      states.delete(port);
      outboxes.get(port)?.end();
      outboxes.delete(port);
    },
    closing(port) {
      const inbox = states.get(port)?.inbox;
      if (inbox && !realm.detached(port)) {
        postMessage.call(port as MessagePort, inbox.closed);
        inbox.reader.close();
      }
      outboxes.delete(port);
      // Node closes on a later turn: what is unread can be read until then.
      queueMicrotask(() => states.delete(port));
    },
  };
}
