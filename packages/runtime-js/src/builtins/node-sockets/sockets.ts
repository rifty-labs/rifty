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
import { ChannelWrap, QueryReqWrap, strerror } from './name-channel.ts';
import { lookupService, promises, validatePort } from './name-service.ts';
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
/** Node's own, called with `new`: a `code` of c-ares, or a libuv errno. */
function DNSException(code: number | string, syscall: string, hostname?: string): Error {
  const error = (
    typeof code === 'number'
      ? ErrnoException(code, syscall, hostname)
      : new HostError(`${syscall} ${code}${hostname ? ` ${hostname}` : ''}`)
  ) as SystemError;
  if (typeof code === 'string') {
    error.errno = undefined as never;
    error.code = code;
    error.syscall = syscall;
  }
  if (hostname) error.hostname = hostname;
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
  ERR_DNS_SET_SERVERS_FAILED: nodeError(
    HostError,
    'ERR_DNS_SET_SERVERS_FAILED',
    (_, reason: string, servers: unknown) =>
      `c-ares failed to set servers: "${reason}" [${inspect(servers)}]`,
  ),
  ERR_INVALID_IP_ADDRESS: nodeError(
    HostTypeError,
    'ERR_INVALID_IP_ADDRESS',
    (_, address: string) => `Invalid IP address: ${address}`,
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
    DNSException,
    ErrnoException,
    ExceptionWithHostPort,
    codes: { ...errors.codes, ...codes },
  },
  'internal/events/abort_listener': nodeEventsShared('internal/events/abort_listener'),
  'internal/net': { isIP },
  // Read by nothing that is used of them: the order is `dns`'s, no observer hears of it.
  'internal/options': { getOptionValue: () => '' },
  'internal/perf/observe': { hasObserver: () => false },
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
  'internal/v8/startup_snapshot': { namespace: { isBuildingSnapshot: () => false } },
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
const BINDINGS: Readonly<Record<string, unknown>> = {
  block_list: { BlockList: BlockListHandle, SocketAddress: AddressHandle, AF_INET, AF_INET6 },
  cares_wrap: { ChannelWrap, QueryReqWrap, strerror },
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

/** `send` and `connect` bind with `({ port: 0, exclusive: true }, null)`. */
function isImplicit(options: unknown): boolean {
  if (typeof options !== 'object' || options === null) return false;
  const { port, exclusive } = options as Record<string, unknown>;
  return port === 0 && exclusive === true && primordials.ObjectKeys(options).length === 2;
}

type Asked = 'callback' | 'promise';
interface Resolver {
  setServers(servers: unknown): void;
}
type ResolverClass = (new () => Resolver) & { readonly prototype: object };
const classes: Readonly<Record<Asked, ResolverClass>> = node.resolvers;
/** Bound as the module loads: what a program does to a prototype is nothing to them. */
const methods = {
  callback: methodsOf(classes.callback.prototype),
  promise: methodsOf(classes.promise.prototype),
};
function methodsOf(prototype: object): Record<string, unknown> {
  const { getServers } = primordials.ObjectGetPrototypeOf(prototype) as Record<string, unknown>;
  return { __proto__: null, getServers, ...prototype };
}
/** What the functions of `dns` and of `dns.promises` ask: Node binds them to one, `setServers` to another. */
const own = new primordials.SafeWeakMap<object, Record<Asked, Resolver>>();
/** A child in its parent's realm has the parent's `program`. */
const keyOf = (program: object): object => sameRealmCallbacks() ?? program;
const ownOf = (program: object): Record<Asked, Resolver> => {
  const key = keyOf(program);
  let both = own.get(key);
  if (both === undefined) {
    const one = new classes.callback();
    both = { callback: one, promise: one };
    own.set(key, both);
  }
  return both;
};
const resolvers = {
  classes,
  ask(program: object, kind: Asked, name: string, args: readonly unknown[]): unknown {
    return primordials.ReflectApply(methods[kind][name] as never, ownOf(program)[kind], args);
  },
  /** `dns.setServers` is for the promises too. */
  setServers(program: object, kind: Asked, servers: unknown): void {
    const one = new classes[kind]();
    one.setServers(servers);
    own.set(keyOf(program), {
      callback: kind === 'callback' ? one : ownOf(program).callback,
      promise: one,
    });
  },
};

export const nodeSockets = {
  BlockList: node.BlockList,
  SocketAddress: node.SocketAddress,
  /** `node:dgram`, made as it is first loaded. */
  dgram() {
    const dgram = node.dgram();
    const { prototype } = dgram.Socket;
    const { bind } = prototype;
    prototype.bind = function (this: object, port: unknown, address: unknown) {
      // biome-ignore lint/style/noArguments: Node's `bind` takes its last argument for the callback.
      const args = arguments as unknown as unknown[];
      const pending = programsOwn.has(this);
      if (address === null && isImplicit(port)) programsOwn.delete(this);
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
  promises,
  resolvers,
  /** `net.js`, `connect` and `createServer`: what a wrong `blockList` hears. */
  checkBlockList(value: unknown): void {
    if (!node.BlockList.isBlockList(value))
      throw new ERR_INVALID_ARG_TYPE('options.blockList', 'net.BlockList', value);
  },
};
