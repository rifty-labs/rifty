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
  admitPool,
  connectHttpTls,
  deferPool,
  deferTick,
  noteDnsLookup,
} from '@riftydev/io';
import { invalidCallback } from '../internal/node-received.ts';
import { kCustomPromisifyArgs } from '../internal/promisify-args.ts';
import { HTTP2_CONSTANTS } from './http2-constants.ts';
import { createTlsClasses } from './tls-classes.ts';

const notImpl = (feature: string) => () => {
  throw new NotImplementedError(feature);
};

// Browser-only "dns": only `localhost` resolves. Vite's `server.listen()` calls
// `dns.promises.lookup('localhost', …)` to choose 127.0.0.1 vs ::1 — the one
// case we must handle; everything else throws.
function lookupLocal(hostname: string): { address: string; family: number } {
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return { address: '127.0.0.1', family: 4 };
  }
  if (hostname === '::1') {
    return { address: '::1', family: 6 };
  }
  throw new NotImplementedError(`dns.lookup('${hostname}')`);
}

/** Node asks nobody: an address, or no name (here a gap, called back as ever). */
const asksNobody = (hostname: string): boolean =>
  !hostname || hostname === '127.0.0.1' || hostname === '::1';

type DnsLookupCallback = (err: Error | null, address?: string, family?: number) => void;

export const dns = {
  lookup(hostname: string, options?: unknown, cb?: DnsLookupCallback): void {
    const callback = (typeof options === 'function' ? options : cb) as DnsLookupCallback;
    if (typeof callback !== 'function') throw invalidCallback(callback);
    noteDnsLookup(hostname);
    const answer = (): void => {
      let found: ReturnType<typeof lookupLocal>;
      try {
        found = lookupLocal(hostname);
      } catch (err) {
        callback(err as Error);
        return;
      }
      callback(null, found.address, found.family);
    };
    // Node: an address or no name answers on a tick, a name asks the pool.
    if (asksNobody(hostname)) deferTick(answer);
    else deferPool(answer);
  },
  resolve: notImpl('dns.resolve'),
  resolve4: notImpl('dns.resolve4'),
  resolve6: notImpl('dns.resolve6'),
  promises: {
    async lookup(
      hostname: string,
      _options?: unknown,
    ): Promise<{ address: string; family: number }> {
      // Node: an address resolves in the call, a name asks the pool.
      let asked = asksNobody(hostname);
      admitPool(() => {
        asked = true;
      });
      return asked ? lookupLocal(hostname) : new Promise(() => {});
    },
    resolve: notImpl('dns.promises.resolve'),
    resolve4: notImpl('dns.promises.resolve4'),
    resolve6: notImpl('dns.promises.resolve6'),
  },
};

Object.defineProperty(dns.lookup, kCustomPromisifyArgs, { value: ['address', 'family'] });

export const createTls = (): Record<string, unknown> => ({
  createServer: notImpl('tls.createServer'),
  connect(...args: unknown[]) {
    if (!connectHttpTls) throw new NotImplementedError('tls.connect');
    return connectHttpTls(...args);
  },
  ...createTlsClasses(),
});

// `node:dgram` raw UDP sockets: no UDP socket API exists in the browser
// (WebSocket/fetch/WebTransport are all stream/connection-oriented, none expose
// `recvfrom`/`sendto`), a genuine browser/WASI capability ceiling — socket ops
// throw, like `tls`.
//
// The surface must still RESOLVE: `multicast-dns/index.js` does top-level
// `var dgram = require('dgram')` and only calls `createSocket()` later in its
// factory, which `bonjour-service` invokes only on mDNS publish. opencode pulls
// multicast-dns transitively (server.ts -> mdns.ts -> bonjour-service ->
// multicast-dns), so import must succeed for the static graph; the throw fires
// only if UDP is actually used (mDNS publish), never on import.
// Named `Socket` so `dgram.Socket.name === 'Socket'` matches Node —
// multicast-dns probes the module shape, pinned by the parity surface case.
class Socket {
  constructor() {
    throw new NotImplementedError('dgram.createSocket');
  }
}

export const dgram = {
  createSocket: notImpl('dgram.createSocket'),
  Socket,
  _createSocketHandle: notImpl('dgram._createSocketHandle'),
};

// `node:http2`: HTTP/2 multiplexes frames over one raw TCP/TLS connection, but
// the browser/WASI realm has no raw socket API (rifty's `node:http` runs over the
// page<->SW port registry; `node:tls`/raw `node:net` connect already loud-throw),
// so a real HTTP/2 server/session is a capability ceiling, like `tls`/`dgram`.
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

export const http2 = {
  createServer: notImpl('http2.createServer'),
  createSecureServer: notImpl('http2.createSecureServer'),
  connect: notImpl('http2.connect'),
  getDefaultSettings: notImpl('http2.getDefaultSettings'),
  getPackedSettings: notImpl('http2.getPackedSettings'),
  getUnpackedSettings: notImpl('http2.getUnpackedSettings'),
  performServerHandshake: notImpl('http2.performServerHandshake'),
  sensitiveHeaders: Symbol('nodejs.http2.sensitiveHeaders'),
  // Real spec constants (pure data) — undici's client-h2.js reads
  // `constants.HTTP2_HEADER_*` at module-eval.
  constants: HTTP2_CONSTANTS,
  Http2ServerRequest,
  Http2ServerResponse,
};
