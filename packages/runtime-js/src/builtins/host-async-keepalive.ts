/** Host-I/O keepalive: Blob reads, WebAssembly, crypto, WebSocket and BroadcastChannel.
 * Fetch classes/bodies are JS-owned (ADR-0541); only actual host requests hold refs.
 */

import {
  HOST_BROADCAST_CHANNEL,
  isLoopbackHost,
  loopbackWebSocket,
  realmRecord,
} from '@riftydev/io';
import { type HostWebSocket, type SocketHold, captureHostWebSocket } from '@riftydev/io/internal';
import { assertGuestAlive, atGuestDeath } from '@riftydev/kernel/internal';
import { ref as keepaliveRef, unref as keepaliveUnref } from '../internal/event-loop-keepalive.ts';
import { URLConstructor } from '../internal/posix-file-url.ts';
import {
  type AnyFunction,
  type WebAssemblyHoldTarget,
  hold,
  holdMethod,
  installWebAssemblyHold,
  isObject,
  wrapFunction,
  wrapMethod,
} from './host-async-hold.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';

type Construct = new (...args: unknown[]) => object;

const promiseThen = Promise.prototype.then;
const reflectApply = Reflect.apply;
const reflectConstruct = Reflect.construct;
const { get: weakMapGet, set: weakMapSet } = WeakMap.prototype;
// Realm primordials for host Blob reads (guest patches cannot reach them).
const streamPrototype = typeof ReadableStream === 'function' ? ReadableStream.prototype : undefined;
const readerPrototype =
  typeof ReadableStreamDefaultReader === 'function'
    ? ReadableStreamDefaultReader.prototype
    : undefined;
const nativeGetReader = streamPrototype?.getReader as AnyFunction | undefined;
const nativeStreamCancel = streamPrototype?.cancel as AnyFunction | undefined;
const nativeRead = readerPrototype?.read as AnyFunction | undefined;
const nativeReaderCancel = readerPrototype?.cancel as AnyFunction | undefined;
const BLOB_READS = ['arrayBuffer', 'bytes', 'text'] as const;
const broadcastChannelName =
  typeof BroadcastChannel === 'function'
    ? Object.getOwnPropertyDescriptor(BroadcastChannel.prototype, 'name')?.get
    : undefined;

interface HostAsyncTarget extends WebAssemblyHoldTarget {
  Blob?: typeof Blob;
  ReadableStream?: typeof ReadableStream;
  SubtleCrypto?: typeof SubtleCrypto;
  WebSocket?: typeof WebSocket;
  BroadcastChannel?: typeof BroadcastChannel;
}

/** Proxy a global constructor; `X.prototype.constructor === X` stays true, as in Node. */
function wrapConstructor(
  target: HostAsyncTarget,
  name: 'WebSocket' | 'BroadcastChannel',
  construct: (original: Construct, args: unknown[], newTarget: Construct) => object,
): object | undefined {
  const ctor = target[name] as unknown as Construct | undefined;
  if (typeof ctor !== 'function') return undefined;
  const proxy = wrapFunction(ctor, {
    construct: (original, args, newTarget) => construct(original, args, newTarget as Construct),
  });
  (target as Record<string, unknown>)[name] = proxy;
  const prototype = ctor.prototype as object;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'constructor');
  Object.defineProperty(prototype, 'constructor', { ...descriptor, value: proxy });
  return prototype;
}

/** Brand checks run no Proxy traps or guest accessors. */
function branded(getter: AnyFunction | undefined, value: unknown): boolean {
  if (getter === undefined || !isObject(value)) return false;
  try {
    reflectApply(getter, value, ['']);
    return true;
  } catch {
    return false;
  }
}
/**
 * The one stream a guest sees over host blob data: every native consumer
 * (readers, async iteration, tee, pipes, bodies) works on it unchanged, and
 * only its pull — a pending host read — holds the loop.
 */
function holdReads(
  ReadableStreamCtor: typeof ReadableStream,
  source: ReadableStream<Uint8Array<ArrayBuffer>>,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const owner = sameRealmCallbacks();
  let reader: object | null = null;
  const pull = (controller: ReadableByteStreamController): Promise<void> => {
    reader ??= reflectApply(nativeGetReader as AnyFunction, source, []) as object;
    return reflectApply(
      promiseThen,
      hold(reflectApply(nativeRead as AnyFunction, reader, []), false, owner),
      [
        ({ done, value }: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>) => {
          if (done) {
            controller.close();
            controller.byobRequest?.respond(0);
            return undefined;
          }
          if (value.byteLength === 0) return pull(controller);
          controller.enqueue(value);
          return undefined;
        },
        (error: unknown) => controller.error(error),
      ],
    ) as Promise<void>;
  };
  const stream = new ReadableStreamCtor({
    type: 'bytes',
    pull,
    cancel: (reason) =>
      reader === null
        ? (reflectApply(nativeStreamCancel as AnyFunction, source, [reason]) as Promise<void>)
        : (reflectApply(nativeReaderCancel as AnyFunction, reader, [reason]) as Promise<void>),
  });
  return stream;
}

