/**
 * Loud stubs/subsets for network-ish Node builtins. `node:dns` has a localhost
 * lookup subset. Unsupported members throw NotImplementedError rather than
 * silently corrupting behaviour. `node:readline` is Node's own (`./readline.ts`).
 * `node:https` lives in `@riftydev/net/https.ts` (ADR-0181: client request/get
 * over the page fetch; TLS server/socket surface still throws — ADR-0010);
 * `node:zlib` is Node’s deflate family in `./zlib.ts` (ADR-0573).
 */
import {
  NotImplementedError,
  deferTick,
  dnsExports,
  loadBuiltin,
  nodeInternals,
  noteDnsLookup,
  primordials,
} from '@riftydev/io';
import { isIP } from '@riftydev/io/internal';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { kCustomPromisifyArgs } from '../internal/promisify-args.ts';
import { wrapFunction } from './host-async-hold.ts';
import { http2Constants } from './http2-constants.ts';
import { lateFrom } from './node-members/index.ts';
import { nodeSockets } from './node-sockets/index.ts';
import { askPool } from './pool-request.ts';
import { forItsProcess } from './process-bootstrap-identity.ts';
import { publicNodeProcess } from './process-public.ts';
import { deprecate } from './util.ts';

const notImpl = (feature: string) => () => {
  throw new NotImplementedError(feature);
};

const { Promise: HostPromise } = primordials as unknown as { Promise: PromiseConstructor };

type Validate = (value: unknown, name: string, oneOf?: readonly unknown[]) => void;
const validators = () =>
  nodeInternals('internal/validators') as unknown as Record<
    'validateBoolean' | 'validateFunction' | 'validateNumber' | 'validateOneOf' | 'validateString',
    Validate
  >;

type ErrorClasses = Record<
  'ERR_INVALID_ARG_TYPE' | 'ERR_INVALID_ARG_VALUE',
  new (
    ...args: unknown[]
  ) => Error
>;

type Found = { address: string | null; family: number };
interface Asked {
  readonly family: number;
  readonly all: boolean;
}
const FAMILIES = [0, 4, 6];
/** Node's reading of `lookup`'s options (`lib/dns.js`), read by read. `names`: 'IPv4' and 'IPv6' too. */
function lookupOptions(options: unknown, names: boolean): Asked {
  const { validateBoolean, validateNumber, validateOneOf } = validators();
  const { codes } = nodeInternals('internal/errors') as unknown as { codes: ErrorClasses };
  if (typeof options === 'number') {
    validateOneOf(options, 'family', FAMILIES);
    return { family: options, all: false };
  }
  if (options !== undefined && typeof options !== 'object')
    throw new codes.ERR_INVALID_ARG_TYPE('options', ['integer', 'object'], options);
  const given = (options ?? {}) as Record<string, unknown>;
  let family: unknown = 0;
  let all = false;
  if (given.hints != null) {
    validateNumber(given.hints, 'options.hints');
    const hints = (given.hints as number) >>> 0;
    // AI_ADDRCONFIG, AI_ALL, AI_V4MAPPED.
    if ((hints & ~0x38) !== 0) throw new codes.ERR_INVALID_ARG_VALUE('hints', hints);
  }
  if (given.family != null) {
    const named = names ? given.family : undefined;
    if (named === 'IPv4') family = 4;
    else if (named === 'IPv6') family = 6;
    else {
      validateOneOf(given.family, 'options.family', FAMILIES);
      family = given.family;
    }
  }
  if (given.all != null) {
    validateBoolean(given.all, 'options.all');
    all = given.all as boolean;
  }
  if (given.verbatim != null) validateBoolean(given.verbatim, 'options.verbatim');
  if (given.order != null)
    validateOneOf(given.order, 'options.order', ['verbatim', 'ipv4first', 'ipv6first']);
  return { family: family as number, all };
}

/**
 * This machine's name and an address, which is its own answer; any other name nobody here can be asked
 * (Vite's `server.listen()` looks `localhost` up).
 */
function lookupLocal(hostname: string, { family, all }: Asked): Found | Found[] {
  const own = { address: family === 6 ? '::1' : '127.0.0.1', family: family === 6 ? 6 : 4 };
  if (!hostname) return all ? [] : { address: null, family: own.family };
  const found = hostname === 'localhost' ? own : { address: hostname, family: isIP(hostname) };
  if (!found.family) throw new NotImplementedError(`dns.lookup('${hostname}')`);
  return all ? [found] : found;
}

/** Node asks nobody: an address, or no name, which it warns of. */
function asksNobody(hostname: string): boolean {
  if (!hostname)
    deprecate(
      () => {},
      `The provided hostname "${hostname}" is not a valid hostname, and is supported in the dns module solely for compatibility.`,
      'DEP0118',
    )();
  return !hostname || isIP(hostname) !== 0;
}

