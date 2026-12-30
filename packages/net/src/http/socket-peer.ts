/** Whom a program's own socket connects to, by the options of `net.connect` and `tls.connect`. */
import {
  type AskLookup,
  NO_OWN_TLS,
  NotImplementedError,
  isLoopbackHost,
  loadBuiltin,
} from '@riftydev/io';
import { isIP, isIPv4 } from '@riftydev/io/internal';
import { checkBlockList } from '../address-classes.ts';
import { autoSelectFamilyDefaults } from '../auto-select-family.ts';
import { type PathPeer, peerAt } from '../path-socket.ts';
import type { ConnectionEnds, PortHandler } from '../port-registrations.ts';
import { kRequest } from './agent-connect.ts';
import { invalidArgType, nodeError } from './client-headers.ts';
import { closedByPeer, responseTick, systemCause } from './client-socket.ts';
import { ConnectRefusal, type SocketPeer, connectRefusal, dnsFamily } from './connect-options.ts';
import { askedAddress } from './exchange.ts';
import { checkShouldUseProxy, parseProxyConfigFromEnv } from './proxy-config.ts';
import { isRegistryOrigin } from './registry-route.ts';

type Options = Record<string, unknown>;
/** `dns.ADDRCONFIG` */
const ADDRCONFIG = 32;

export interface Peer {
  readonly kind: SocketPeer;
  readonly tls: boolean;
  readonly url: URL;
  readonly port: number;
  /** The address asked for, as the program or its `lookup` spelled it. */
  readonly asked: string;
  /** Asks the program's own `lookup` where the host is. */
  readonly ask?: AskLookup | undefined;
}

/** The two ends of a TCP connection, as this side has them. */
export interface SocketEnds {
  readonly local: ConnectionEnds;
  readonly remote: ConnectionEnds;
}

export const familyOf = (ends: ConnectionEnds | undefined): string | undefined =>
  ends && (ends.address.includes(':') ? 'IPv6' : 'IPv4');

/** Of `net.Socket`'s options: an OS socket to take over, a buffer to read into, a list of addresses. */
export function refuseOptions(options: Options): void {
  for (const key of ['fd', 'handle', 'onread'])
    if (options[key] != null)
      throw new NotImplementedError(`net.Socket.${key}`, 'there is no OS socket to adopt');
  if (options.blockList) {
    checkBlockList(options.blockList);
    throw new NotImplementedError('net.Socket.blockList', 'no address is known here to check');
  }
}

