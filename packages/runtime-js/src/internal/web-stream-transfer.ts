import { primordials as P, ownTarget } from '@riftydev/io';
import { browserWebStreams } from '@riftydev/io/internal/web-streams';
import { inFlightIo, markIoWait } from '../builtins/fs-io-submitted.ts';
import {
  readActiveNodeProcess,
  sameRealmCallbacks,
} from '../builtins/process-bootstrap-identity.ts';
import { isNodeProcessExiting } from '../builtins/process-lifecycle-events.ts';
import { currentTimerBoundary } from '../builtins/timers.ts';
import {
  assertCloneable,
  isGuestStream,
  markGuestStream,
  registerStreamTransfer,
} from './clone-marks.ts';
import { DOMException } from './dom-exception.ts';
import { ref, unref } from './event-loop-keepalive.ts';
import { messagePortOwner } from './message-port-ref.ts';

const kTransfer = Symbol('messaging_transfer_symbol');
const kTransferList = Symbol('messaging_transfer_list_symbol');
const kDeserialize = Symbol('messaging_deserialize_symbol');
const Channel = globalThis.MessageChannel;
// A program may replace the global one (vitest's jsdom does).
const { add, has, delete: remove } = Set.prototype;
const clone = globalThis.structuredClone;
const {
  defineProperty,
  getOwnPropertyDescriptor,
  defineProperties,
  getOwnPropertyDescriptors,
  setPrototypeOf,
  getPrototypeOf,
} = Object;
const marker = 'rifty.webstreams.transfer.v1';
let load: ReturnType<typeof browserWebStreams> | undefined;
// Node references the receiving end on first read/write. Charge its process
// until close, remote error or process exit, including same-realm children.
function own(port: MessagePort, owner = sameRealmCallbacks()) {
  const process = readActiveNodeProcess();
  const invocation = currentTimerBoundary();
  const pending = inFlightIo(owner);
  const nativeClose = port.close.bind(port);
  function release() {
    if (!P.ReflectApply(remove, pending, [close])) return;
    if (owner) owner.wake();
    else unref();
  }
  function close() {
    release();
    nativeClose();
  }
  markIoWait(close);
  Object.assign(port, {
    ref() {
      // The first pull can run in a microtask after process.exit cleaned up.
      if (owner ? owner.retired() : invocation?.retired || isNodeProcessExiting(process))
        return close();
      if (P.ReflectApply(has, pending, [close])) return;
      P.ReflectApply(add, pending, [close]);
      if (!owner) ref();
    },
    unref: release,
    close,
  });
  // Blink never reports peer close. Node's writable sink leaves the port
  // open after its peer's terminal error, even after the writer rejects.
  ownTarget(port).addEventListener('message', ({ data }) => {
    if (data.type === 'error') release();
  });
}
export function installWebStreams(module: Record<string, unknown>) {
  if (load) return;
  load = browserWebStreams({
    DOMException,
    kTransfer,
    kTransferList,
    kDeserialize,
    kClone: Symbol('messaging_clone_symbol'),
    structuredClone: clone,
    markTransferMode(value: object, _clone: boolean, transfer: boolean) {
      if (transfer) markGuestStream(value);
    },
    MessageChannel: class extends Channel {
      constructor() {
        super();
        own(this.port1);
      }
    },
  });
  registerStreamTransfer({ send: sendStreams, receive: receiveStreams });
  const classes = load('stream/web');
  for (const [name, value] of Object.entries(classes)) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    Object.defineProperty(module, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  }
  const descriptor = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data')!;
  const read = descriptor.get!;
  const cache = new P.SafeWeakMap<object, unknown>();
  Object.defineProperty(MessageEvent.prototype, 'data', {
    ...descriptor,
    get() {
      if (cache.has(this)) return cache.get(this);
      const data = Reflect.apply(read, this, []);
      const result = receiveStreams(data, this.target);
      if (data !== result) cache.set(this, result);
      return result;
    },
  });
}
interface RecordData {
  data: { port?: MessagePort };
  deserializeInfo: string;
}
interface Movable {
  [kTransferList](): Transferable[];
  [kTransfer](): RecordData;
  [kDeserialize](data: object): void;
}
type Entry = [Movable, RecordData];
interface Packet {
  [marker]: Entry[];
  value: unknown;
}

// The native serializer preserves identity, cycles, Maps and accessor order.
// Include the same object in the table and the value, then hydrate it in place.
export function sendStreams<T>(
  value: unknown,
  transfer: readonly Transferable[],
  send: (value: unknown, list: readonly Transferable[]) => T,
): T {
  const sources: Movable[] = [];
  const moved: Transferable[] = [];
  const seen = new Set();
  function move(item: Transferable) {
    if (!isGuestStream(item)) {
      moved.push(item);
      return;
    }
    if (seen.has(item)) throw new DOMException('The transfer list is invalid.', 'DataCloneError');
    seen.add(item);
    const stream = item as unknown as Movable;
    sources.push(stream);
  }
  for (const item of transfer) move(item);
  // Node visits explicit entries before appending implicit transfer lists.
  for (const source of sources) for (const member of source[kTransferList]()) move(member);
  // A transform implicitly transfers both ends, including aliases in the message.
  assertCloneable(value, sources);
  // V8 serializes the message before invoking Node's transfer hooks.
  // A rejected message or duplicate transfer must leave its streams unlocked.
  const packet = {
    value,
    get [marker]() {
      return sources.map((stream) => [stream, stream[kTransfer]()]);
    },
  };
  // Node serializes only the transfer record. Internal streams (including
  // TransformStream's two sides) have an enumerable constructor function.
  const hidden = new Map<Movable, PropertyDescriptor>();
  try {
    for (const source of sources) {
      const d = getOwnPropertyDescriptor(source, 'constructor');
      if (d?.enumerable && typeof d.value === 'function') {
        defineProperty(source, 'constructor', { enumerable: false });
        hidden.set(source, d);
      }
    }
    return send(packet, moved);
  } finally {
    for (const [source, d] of hidden) defineProperty(source, 'constructor', d);
  }
}
export function receiveStreams(raw: unknown, target?: EventTarget | null): unknown {
  if (!load || !raw || typeof raw !== 'object' || !Object.hasOwn(raw, marker)) return raw;
  const packet = raw as Packet;
  const entries = packet[marker];
  if (
    !Array.isArray(entries) ||
    !entries.some((entry) => entry?.[1]?.data?.port instanceof MessagePort)
  )
    return raw;
  for (const [stream, { data, deserializeInfo }] of entries) {
    const [id, key] = deserializeInfo.split(':');
    if (
      !id ||
      !key ||
      !/^internal\/webstreams\/(readable|writable|transform)stream$/.test(id) ||
      !/^Transferred(Readable|Writable|Transform)Stream$/.test(key)
    )
      throw new DOMException('Invalid stream', 'DataCloneError');
    const ctor = load(id)[key] as new () => Movable;
    const model = new ctor();
    setPrototypeOf(stream, getPrototypeOf(model));
    const descriptors = getOwnPropertyDescriptors(model);
    defineProperties(stream, descriptors);

    markGuestStream(stream);
    if (data.port) own(data.port, target ? messagePortOwner(target) : sameRealmCallbacks());
    stream[kDeserialize](data);
  }
  return packet.value;
}
