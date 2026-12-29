/** What Node's `tls` stands on besides the module: the asset's bindings, and rifty's `net` (ADR-0739). */
import type { createCryptoBinding } from './host.ts';
import type { NodeCryptoDeps } from './load.ts';
import { UV, createTlsStreams } from './tls-streams.ts';

type Mod = Record<string, unknown>;
type Fn = (...args: unknown[]) => unknown;
type Load = (id: string) => Mod;

export const owner_symbol = Symbol('owner_symbol');
const kTimeout = Symbol('timeout');

/** `node`'s command line, as if nothing was given on it. */
const OPTIONS: Mod = {
  '--network-family-autoselection': true,
  '--network-family-autoselection-attempt-timeout': 250,
};

/** `internal/options`, for `tls`. */
export function tlsOptions(deps: NodeCryptoDeps): Mod {
  let warned = false;
  return {
    getOptionValue: (name: string) =>
      name === '--tls-cipher-list'
        ? (deps.constants as { defaultCipherList: string }).defaultCipherList
        : OPTIONS[name],
    getAllowUnauthorized() {
      // `process.env` here keeps a number a program put there; Node has text.
      const allow = String(deps.env().NODE_TLS_REJECT_UNAUTHORIZED) === '0';
      if (allow && !warned) {
        warned = true;
        deps.emitWarning(
          "Setting the NODE_TLS_REJECT_UNAUTHORIZED environment variable to '0' makes TLS connections " +
            'and HTTPS requests insecure by disabling certificate verification.',
        );
      }
      return allow;
    },
  };
}

export function tlsBindings(deps: NodeCryptoDeps): Record<string, () => Mod> {
  const { gap, builtin, Buffer } = deps;
  const module = (id: string) => () => builtin(id);
  const net = () => builtin('net');
  return {
    diagnostics_channel: module('diagnostics_channel'),
    dns: module('dns'),
    events: module('events'),
    fs: module('fs'),
    timers: module('timers'),
    'rifty/net': net,
    'rifty/timers': () => ({
      kTimeout,
      setUnrefTimeout(run: () => void, ms: number) {
        const timer = (builtin('timers').setTimeout as typeof setTimeout)(run, ms);
        return (timer as unknown as { unref(): object }).unref();
      },
    }),
    'internal/async_hooks': () => ({
      symbols: { async_id_symbol: Symbol('async_id_symbol'), owner_symbol },
      // No async ids.
      newAsyncId: () => 0,
      defaultTriggerAsyncIdScope: (_id: unknown, run: Fn, ...args: unknown[]) => run(...args),
    }),
    'internal/buffer': () => ({
      // `new FastBuffer(arrayBuffer, offset, length)`
      FastBuffer: function FastBuffer(bytes: ArrayBuffer, offset?: number, length?: number) {
        return Buffer.from(bytes, offset, length);
      },
    }),
    'internal/events/abort_listener': module('events'),
    'internal/net': () => {
      const { isIP, isIPv4, isIPv6 } = net();
      return {
        isIP,
        isIPv4,
        isIPv6,
        kReinitializeHandle: Symbol('kReinitializeHandle'),
        kSetKeepAlive: Symbol('kSetKeepAlive'),
        kSetKeepAliveInitialDelay: Symbol('kSetKeepAliveInitialDelay'),
        kSetNoDelay: Symbol('kSetNoDelay'),
        makeSyncWrite: () => gap('net.Socket.fd'),
        normalizedArgsSymbol: Symbol('normalizedArgs'),
      };
    },
    // `PerformanceObserver` takes no `'net'` entries here.
    'internal/perf/observe': () => ({
      hasObserver: () => false,
      startPerf: () => gap('perf_hooks.PerformanceObserver.net'),
      stopPerf: () => gap('perf_hooks.PerformanceObserver.net'),
    }),
    'internal/process/task_queues': () => ({ queueMicrotask: deps.queueMicrotask }),
    'internal/util/debuglog': () => ({ debuglog: deps.debuglog }),
  };
}

/** `internalBinding`, for `tls`. */
export function tlsInternalBindings(
  deps: NodeCryptoDeps,
  binding: ReturnType<typeof createCryptoBinding>,
  symbols: Mod,
  streamBaseState: Int32Array,
): Record<string, () => unknown> {
  let streams: ReturnType<typeof createTlsStreams> | undefined;
  const system = () => {
    streams ??= createTlsStreams(
      (binding.js_stream as { JSStream: never }).JSStream,
      deps.builtin('net').Socket as never,
      owner_symbol,
      deps,
    );
    return streams;
  };
  // `useUserBuffer` keeps the address of a buffer past the call, and here a call has a copy of it.
  const { prototype } = (binding.tls_wrap as { TLSWrap: { prototype: Mod } }).TLSWrap;
  prototype.useUserBuffer = () => deps.gap('net.Socket.onread');
  // `_http_server.js` reads its stream: the parser of `http-parser.wasm` takes no handle of this module's.
  prototype._consumed = true;
  prototype.enableTrace = () => deps.gap('tls.TLSSocket.enableTrace');
  // No certificates of the world's authorities in the file (ADR-0739).
  const refused = () => deps.gap('tls.rootCertificates');
  const crypto = binding.crypto as Mod;
  crypto.getBundledRootCertificates = refused;
  crypto.getSystemCACertificates = refused;
  const store = rootStore(crypto, deps, refused);
  return {
    // `checkServerIdentity` is the one every bundle has, and an address is dialled by rifty's socket.
    cares_wrap: () => ({}),
    js_stream: () => binding.js_stream,
    pipe_wrap: () => system().pipe_wrap,
    // `stream_base.h`: `StreamBaseStateFields`, in order.
    stream_wrap: () => ({
      WriteWrap: class WriteWrap {},
      ShutdownWrap: class ShutdownWrap {},
      kReadBytesOrError: 0,
      kArrayBufferOffset: 1,
      kBytesWritten: 2,
      kLastWriteWasAsync: 3,
      streamBaseState,
    }),
    symbols: () => symbols,
    tcp_wrap: () => system().tcp_wrap,
    /** Not Node's: `createTls` asks it. */
    meet: () => system().meet,
    /** Nor this. */
    store: () => store,
    tls_wrap: () => binding.tls_wrap,
    types: () => deps.types,
    uv: () => ({
      ...Object.fromEntries(Object.entries(UV).map(([code, [errno]]) => [`UV_${code}`, errno])),
      getErrorMap: () =>
        new Map(Object.entries(UV).map(([code, [errno, message]]) => [errno, [code, message]])),
    }),
  };
}