/** A connection to a loopback `asked`, as Linux tells its ends: the address of no machine is its loopback. */
export function loopbackEnds(asked: string, port: number, from: number): SocketEnds {
  const short = isIPv4(asked) ? asked : new URL(`http://[${asked}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:(\w+):(\w+)$/.exec(short)?.slice(1);
  const bytes = mapped?.map((word) => Number.parseInt(word, 16)).flatMap((n) => [n >> 8, n & 255]);
  const four = bytes?.join('.') ?? short;
  const ends = (local: string, remote: string): SocketEnds => ({
    local: { address: local, port: from },
    remote: { address: remote, port },
  });
  if (four.includes(':')) return ends('::1', '::1');
  const as = mapped ? '::ffff:' : '';
  return ends(`${as}127.0.0.1`, as + (four === '0.0.0.0' ? '127.0.0.1' : four));
}

export interface SocketOptions {
  readonly allowHalfOpen?: boolean;
  readonly highWaterMark?: number;
  readonly readable?: boolean;
  readonly writable?: boolean;
  readonly signal?: AbortSignal;
  /** Of a server's end: the handler of its server. */
  readonly server?: PortHandler | undefined;
}

/** A program of the project at the other end of a path, or of a connection that this side let in. */
export interface Program {
  readonly kind: 'program';
  readonly tls: false;
  readonly path?: PathPeer;
}

// net._normalizeArgs, then internal/tls/wrap.js normalizeConnectArgs.
// TLS spreads the caller's options over the positional host and port.
export function connectOptions(args: unknown[], tls: boolean): Options {
  const [first, second, third] = args;
  const base =
    first && typeof first === 'object'
      ? (first as Options)
      : typeof first === 'string' && !(Number(first) >= 0)
        ? { path: first }
        : { port: first, host: typeof second === 'string' ? second : undefined };
  if (!tls) return base;
  const options = second && typeof second === 'object' ? second : third;
  return { ...base, ...(options as Options) };
}

/** `tls.connect` to a program of the project, or over a stream of this one's: not the page's TLS. */
export const ownTls = ({ socket, path, host }: Options): boolean =>
  Boolean(socket || path) || isLoopbackHost(String(host || 'localhost'));

/** Whom the options name; what a browser cannot do for them refuses here, before anything opens. */
export function peerOf(options: Options, tls: boolean, unread?: string): Peer | Program {
  const { path } = options;
  // `net.js` `Socket.connect`: `pipe = !!path`.
  if (path && !tls) {
    if (!unread && options.blockList) checkBlockList(options.blockList);
    if (typeof path !== 'string') throw invalidArgType('options.path', 'of type string', path);
    if (
      typeof (options.onread as { callback?: unknown } | null | undefined)?.callback === 'function'
    )
      throw new NotImplementedError('net.connect.onread', "read the socket's 'data'");
    return { kind: 'program', tls, path: peerAt(path) };
  }
  if (tls && options.socket) throw new ConnectRefusal('tls.connect.socket', NO_OWN_TLS);
  const name = tls ? 'tls.connect' : 'net.connect';
  const scheme = tls ? 'https:' : 'http:';
  if ((options.protocol && options.protocol !== scheme) || (!tls && options.secureEndpoint))
    throw new ConnectRefusal(name, 'a socket to this protocol is not one of this module');
  const { proxyEnv } = options;
  if (
    proxyEnv &&
    typeof proxyEnv === 'object' &&
    checkShouldUseProxy(parseProxyConfigFromEnv(proxyEnv as Options, scheme), options)
  )
    throw new ConnectRefusal(
      'http.Agent.proxyEnv',
      'the agent connects to its proxy; rifty has no socket to it',
    );
  const host = String(options.host || 'localhost');
  const port = Number(options.port);
  const authority = host.includes(':') ? `[${host}]` : host;
  const target = `${scheme}//${authority}:${port}`;
  const url = !/[\s\\/?#@[\]]/.test(host) && URL.canParse(target) ? new URL(target) : undefined;
  const kind = isLoopbackHost(host)
    ? 'loopback'
    : url && isRegistryOrigin(url.origin)
      ? 'registry'
      : 'outside';
  const checked =
    tls &&
    (loadBuiltin('process')?.env as Options | undefined)?.NODE_TLS_REJECT_UNAUTHORIZED === '0'
      ? { rejectUnauthorized: false, ...options }
      : options;
  const refusal = connectRefusal(
    checked,
    { host, port },
    tls,
    options,
    kRequest in options ? undefined : kind,
    unread,
  );
  if (refusal) throw refusal;
  if (!url) throw new ConnectRefusal(name, `no host is named ${host}`);
  const asks = kind === 'loopback' && !tls && options.lookup && !isIP(host);
  const asked = askedAddress(host, options.family);
  const ask = asks ? askLookup(host, options) : undefined;
  return { kind, tls, url, port, asked, ask };
}

const isAddress = (address: unknown): address is string =>
  typeof address === 'string' && isIP(address) !== 0;

interface Found {
  readonly address?: unknown;
  readonly family?: number;
}

/**
 * `net.js` `lookupAndConnect` and `lookupAndConnectMultiple`, to the connection. `any`: an address outside the
 * project will do.
 */
export function askLookup(host: string, options: Options, any = false): AskLookup {
  const { lookup, autoSelectFamily } = options;
  const family = dnsFamily(options.family);
  const one = family === 4 || family === 6;
  const all = !one && (autoSelectFamily ?? autoSelectFamilyDefaults.getDefaultAutoSelectFamily());
  const asked = { family, hints: one ? 0 : ADDRCONFIG, ...(all ? { all } : {}) };
  return (socket, found, failed) => {
    const answered = (error: Error | null, answer: unknown, type?: number): void => {
      if (all && !socket.connecting) return;
      const one = all ? {} : { address: answer, family: type };
      const list = all && !error ? (answer as Found[]) : [one];
      for (const { address, family } of list) {
        socket.emit('lookup', error, address, family, host);
        if (!socket.connecting) return;
      }
      const place = error || placeOf([...list], host, options.port, any);
      if (typeof place === 'string') found(place);
      else responseTick(() => failed(place));
    };
    (lookup as (...args: unknown[]) => void)(host, asked, answered);
  };
}

/** Where the project is among the addresses, or what is wrong with them. */
function placeOf(list: Found[], host: string, port: unknown, any: boolean): string | Error {
  const valid = list.flatMap(({ address, family }) =>
    isAddress(address) && (family === 4 || family === 6) ? address : [],
  );
  if (any && valid[0]) return valid[0];
  const own = valid.filter(isLoopbackHost);
  if (own.length > 0) return own.find(isIPv4) ?? (own[0] as string);
  if (valid.length > 0)
    return new ConnectRefusal('net.connect.lookup', `${host} is ${valid}, not the project`);
  const { address, family } = list[0] as Found;
  if (!isAddress(address))
    return nodeError(new TypeError(`Invalid IP address: ${address}`), 'ERR_INVALID_IP_ADDRESS');
  const error = new RangeError(`Invalid address family: ${family} ${host}:${port}`);
  return Object.assign(nodeError(error, 'ERR_INVALID_ADDRESS_FAMILY'), { host, port });
}

/** What the browser keeps of its TLS; the certificate is checked with the first request. */
export const TLS_MEMBERS = {
  get authorized(): never {
    throw new NotImplementedError('tls.TLSSocket.authorized');
  },
  getPeerCertificate(): never {
    throw new NotImplementedError('tls.TLSSocket.getPeerCertificate');
  },
  getCipher(): never {
    throw new NotImplementedError('tls.TLSSocket.getCipher');
  },
};

export const connectError = (code: string, errno: number, address: string, port: number): Error =>
  Object.assign(new Error(`connect ${code} ${address}:${port}`), {
    errno,
    code,
    syscall: 'connect',
    address,
    port,
  });

/** The error the connection ended with; none where the server just closed it. */
export function lost(kind: SocketPeer, error: unknown): Error | undefined {
  const { code, syscall } = Object(error) as NodeJS.ErrnoException;
  const closed =
    kind === 'loopback' ? code === 'ECONNRESET' && syscall === undefined : closedByPeer(error);
  return closed ? undefined : (systemCause(error) ?? (error as Error));
}

export function refusal({ kind, tls }: Peer, feature: string): Error {
  if (kind === 'registry') return new NotImplementedError(`http.registry.socket.${feature}`);
  const name = tls ? 'tls.TLSSocket' : 'net.Socket';
  if (feature === 'read')
    return new NotImplementedError(
      `${name}.read`,
      'nothing was asked for 5 s: the program waits for a server that speaks first, and a browser socket carries HTTP/1.1 only',
    );
  return new NotImplementedError(
    feature === 'HTTP1.1' ? `${name}.write` : `${name}.write.${feature}`,
    'a browser socket carries HTTP/1.1 only, as the page fetch can send it',
  );
}