const wrappedBlobs = new WeakSet<object>();
export function installBlobKeepalive(target: HostAsyncTarget): void {
  const blob = target.Blob?.prototype;
  const ReadableStreamCtor = target.ReadableStream;
  if (blob === undefined || wrappedBlobs.has(blob)) return;
  wrappedBlobs.add(blob);
  // Node's `arrayBuffer` returns a plain %Promise%; its `text`/`bytes` chain through `then`
  // (the guest's species), as the held copy does.
  for (const read of BLOB_READS) holdMethod(blob, read, () => true, read === 'arrayBuffer');
  if (ReadableStreamCtor === undefined) return;
  wrapMethod(blob, 'stream', (original, self, args) => {
    const native = reflectApply(original, self, args) as ReadableStream<Uint8Array<ArrayBuffer>>;
    return holdReads(ReadableStreamCtor, native);
  });
}

/**
 * What a program dead of a signal had open closes: its ports are free. Returns the cancel.
 */
function closeAtDeath(connection: { close(): void }): () => void {
  return atGuestDeath(() => connection.close());
}

/** rifty's own channels (ports, loopback, preview): past the guest's wrapper, not past its death.
 * One opened later is the dead program's: a loopback request needs no timer to send (ADR-0697). */
function hostChannel(Native: typeof BroadcastChannel): typeof BroadcastChannel {
  return class BroadcastChannel extends Native {
    readonly #closed: () => void;
    constructor(name: string) {
      assertGuestAlive();
      super(name);
      this.#closed = closeAtDeath(this);
    }
    override close(): void {
      this.#closed();
      super.close();
    }
  };
}

/**
 * rifty's own sockets (an outside upgrade): not the guest wrapper's hold but each its own `hold`, which
 * its owner turns as Node's socket (`ref`/`unref`, its end); closed at the guest's death, ended at close.
 */
function hostSocket(
  Native: typeof WebSocket,
  listen: typeof EventTarget.prototype.addEventListener,
): HostWebSocket {
  return class WebSocket extends Native {
    readonly hold: SocketHold;
    constructor(url: string, protocols: string[]) {
      assertGuestAlive();
      super(url, protocols);
      let held = true;
      let ended = false;
      const toggle = (to: boolean): void => {
        if (ended || held === to) return;
        held = to;
        if (to) keepaliveRef('TCPSocketWrap');
        else keepaliveUnref('TCPSocketWrap');
      };
      const end = (): void => {
        toggle(false);
        ended = true;
      };
      const closed = atGuestDeath(() => {
        this.close();
        end(); // a server that reads nothing sends no `close`
      });
      this.hold = { ref: () => toggle(true), unref: () => toggle(false), end };
      const gone = (): void => {
        closed();
        end();
      };
      reflectApply(listen, this, ['close', gone, { once: true }]);
      keepaliveRef('TCPSocketWrap');
    }
  };
}

/** By `fetch`'s rule; what is no URL is the class's to refuse. */
function namesProject(url: string): boolean {
  try {
    const asked = new URLConstructor(url);
    return /^(?:ws|http):$/.test(asked.protocol) && isLoopbackHost(asked.hostname);
  } catch {
    return false;
  }
}

/** Sockets of Node's class, with its prototype: the global stays the browser's, its prototype serves both. */
const nodeSockets = new WeakMap<object, object>();

/** Each member goes by whose object it is called on; at start, so what a program took or froze goes so too. */
function serveNodeSockets(prototype: object): void {
  for (const name of Reflect.ownKeys(prototype)) {
    const members = Object.getOwnPropertyDescriptor(prototype, name) as PropertyDescriptor;
    for (const part of ['value', 'get', 'set'] as const) {
      if (name === 'constructor' || typeof members[part] !== 'function') continue;
      members[part] = wrapFunction(members[part] as AnyFunction, {
        apply(browsers, self, args) {
          const own = reflectApply(weakMapGet, nodeSockets, [self]) as object | undefined;
          const member = own && Object.getOwnPropertyDescriptor(own, name)?.[part];
          return reflectApply(member ?? browsers, self, args);
        },
      });
    }
    Object.defineProperty(prototype, name, members);
  }
}

/** `WebSocket.CLOSED`. */
const CLOSED = 3;