/**
 * The certificates `setDefaultCACertificates` gave. Node has them by process and OpenSSL's store here is
 * the realm's, so a program's own are put there as a context of it asks.
 */
function rootStore(crypto: Mod, deps: NodeCryptoDeps, refused: () => never) {
  const { resetRootCertStore, getUserRootCertificates } = crypto as Record<string, Fn>;
  const given = new WeakMap<object, { certs: unknown[]; list?: unknown }>();
  let held: unknown[] | undefined;
  const hold = () => {
    const own = given.get(deps.process());
    if (own?.certs !== held) resetRootCertStore?.(own?.certs ?? []);
    held = own?.certs;
    return own;
  };
  crypto.resetRootCertStore = (list: unknown[]) => {
    const certs = [...list];
    resetRootCertStore?.(certs);
    held = certs;
    given.set(deps.process(), { certs });
  };
  const context = (crypto.SecureContext as { prototype: Record<string, Fn> }).prototype;
  const { addRootCerts } = context;
  context.addRootCerts = function (this: unknown) {
    hold();
    return Reflect.apply(addRootCerts as Fn, this, []);
  };
  return {
    /** Another program begins in this realm. */
    forget: () => given.delete(deps.process()),
    certificates(): unknown {
      const own = hold() ?? refused();
      own.list ??= Object.freeze(getUserRootCertificates?.());
      return own.list;
    },
  };
}

/** Node's `tls`, its sockets `net.Socket`s of the program's `net`; for each program of the realm. */
export function createTls(
  load: Load,
  deps: NodeCryptoDeps,
  meet: (socket: never) => void,
  store: ReturnType<typeof rootStore>,
): Mod {
  store.forget();
  // Node's words for a file it could not read, printed as the process starts.
  const { NODE_EXTRA_CA_CERTS: extra } = deps.env();
  if (extra)
    deps.emitWarning(
      `Ignoring extra certs from \`${extra}\`, load failed: rifty does not read them; give \`ca\``,
    );
  joined ??= join(load, deps, meet, store);
  return joined;
}
let joined: Mod | undefined;

function join(
  load: Load,
  deps: NodeCryptoDeps,
  meet: (socket: never) => void,
  store: ReturnType<typeof rootStore>,
): Mod {
  const Mine = load('net').Socket as { prototype: object };
  const Theirs = deps.builtin('net').Socket as new () => object;
  const [mine, theirs] = [Mine.prototype, Theirs.prototype];
  // One a program opened is read by its handle, as Node's.
  Object.defineProperty(Mine, Symbol.hasInstance, {
    // A class made of it, `TLSSocket`, inherits this.
    value(value: unknown) {
      if (this !== Mine) return Function.prototype[Symbol.hasInstance].call(this, value);
      if (!(value instanceof Theirs)) return false;
      if (!Object.prototype.isPrototypeOf.call(mine, value)) meet(value as never);
      return true;
    },
  });
  const { prototype: duplex } = deps.builtin('stream').Duplex as { prototype: object };
  const inherited = (name: PropertyKey) => {
    for (let level = duplex; level; level = Object.getPrototypeOf(level)) {
      const found = Object.getOwnPropertyDescriptor(level, name);
      if (found) return found;
    }
  };
  // What the program's class overrides of a `Duplex`, or has besides, works on its own bytes alone.
  for (let level = theirs; level !== duplex; level = Object.getPrototypeOf(level))
    for (const name of Reflect.ownKeys(level)) {
      if (Object.hasOwn(mine, name)) continue;
      const nothing = { value: undefined, writable: true, configurable: true };
      Object.defineProperty(mine, name, inherited(name) ?? nothing);
    }
  // Reached by the program's `net.Socket.prototype.connect`, whoever's that is.
  const { connect } = mine as { connect?: unknown };
  Reflect.deleteProperty(mine, 'connect');
  Object.defineProperty(mine, deps.kConnect, { value: connect });
  Object.setPrototypeOf(mine, theirs);
  const tls = load('tls');
  const { getCACertificates: ofType } = tls as { getCACertificates: Fn };
  tls.getCACertificates = function getCACertificates(type: unknown = 'default') {
    return type === 'default' ? store.certificates() : Reflect.apply(ofType, tls, [type]);
  };
  return tls;
}
