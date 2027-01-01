/**
 * `net.BlockList`, `net.SocketAddress` and `node:dgram`: Node v24.16.0's own `lib/dgram.js` and
 * `lib/internal/{blocklist,dgram,socketaddress}.js` over `block-list.ts` and `udp.ts`. This file, what is
 * beside it and Node's are `node-sockets.js` (`tools/publishing/generate-node-sockets.mjs`); `index.ts`
 * reads it.
 */
import {
  Buffer,
  NotImplementedError,
  loadBuiltin,
  markTransferMode,
  nodeEventsShared,
  nodeInternals,
  primordials,
} from '@riftydev/io';
import { isIP } from '@riftydev/io/internal';
import { markAsUncloneable } from '../../internal/clone-marks.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { URLConstructor } from '../../internal/posix-file-url.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { deprecate, inspect, promisify } from '../util.ts';
import { AF_INET, AF_INET6, AddressHandle, BlockListHandle } from './block-list.ts';
import createNodeSockets from './generated/lib-sockets.js';
import { lookupService, promises, resolveRecords, reverse, validatePort } from './name-service.ts';
import {
  ErrnoException,
  REFUSED,
  type SystemError,
  type UvContext,
  refusal,
} from './system-error.ts';
import {
  SendWrap,
  UDP,
  closeSockets,
  nextTick,
  openSockets,
  owner_symbol,
  programsOwn,
  udpOf,
} from './udp.ts';

type ErrorClass = new (...args: unknown[]) => Error;
const {
  Error: HostError,
  RangeError: HostRangeError,
  Symbol: HostSymbol,
  TypeError: HostTypeError,
} = primordials as unknown as Record<'Error' | 'RangeError' | 'TypeError', ErrorConstructor> & {
  Symbol: SymbolConstructor;
};
const errors = nodeInternals('internal/errors') as unknown as {
  codes: Record<string, ErrorClass>;
};
const ERR_INVALID_ARG_TYPE = errors.codes.ERR_INVALID_ARG_TYPE as ErrorClass;

/** Node's own; an errno of `REFUSED` is the gap itself. */
function ExceptionWithHostPort(errno: number, syscall: string, address: string, port: number) {
  if (errno === REFUSED) return refusal(syscall);
  const at = port > 0 ? `${address}:${port}` : address;
  const error = ErrnoException(errno, syscall, at);
  error.address = address;
  if (port) error.port = port;
  return error;
}
/** Called with `new`: a `SystemError`, as io's one of them is. */
function BufferSizeError(context: UvContext) {
  const error = new (errors.codes.ERR_SYSTEM_ERROR as ErrorClass)(context) as SystemError;
  error.code = 'ERR_SOCKET_BUFFER_SIZE';
  error.message = `Could not get or set buffer size: ${context.syscall} returned ${context.code} (${context.message})`;
  return error;
}
const text = (message: string) => () => message;
/** Of Node's `lib/internal/errors.js`, which io's set does not carry. */
const codes = {
  ERR_BUFFER_OUT_OF_BOUNDS: nodeError(
    HostRangeError,
    'ERR_BUFFER_OUT_OF_BOUNDS',
    (_, name: string) => `"${name}" is outside of buffer bounds`,
  ),
  ERR_IP_BLOCKED: nodeError(
    HostError,
    'ERR_IP_BLOCKED',
    (_, ip: string) => `IP(${ip}) is blocked by net.BlockList`,
  ),
  ERR_SOCKET_ALREADY_BOUND: nodeError(
    HostError,
    'ERR_SOCKET_ALREADY_BOUND',
    text('Socket is already bound'),
  ),
  ERR_SOCKET_BAD_BUFFER_SIZE: nodeError(
    HostTypeError,
    'ERR_SOCKET_BAD_BUFFER_SIZE',
    text('Buffer size must be a positive integer'),
  ),
  ERR_SOCKET_BAD_TYPE: nodeError(
    HostTypeError,
    'ERR_SOCKET_BAD_TYPE',
    text('Bad socket type specified. Valid types are: udp4, udp6'),
  ),
  ERR_SOCKET_BUFFER_SIZE: BufferSizeError,
  ERR_SOCKET_DGRAM_IS_CONNECTED: nodeError(
    HostError,
    'ERR_SOCKET_DGRAM_IS_CONNECTED',
    text('Already connected'),
  ),
  ERR_SOCKET_DGRAM_NOT_CONNECTED: nodeError(
    HostError,
    'ERR_SOCKET_DGRAM_NOT_CONNECTED',
    text('Not connected'),
  ),
  ERR_SOCKET_DGRAM_NOT_RUNNING: nodeError(
    HostError,
    'ERR_SOCKET_DGRAM_NOT_RUNNING',
    text('Not running'),
  ),
};