function installWebSocketKeepalive(target: HostAsyncTarget): void {
  // No WebSocket, no hold: a realm may install its EventTarget later (the isolate guest).
  if (typeof target.WebSocket !== 'function') return;
  const addEventListener = EventTarget.prototype.addEventListener;
  const removeEventListener = EventTarget.prototype.removeEventListener;
  // A program may put its own `readyState` in front (a subclass's, say).
  const readyState = Object.getOwnPropertyDescriptor(target.WebSocket.prototype, 'readyState')
    ?.get as AnyFunction;
  serveNodeSockets(target.WebSocket.prototype);
  if ((target as object) === globalThis)
    captureHostWebSocket(hostSocket(target.WebSocket, addEventListener));
  wrapConstructor(target, 'WebSocket', (original, args, newTarget) => {
    assertGuestAlive();
    if (args.length) {
      // Undici's order: the options first, whose getter may still change the address, each asked once.
      const init = args[1];
      if (isObject(init) && !(Symbol.iterator in init)) {
        const { protocols, dispatcher, headers } = init as Record<string, unknown>;
        args[1] = { protocols, dispatcher, headers };
      }
      args[0] = `${args[0]}`;
      if (loopbackWebSocket !== undefined && namesProject(args[0] as string)) {
        const native = original as unknown as typeof WebSocket;
        const [socket, members] = loopbackWebSocket(native, args, newTarget as typeof native);
        reflectApply(weakMapSet, nodeSockets, [socket, members]);
        return socket;
      }
    }
    const socket = reflectConstruct(original, args, newTarget) as WebSocket;
    const closed = closeAtDeath(socket);
    // Native listener API: a subclass override must not run before its constructor.
    const release = (): void => {
      // CLOSED, not `isTrusted`: Node's own (undici) are not. A program's `close` of an open one ends nothing.
      if (reflectApply(readyState, socket, []) !== CLOSED) return;
      reflectApply(removeEventListener, socket, ['close', release]);
      closed();
      keepaliveUnref('TCPSocketWrap');
    };
    reflectApply(addEventListener, socket, ['close', release]);
    keepaliveRef('TCPSocketWrap');
    return socket;
  });
}

/**
 * A Node `BroadcastChannel` is ref'd from construction until `close()`;
 * Node's `ref()`/`unref()` (absent natively) toggle the hold and return the channel.
 */
function installBroadcastChannelKeepalive(target: HostAsyncTarget): void {
  // rifty's own channels open the native constructor (`openHostBroadcastChannel`).
  if (
    typeof target.BroadcastChannel === 'function' &&
    !Object.hasOwn(realmRecord, HOST_BROADCAST_CHANNEL)
  ) {
    Object.defineProperty(realmRecord, HOST_BROADCAST_CHANNEL, {
      value: hostChannel(target.BroadcastChannel),
    });
  }
  /** true = holding, false = unref'd; absent after close. */
  const held = new WeakMap<object, boolean>();
  const closed = new WeakMap<object, () => void>();
  const prototype = wrapConstructor(target, 'BroadcastChannel', (original, args, newTarget) => {
    assertGuestAlive();
    const channel = reflectConstruct(original, args, newTarget) as BroadcastChannel;
    held.set(channel, true);
    closed.set(channel, closeAtDeath(channel));
    keepaliveRef('MessagePort');
    return channel;
  });
  if (prototype === undefined) return;
  const toggle = (self: unknown, hold: boolean): unknown => {
    if (!isObject(self) || !branded(broadcastChannelName, self)) {
      const error = new TypeError(
        'Value of "this" must be of type BroadcastChannel',
      ) as TypeError & {
        code: string;
      };
      error.code = 'ERR_INVALID_THIS';
      throw error;
    }
    const state = held.get(self);
    if (state !== undefined && state !== hold) {
      held.set(self, hold);
      if (hold) keepaliveRef('MessagePort');
      else keepaliveUnref('MessagePort');
    }
    return self;
  };
  wrapMethod(prototype, 'close', (original, self, args) => {
    const result = reflectApply(original, self, args);
    if (isObject(self) && held.get(self) === true) keepaliveUnref('MessagePort');
    if (isObject(self)) {
      held.delete(self);
      closed.get(self)?.();
    }
    return result;
  });
  // Node's own class methods: non-enumerable, writable, configurable.
  for (const [name, hold] of [
    ['ref', true],
    ['unref', false],
  ] as const) {
    const method = {
      [name](this: unknown) {
        return toggle(this, hold);
      },
    }[name];
    Object.defineProperty(prototype, name, {
      value: method,
      enumerable: false,
      writable: true,
      configurable: true,
    });
  }
}

/** Install once per child realm, after its fetch globals (`installFetchGlobals`). */
export function installHostAsyncKeepalive(
  target: HostAsyncTarget = globalThis as HostAsyncTarget,
): void {
  installWebAssemblyHold(target);
  installBlobKeepalive(target);
  const always = (): boolean => true;
  const subtle = target.SubtleCrypto?.prototype;
  if (subtle !== undefined) {
    for (const name of Object.getOwnPropertyNames(subtle)) {
      // Node's SubtleCrypto methods are async functions: a plain %Promise%.
      if (name !== 'constructor') holdMethod(subtle, name, always, true);
    }
  }
  installWebSocketKeepalive(target);
  installBroadcastChannelKeepalive(target);
}