type DnsLookupCallback = (
  err: Error | null,
  address?: string | null | Found[],
  family?: number,
) => void;

/** `read` with the name and the length of Node's function. */
function asNode<R>(name: string, length: number, read: (...args: unknown[]) => R) {
  return Object.defineProperties(read, { name: { value: name }, length: { value: length } });
}

type Kind = 'callback' | 'promise';
/** Node's `Resolver`, and its functions over one that all of a program's share. */
const resolver = (kind: Kind) =>
  lateFrom(() => ({ Resolver: nodeSockets().resolvers.classes[kind] }), 'Resolver');
const setServers = (kind: Kind) =>
  asNode('defaultResolverSetServers', 1, (servers) =>
    nodeSockets().resolvers.setServers(nodeStartupOptions(), kind, servers),
  );
const asks = (kind: Kind) =>
  Object.fromEntries(
    'getServers resolve resolve4 resolve6 resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt reverse'
      .split(' ')
      .map((name) => {
        const type = /^resolve(.+)/.exec(name)?.[1];
        const query = type ? `query${type === '4' ? 'A' : type === '6' ? 'Aaaa' : type}` : name;
        const length =
          name === 'getServers' ? 0 : name === 'resolve' && kind === 'callback' ? 3 : 2;
        const ask = (...args: unknown[]) =>
          nodeSockets().resolvers.ask(nodeStartupOptions(), kind, name, args);
        return [name, asNode(`bound ${name === 'reverse' ? 'getHostByAddr' : query}`, length, ask)];
      }),
  );
/** A c-ares failure's constant is its error's `code`: `NODATA` → `'ENODATA'`. */
const failures = Object.fromEntries(
  /NODATA.*CANCELLED/
    .exec(dnsExports)![0]
    .split(' ')
    .map((name) => [name, name === 'EOF' ? name : `E${name}`]),
);
/** Read by no lookup: `localhost` has one address here, as where Linux's hosts file names it once, and no order changes that. Of one program: the realm may run another after it. */
let order: { program: object; value: string } | undefined;
const orderOf = () => {
  const program = nodeStartupOptions();
  if (order?.program !== program) order = { program, value: program.dnsResultOrder };
  return order;
};
/** Not in a file of first use (ADR-0640): Vite 8 asks the order at each start. */
const resultOrder = {
  // biome-ignore lint/complexity/useArrowFunction: Node's has a `prototype`.
  getDefaultResultOrder: function () {
    return orderOf().value;
  },
  // biome-ignore lint/complexity/useArrowFunction: Node's has a `prototype`.
  setDefaultResultOrder: function (value: unknown): void {
    validators().validateOneOf(value, 'dnsOrder', ['verbatim', 'ipv4first', 'ipv6first']);
    orderOf().value = value as string;
  },
};

export const dns = {
  lookup(hostname: string, options: unknown, cb: DnsLookupCallback): void {
    if (hostname) validators().validateString(hostname, 'hostname');
    const callback = typeof options === 'function' ? options : cb;
    // Node names what stands in the callback's place.
    const named = cb === undefined && typeof options !== 'object' && typeof options !== 'number';
    validators().validateFunction(named ? options : callback, 'callback');
    const asked = lookupOptions(typeof options === 'function' ? undefined : options, true);
    noteDnsLookup(hostname);
    const answer = (): void => {
      const tell = callback as DnsLookupCallback;
      let found: ReturnType<typeof lookupLocal>;
      try {
        found = lookupLocal(hostname, asked);
      } catch (err) {
        tell(err as Error);
        return;
      }
      if (Array.isArray(found)) tell(null, found);
      else tell(null, found.address, found.family);
    };
    // Node: an address or no name answers on a tick, a name asks the pool.
    if (asksNobody(hostname)) deferTick(forItsProcess(answer));
    else askPool(answer, 'GetAddrInfoReqWrap');
  },
  lookupService: asNode('lookupService', 3, (...args) => nodeSockets().lookupService(...args)),
  ...resolver('callback'),
  ...resultOrder,
  setServers: setServers('callback'),
  ADDRCONFIG: 32,
  ALL: 16,
  V4MAPPED: 8,
  ...failures,
  ...asks('callback'),
  promises: {
    lookup(hostname: string, options?: unknown): Promise<Found | Found[]> {
      if (hostname) validators().validateString(hostname, 'hostname');
      const asked = lookupOptions(options, false);
      return new HostPromise((resolve, reject) => {
        const answer = (): void => {
          try {
            resolve(lookupLocal(hostname, asked));
          } catch (err) {
            reject(err);
          }
        };
        // Node: an address resolves in the call, a name asks the pool.
        if (asksNobody(hostname)) answer();
        else askPool(answer, 'GetAddrInfoReqWrap');
      });
    },
    lookupService: asNode('lookupService', 2, (...args) =>
      nodeSockets().promises.lookupService(...args),
    ),
    ...resolver('promise'),
    ...resultOrder,
    setServers: setServers('promise'),
    ...failures,
    ...asks('promise'),
  },
};

