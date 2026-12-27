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
  nodeEventsShared,
  nodeInternals,
  primordials,
} from '@riftydev/io';
import { markAsUncloneable } from '../../internal/clone-marks.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { URLConstructor } from '../../internal/posix-file-url.ts';
import { deprecate, inspect, promisify } from '../util.ts';
import { AF_INET, AF_INET6, AddressHandle, BlockListHandle } from './block-list.ts';
import createNodeSockets from './generated/lib-sockets.js';
import { isIP, lookupService, promises, reverse, validatePort } from './name-service.ts';
import { ErrnoException, REFUSED, refusal } from './system-error.ts';
import { SendWrap, UDP, nextTick } from './udp.ts';

type ErrorClass = new (...args: unknown[]) => Error;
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
const owner_symbol = Symbol('owner_symbol');
const text = (message: string) => () => message;
/** Of Node's `lib/internal/errors.js`, which io's set does not carry. */
const codes = {
  ERR_BUFFER_OUT_OF_BOUNDS: nodeError(
    RangeError as ErrorConstructor,
    'ERR_BUFFER_OUT_OF_BOUNDS',
    (_, name: string) => `"${name}" is outside of buffer bounds`,
  ),
  ERR_IP_BLOCKED: nodeError(
    Error,
    'ERR_IP_BLOCKED',
    (_, ip: string) => `IP(${ip}) is blocked by net.BlockList`,
  ),
  ERR_SOCKET_ALREADY_BOUND: nodeError(
    Error,
    'ERR_SOCKET_ALREADY_BOUND',
    text('Socket is already bound'),
  ),
  ERR_SOCKET_BAD_BUFFER_SIZE: nodeError(
    TypeError,
    'ERR_SOCKET_BAD_BUFFER_SIZE',
    text('Buffer size must be a positive integer'),
  ),
  ERR_SOCKET_BAD_TYPE: nodeError(
    TypeError,
    'ERR_SOCKET_BAD_TYPE',
    text('Bad socket type specified. Valid types are: udp4, udp6'),
  ),
  ERR_SOCKET_DGRAM_IS_CONNECTED: nodeError(
    Error,
    'ERR_SOCKET_DGRAM_IS_CONNECTED',
    text('Already connected'),
  ),
  ERR_SOCKET_DGRAM_NOT_CONNECTED: nodeError(
    Error,
    'ERR_SOCKET_DGRAM_NOT_CONNECTED',
    text('Not connected'),
  ),
  ERR_SOCKET_DGRAM_NOT_RUNNING: nodeError(
    Error,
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
    symbols: { async_id_symbol: Symbol('async_id_symbol'), owner_symbol },
  },
  'internal/buffer': { FastBuffer: Uint8Array },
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
  // Unmarked, the host clones an instance to `{}`; Node's shares its rules with the other thread.
  'internal/worker/js_transferable': {
    markTransferMode: markAsUncloneable,
    kClone: Symbol('messaging_clone_symbol'),
    kDeserialize: Symbol('messaging_deserialize_symbol'),
  },
};
const BINDINGS: Readonly<Record<string, unknown>> = {
  block_list: { BlockList: BlockListHandle, SocketAddress: AddressHandle, AF_INET, AF_INET6 },
  constants: { os: { UV_UDP_REUSEADDR: 4 } },
  symbols: { owner_symbol },
  udp_wrap: { constants: { UV_UDP_IPV6ONLY: 1, UV_UDP_REUSEPORT: 8 }, SendWrap, UDP },
  uv: { UV_EINVAL: -22 },
};

const node = createNodeSockets(
  primordials,
  (id) => MODULES[id] ?? loadBuiltin(id),
  (id) => BINDINGS[id],
  { nextTick },
);

export const nodeSockets = {
  BlockList: node.BlockList,
  SocketAddress: node.SocketAddress,
  /** `node:dgram`, made as it is first loaded. */
  dgram: () => ({
    ...node.dgram(),
    _createSocketHandle() {
      throw new NotImplementedError('dgram._createSocketHandle');
    },
  }),
  isIP,
  lookupService,
  reverse,
  promises,
  /** `net.js`, `connect` and `createServer`: what a wrong `blockList` hears. */
  checkBlockList(value: unknown): void {
    if (!node.BlockList.isBlockList(value))
      throw new ERR_INVALID_ARG_TYPE('options.blockList', 'net.BlockList', value);
  },
};
