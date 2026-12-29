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
  browserGlobals,
  connectHttpTls,
  deferTick,
  dnsExports,
  nodeInternals,
  noteDnsLookup,
  primordials,
  tlsDefaults,
} from '@riftydev/io';
import { isIP } from '@riftydev/io/internal';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { kCustomPromisifyArgs } from '../internal/promisify-args.ts';
import { constants as cryptoConstants } from './crypto-constants.ts';
import { wrapFunction } from './host-async-hold.ts';
import { http2Constants } from './http2-constants.ts';
import { lateMembers } from './node-members/index.ts';
import { type NodeSockets, nodeSockets } from './node-sockets/index.ts';
import { hostname as machineName } from './os.ts';
import { askPool } from './pool-request.ts';
import { forItsProcess } from './process-bootstrap-identity.ts';
import { deprecate } from './util.ts';
import { onceTold, warnOnce } from './warn-once.ts';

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

/**
 * A program that swallows the refusal takes it for a machine without a network (`create-astro`: "Unable to connect
 * to the internet"): told apart once a name, before the program hears. No word of what this machine itself is called.
 */
function tellsNoAddress(hostname: string): boolean {
  if (browserGlobals().location === undefined) return false;
  if (hostname === machineName() || /(?:^|\.)localhost$/i.test(hostname)) return false;
  warnOnce(
    `dns.lookup ${hostname}`,
    `dns.lookup: a browser tells no program the address of '${hostname}'; requests to it may work all the same`,
    'RIFTY_DNS_LOOKUP',
  );
  return true;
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

/** `resolve` and one for each record type, with the names Node's have; `length`: of `resolve`. */
const resolvers = (length: number, from: () => Pick<NodeSockets, 'resolveRecords'>) =>
  Object.fromEntries(
    ' 4 6 Any Caa Cname Mx Naptr Ns Ptr Soa Srv Tlsa Txt'.split(' ').map((of) => {
      const query = `query${of === '4' ? 'A' : of === '6' ? 'Aaaa' : of}`;
      const ask = (...args: unknown[]) => from().resolveRecords(of, args);
      return [`resolve${of}`, asNode(`bound ${of ? query : 'resolve'}`, of ? 2 : length, ask)];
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
    const forRequest = noteDnsLookup(hostname);
    const answer = (): void => {
      const tell = callback as DnsLookupCallback;
      let found: ReturnType<typeof lookupLocal>;
      try {
        found = lookupLocal(hostname, asked);
      } catch (err) {
        const refuse = forItsProcess(() => tell(err as Error));
        if (!forRequest && tellsNoAddress(hostname)) deferTick(refuse);
        else refuse();
        return;
      }
      if (Array.isArray(found)) tell(null, found);
      else tell(null, found.address, found.family);
    };
    // Node: an address or no name answers on a tick, a name asks the pool.
    if (asksNobody(hostname)) deferTick(forItsProcess(answer));
    else askPool(answer, 'GetAddrInfoReqWrap');
  },
  ...resolvers(3, () => nodeSockets()),
  lookupService: asNode('lookupService', 3, (...args) => nodeSockets().lookupService(...args)),
  reverse: asNode('bound getHostByAddr', 2, (...args) => nodeSockets().reverse(...args)),
  ...resultOrder,
  ADDRCONFIG: 32,
  ALL: 16,
  V4MAPPED: 8,
  ...failures,
  promises: {
    lookup(hostname: string, options?: unknown): Promise<Found | Found[]> {
      if (hostname) validators().validateString(hostname, 'hostname');
      const asked = lookupOptions(options, false);
      return new HostPromise((resolve, reject) => {
        const answer = (): void => {
          try {
            resolve(lookupLocal(hostname, asked));
          } catch (err) {
            if (tellsNoAddress(hostname)) void onceTold().then(() => reject(err));
            else reject(err);
          }
        };
        // Node: an address resolves in the call, a name asks the pool.
        if (asksNobody(hostname)) answer();
        else askPool(answer, 'GetAddrInfoReqWrap');
      });
    },
    ...resolvers(2, () => nodeSockets().promises),
    lookupService: asNode('lookupService', 2, (...args) =>
      nodeSockets().promises.lookupService(...args),
    ),
    reverse: asNode('bound getHostByAddr', 2, (...args) => nodeSockets().promises.reverse(...args)),
    ...resultOrder,
    ...failures,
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
            }),
          );
        return [name, own.get(value) ?? value];
      }),
    ) as T;
  return bound({ ...shipped, promises: bound(shipped.promises) });
}

// `https` compares with it, whether `node:tls` is loaded or not: `crypto.constants` has it too.
tlsDefaults.ciphers = cryptoConstants.defaultCipherList;

export const createTls = (): Record<string, unknown> => {
  const late = lateMembers(
    (all) => all.tls,
    'TLSSocket Server SecureContext createSecureContext checkServerIdentity',
  );
  tlsDefaults.checkServerIdentity = late.checkServerIdentity;
  return {
    createServer: notImpl('tls.createServer'),
    connect(...args: unknown[]) {
      if (!connectHttpTls) throw new NotImplementedError('tls.connect');
      return connectHttpTls(...args);
    },
    ...late,
    CLIENT_RENEG_LIMIT: 3,
    CLIENT_RENEG_WINDOW: 600,
    DEFAULT_CIPHERS: tlsDefaults.ciphers,
    DEFAULT_ECDH_CURVE: 'auto',
    DEFAULT_MIN_VERSION: 'TLSv1.2',
    DEFAULT_MAX_VERSION: 'TLSv1.3',
  };
};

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
  createSecureServer: notImpl('http2.createSecureServer'),
  getDefaultSettings: notImpl('http2.getDefaultSettings'),
  getPackedSettings: notImpl('http2.getPackedSettings'),
  getUnpackedSettings: notImpl('http2.getUnpackedSettings'),
  performServerHandshake: notImpl('http2.performServerHandshake'),
  sensitiveHeaders: Symbol('nodejs.http2.sensitiveHeaders'),
  Http2ServerRequest,
  Http2ServerResponse,
});