/** `util.promisify`'s names. */
Object.defineProperty(dns.lookup, kCustomPromisifyArgs, { value: ['address', 'family'] });
Object.defineProperty(dns.lookupService, kCustomPromisifyArgs, { value: ['hostname', 'service'] });

/** As shipped: a child gets nothing of what the program does to its own. */
const shipped = { ...dns, promises: { ...dns.promises } };

/** A same-realm child's `dns`: `run` calls each function as the child, from a promise's continuation too. */
export function childDnsModule(run: <T>(call: () => T) => T): typeof dns {
  // `dns` and `dns.promises` have some functions in common.
  const own = new Map<unknown, unknown>();
  const bound = <T extends object>(module: T): T =>
    Object.fromEntries(
      Object.entries(module).map(([name, value]) => {
        if (typeof value === 'function' && !own.has(value))
          own.set(
            value,
            wrapFunction(value as () => unknown, {
              apply: (target, self, args) => run(() => Reflect.apply(target, self, args)),
              // A `Resolver` asks for the process that made it.
              construct: (target, args, made) => run(() => Reflect.construct(target, args, made)),
            }),
          );
        return [name, own.get(value) ?? value];
      }),
    ) as T;
  return bound({ ...shipped, promises: bound(shipped.promises) });
}

// `node:http2`: HTTP/2 multiplexes frames over one raw TCP/TLS connection, but
// the browser/WASI realm has no raw socket API (rifty's `node:http` runs over the
// page<->SW port registry; `node:tls`/raw `node:net` connect already loud-throw),
// so a real HTTP/2 server/session is a capability ceiling, like `tls`.
//
// The surface must still RESOLVE: `fastify/lib/server.js` does top-level
// `const http2 = require('node:http2')` UNCONDITIONALLY and only calls
// `createServer`/`createSecureServer` later, when configured `http2: true`.
// opencode boots HTTP/1 so that branch is never taken, but the import must
// succeed for the static graph; server/session creation throws if HTTP/2 is
// actually used. Exposed names mirror Node 24's `node:http2`; `sensitiveHeaders`
// is the documented symbol. The request/response class identities matter even
// on HTTP/1 paths: adapters such as `@hono/node-server` import them and
// run `incoming instanceof Http2ServerRequest` before choosing the HTTP/1 path.
export class Http2ServerRequest {
  constructor() {
    throw new NotImplementedError('http2.Http2ServerRequest');
  }
}

export class Http2ServerResponse {
  constructor() {
    throw new NotImplementedError('http2.Http2ServerResponse');
  }
}

// Keys in Node's order.
export const createHttp2 = () => ({
  connect: notImpl('http2.connect'),
  constants: http2Constants(),
  createServer: notImpl('http2.createServer'),
  /** HTTP/1.1 alone, where the program takes it: Vite's HTTPS server (ADR-0739). */
  createSecureServer(options?: { allowHTTP1?: boolean }, listener?: unknown): object {
    if (options?.allowHTTP1 !== true)
      throw new NotImplementedError(
        'http2.createSecureServer',
        'only with `allowHTTP1: true`, over HTTP/1.1',
      );
    const https = loadBuiltin('https') as {
      createServer(...args: unknown[]): {
        on(event: 'newListener', heard: (event: unknown) => void): object;
        off(event: 'newListener', heard: (event: unknown) => void): object;
      };
    };
    // As in Node the program's own list is not asked; `h2` is none of it here.
    const server = https.createServer({ ...options, ALPNProtocols: ['http/1.1'] }, listener);
    // A program may answer there alone.
    const heard = (event: unknown): void => {
      if (event !== 'stream' && event !== 'session') return;
      server.off('newListener', heard);
      (publicNodeProcess() as { emitWarning(text: string): void }).emitWarning(
        `http2: '${event}' never comes, this server speaks HTTP/1.1 alone; answer in 'request'`,
      );
    };
    server.on('newListener', heard);
    return server;
  },
  /** nghttp2's own: `@grpc/grpc-js` reads them before it connects. */
  getDefaultSettings: () => ({
    __proto__: null,
    headerTableSize: 4096,
    enablePush: true,
    initialWindowSize: 65535,
    maxFrameSize: 16384,
    maxConcurrentStreams: 4294967295,
    maxHeaderSize: 65535,
    maxHeaderListSize: 65535,
    enableConnectProtocol: false,
  }),
  getPackedSettings: notImpl('http2.getPackedSettings'),
  getUnpackedSettings: notImpl('http2.getUnpackedSettings'),
  performServerHandshake: notImpl('http2.performServerHandshake'),
  sensitiveHeaders: Symbol('nodejs.http2.sensitiveHeaders'),
  Http2ServerRequest,
  Http2ServerResponse,
});