const MODULES: Readonly<Record<string, unknown>> = {
  buffer: { Buffer },
  // Node's way round a socket's own `bind`: the program's (`exclusive` is the one before a first `send`).
  cluster: {
    isWorker: true,
    _getServer: (_: unknown, __: unknown, bound: (errno: number) => void) => bound(REFUSED),
  },
  events: nodeEventsShared('events'),
  'internal/async_hooks': {
    defaultTriggerAsyncIdScope: (
      _id: number,
      run: (...args: unknown[]) => unknown,
      ...args: unknown[]
    ) => run(...args),
    symbols: { async_id_symbol: HostSymbol('async_id_symbol'), owner_symbol },
  },
  'internal/buffer': { FastBuffer: primordials.Uint8Array },
  'internal/errors': {
    ErrnoException,
    ExceptionWithHostPort,
    codes: { ...errors.codes, ...codes },
  },
  'internal/events/abort_listener': nodeEventsShared('internal/events/abort_listener'),
  'internal/net': { isIP },
  'internal/url': { URLParse: (text: string) => new URLConstructor(text) },
  'internal/util': {
    customInspectSymbol: (primordials.SymbolFor as SymbolConstructor['for'])(
      'nodejs.util.inspect.custom',
    ),
    deprecate,
    // Of `bind({ fd })`: no descriptor here is a UDP socket's.
    guessHandleType() {
      throw refusal('bind');
    },
    kEmptyObject: primordials.ObjectFreeze({ __proto__: null }),
    promisify,
  },
  'internal/util/inspect': { inspect },
  'internal/util/types': { isArrayBufferView: primordials.ArrayBufferIsView },
  'internal/validators': {
    ...nodeInternals('internal/validators'),
    isInt32: (value: number) => value === (value | 0),
    validatePort,
  },
  'internal/worker/js_transferable': {
    // Unmarked, a clone of an instance is `{}`; Node's shares its rules with the other thread. The browser
    // hosts read the first mark, the isolate's `structuredClone` the second.
    markTransferMode(value: object): void {
      markAsUncloneable(value);
      markTransferMode(value);
    },
    kClone: HostSymbol('messaging_clone_symbol'),
    kDeserialize: HostSymbol('messaging_deserialize_symbol'),
  },
};
const UDP_WRAP = { constants: { UV_UDP_IPV6ONLY: 1, UV_UDP_REUSEPORT: 8 }, SendWrap, UDP };
const BINDINGS: Readonly<Record<string, unknown>> = {
  block_list: { BlockList: BlockListHandle, SocketAddress: AddressHandle, AF_INET, AF_INET6 },
  constants: { os: { UV_UDP_REUSEADDR: 4 } },
  symbols: { owner_symbol },
  udp_wrap: UDP_WRAP,
  uv: { UV_EINVAL: -22 },
};

const node = createNodeSockets(
  primordials,
  (id) => MODULES[id] ?? loadBuiltin(id),
  (id) => BINDINGS[id],
  { nextTick },
);

/** `send` and `connect` bind with `({ port: 0, exclusive: true }, null)`. */
function isImplicit(options: unknown): boolean {
  if (typeof options !== 'object' || options === null) return false;
  const { port, exclusive } = options as Record<string, unknown>;
  return port === 0 && exclusive === true && primordials.ObjectKeys(options).length === 2;
}

/** The socket whose `send` or `connect` runs: the `bind` it makes is not the program's. */
let sending: object | undefined;
function binding(method: unknown, socket: object, args: IArguments): unknown {
  const outer = sending;
  sending = socket;
  try {
    return primordials.ReflectApply(method as () => unknown, socket, args);
  } finally {
    sending = outer;
  }
}

export const nodeSockets = {
  BlockList: node.BlockList,
  SocketAddress: node.SocketAddress,
  /**
   * `node:dgram`, made as it is first loaded. A same-realm child's is Node's file run anew: its sockets,
   * their callbacks and their `dns` are the child's whatever process is active (after an await, B10).
   */
  dgram(child?: { process: object; load(id: string): unknown }) {
    const owner = child && sameRealmCallbacks(child.process);
    const dgram = (
      child
        ? createNodeSockets(
            primordials,
            (id) => MODULES[id] ?? child.load(id),
            (id) => (id === 'udp_wrap' ? { ...UDP_WRAP, UDP: udpOf(owner) } : BINDINGS[id]),
            child.process,
            {
              'internal/blocklist': { BlockList: node.BlockList },
              'internal/socketaddress': { SocketAddress: node.SocketAddress },
            },
          )
        : node
    ).dgram();
    const prototype = dgram.Socket.prototype as typeof dgram.Socket.prototype &
      Record<'send' | 'connect', unknown>;
    const { bind, send, connect } = prototype;
    // Node's own lengths: 6 and 3.
    prototype.send = function (
      this: object,
      _buffer: unknown,
      _offset: unknown,
      _length: unknown,
      _port: unknown,
      _address: unknown,
      _callback: unknown,
    ) {
      // biome-ignore lint/style/noArguments: Node's `send` reads its arguments by count.
      return binding(send, this, arguments);
    };
    prototype.connect = function (
      this: object,
      _port: unknown,
      _address: unknown,
      _callback: unknown,
    ) {
      // biome-ignore lint/style/noArguments: Node's `connect` reads its arguments by count.
      return binding(connect, this, arguments);
    };
    prototype.bind = function (this: object, port: unknown, address: unknown) {
      // biome-ignore lint/style/noArguments: Node's `bind` takes its last argument for the callback.
      const args = arguments as unknown as unknown[];
      const pending = programsOwn.has(this);
      if (sending === this && address === null && isImplicit(port)) programsOwn.delete(this);
      else programsOwn.add(this);
      // Never called, and with one Node itself hears the `'error'` no one listens for.
      if (typeof args[args.length - 1] === 'function') args.length--;
      try {
        return primordials.ReflectApply(bind, this, args);
      } catch (error) {
        // Too late: the one under way stays as it was asked for.
        if (pending) programsOwn.add(this);
        else programsOwn.delete(this);
        throw error;
      }
    };
    return {
      ...dgram,
      _createSocketHandle() {
        throw new NotImplementedError('dgram._createSocketHandle');
      },
    };
  },
  openSockets,
  closeSockets,
  lookupService,
  reverse,
  resolveRecords,
  promises,
  /** `net.js`, `connect` and `createServer`: what a wrong `blockList` hears. */
  checkBlockList(value: unknown): void {
    if (!node.BlockList.isBlockList(value))
      throw new ERR_INVALID_ARG_TYPE('options.blockList', 'net.BlockList', value);
  },
};
