/**
 * What a message read by `receiveMessageOnPort` holds beside its bytes (ADR-0653): a port, shared memory. A
 * browser hands those over by the message's event only, which comes once the thread takes events again. Until
 * then a port has a stand-in, a `MessagePort` that keeps what it is asked for and passes it on; a member with
 * shared memory throws by name.
 */

import { NotImplementedError } from '@riftydev/io';
import { runtimeProxy } from '@riftydev/io/internal';
import { LateMember } from '../builtins/v8-serdes/deserializer.ts';
import { ref as keepaliveRef, unref as keepaliveUnref } from './event-loop-keepalive.ts';
import { latePosts } from './message-port-link.ts';
import { cloneLeaving } from './message-port-ref.ts';
import { type LateMessage, type PortMessageCodec, latePorts } from './message-port-sync.ts';

type Method = (this: unknown, ...args: unknown[]) => unknown;
const RECEIVE = 'worker_threads.receiveMessageOnPort';
const Port = globalThis.MessagePort;
const Channel = globalThis.MessageChannel;
const { apply } = Reflect;
const { defineProperty, getOwnPropertyDescriptor } = Object;

/** Returns the port, so that calls chain. */
const CHAINS = new Set(['on', 'once', 'off', 'addListener', 'removeListener']);
/** Kept until the port is there; any other method answers at once, as on a port of no pair. */
const KEPT = new Set([
  ...CHAINS,
  'addEventListener',
  'removeEventListener',
  'start',
  'close',
  'ref',
  'unref',
]);

interface StandIn {
  readonly codec: PortMessageCodec;
  real: MessagePort | null;
  /** What it was asked for, in order. */
  asked: (() => void)[];
  posts: number;
  heard: unknown;
}
const standIns = new WeakMap<object, StandIn>();

let guard: typeof Atomics.wait | null = null;
/** Each keeps what it stands before: the program may have kept or wrapped one. */
const guarded = (native: typeof Atomics.wait): typeof Atomics.wait =>
  ({
    wait(cells: Int32Array, index: number, value: number, timeout?: number) {
      if (latePosts.unsent > 0 && (timeout === undefined || !(timeout < Number.POSITIVE_INFINITY)))
        throw new NotImplementedError(
          `${RECEIVE}.post`,
          'a port it read has a message to send, which goes once the thread returns to its event loop: Atomics.wait would never end',
        );
      return native(cells, index, value, timeout);
    },
  }).wait as typeof Atomics.wait;
let wait = Atomics.wait;
function keepPosts(count: number): void {
  if (latePosts.unsent === 0 && count > 0) {
    wait = Atomics.wait;
    guard = guarded(wait);
    Atomics.wait = guard;
  }
  latePosts.unsent += count;
  if (latePosts.unsent === 0 && guard !== null) {
    if (Atomics.wait === guard) Atomics.wait = wait;
    guard = null;
  }
}

function ask(self: object, late: StandIn, key: string, native: Method, args: unknown[]): unknown {
  const call = (list: unknown[]) => (): void => {
    apply(native, late.real, list);
  };
  if (key === 'postMessage') {
    const transfer = late.codec.transferList(args[1], self);
    let sent: { value: unknown; transfer: unknown[] };
    try {
      sent = cloneLeaving({ value: args[0], transfer }, transfer) as typeof sent;
    } catch (error) {
      throw late.codec.refusal(error);
    }
    late.asked.push(call([sent.value, sent.transfer]));
    late.posts += 1;
    keepPosts(1);
    return undefined;
  }
  if (key === 'hasRef') throw new NotImplementedError(`${RECEIVE}.hasRef`);
  // Refused at once, as in Node: a listener that is none.
  if (!KEPT.has(key) || !['undefined', 'object', 'function'].includes(typeof args[1]))
    return apply(native, self, args);
  late.asked.push(call(args));
  return CHAINS.has(key) ? self : undefined;
}

let wrapped = false;
/** With the first stand-in: no other port pays for them. */
function wrapPorts(): void {
  if (wrapped) return;
  wrapped = true;
  for (const key of Object.getOwnPropertyNames(Port.prototype)) {
    const own = getOwnPropertyDescriptor(Port.prototype, key) as PropertyDescriptor;
    if (key === 'onmessage' || key === 'onmessageerror')
      defineProperty(Port.prototype, key, {
        __proto__: null,
        ...own,
        get: runtimeProxy(own.get as Method, {
          apply(native, self, args) {
            const late = standIns.get(self as object);
            if (late === undefined) return apply(native, self, args);
            return late.real
              ? apply(native, late.real, args)
              : key === 'onmessage'
                ? late.heard
                : null;
          },
        }),
        set: runtimeProxy(own.set as Method, {
          apply(native, self, args) {
            const late = standIns.get(self as object);
            if (late === undefined) return apply(native, self, args);
            if (late.real) return apply(native, late.real, args);
            if (key === 'onmessage') late.heard = args[0] ?? null;
            late.asked.push(() => void apply(native, late.real, args));
          },
        }),
      } as PropertyDescriptor);
    else if (typeof own.value === 'function' && key !== 'constructor')
      defineProperty(Port.prototype, key, {
        __proto__: null,
        ...own,
        value: runtimeProxy(own.value as Method, {
          apply(native, self, args) {
            const late = standIns.get(self as object);
            if (late === undefined) return apply(native, self, args);
            if (late.real === null) return ask(self as object, late, key, native, args);
            const result = apply(native, late.real, args);
            return result === late.real ? self : result;
          },
        }),
      } as PropertyDescriptor);
  }
}

/** The port `port` stands for, itself if for none. */
export function realPort(port: MessagePort): MessagePort {
  const late = standIns.get(port);
  if (late === undefined) return port;
  if (late.real === null)
    throw new NotImplementedError(
      `${RECEIVE}.late`,
      'the port came in a message read synchronously, and is here once the thread returned to its event loop',
    );
  return late.real;
}

class LateMemory extends LateMember {
  readonly #places: {
    readonly target: object;
    readonly key: PropertyKey;
    readonly get: () => unknown;
  }[] = [];
  #here = false;
  #value: unknown;

  put(target: object, key: PropertyKey): void {
    const get = (): unknown => {
      if (this.#here) return this.#value;
      throw new NotImplementedError(
        `${RECEIVE}.memory`,
        `"${String(key)}" holds shared memory, which is here once the thread returned to its event loop`,
      );
    };
    const set = (value: unknown): void => settle(target, key, value);
    this.#places.push({ target, key, get });
    defineProperty(target, key, {
      __proto__: null,
      get,
      set,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }

  refuse(): never {
    throw new NotImplementedError(
      `${RECEIVE}.message`,
      'shared memory in a Map, a Set, an error\'s cause or as the message itself; a "message" listener gets it',
    );
  }

  arrive(value: unknown): void {
    this.#here = true;
    this.#value = value;
    for (const { target, key, get } of this.#places)
      if (getOwnPropertyDescriptor(target, key)?.get === get) settle(target, key, value);
  }
}
/** A plain member from now on. One the program froze keeps its getter, which answers. */
function settle(target: object, key: PropertyKey, value: unknown): void {
  if (getOwnPropertyDescriptor(target, key)?.configurable)
    defineProperty(target, key, {
      __proto__: null,
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
}

/** The ports and the shared memory of one message, by their numbers. */
export class LateValues implements LateMessage {
  readonly #waiting = new Map<number, (value: unknown) => void>();
  constructor(readonly codec: PortMessageCodec) {}

  get any(): boolean {
    return this.#waiting.size > 0;
  }

  hold(): void {
    keepaliveRef('MessagePort');
  }

  port(id: number): MessagePort {
    wrapPorts();
    const port = new Channel().port1;
    const late: StandIn = { codec: this.codec, real: null, asked: [], posts: 0, heard: null };
    standIns.set(port, late);
    latePorts.add(port);
    this.#waiting.set(id, (value) => {
      late.real = value as MessagePort;
      const { asked, posts } = late;
      late.asked = [];
      late.posts = 0;
      keepPosts(-posts);
      for (const run of asked) run();
    });
    return port;
  }

  memory(id: number): LateMember {
    const memory = new LateMemory();
    this.#waiting.set(id, (value) => memory.arrive(value));
    return memory;
  }

  arrive(late: readonly unknown[]): void {
    keepaliveUnref('MessagePort');
    for (const [id, came] of this.#waiting) came(late[id]);
  }
}
