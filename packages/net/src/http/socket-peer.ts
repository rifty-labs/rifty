/** Whom a program's own socket connects to, by the options of `net.connect` and `tls.connect`. */
import { NotImplementedError, isLoopbackHost, loadBuiltin } from '@riftydev/io';
import { checkBlockList } from '../address-classes.ts';
import { type PathPeer, peerAt } from '../path-socket.ts';
import { kRequest } from './agent-connect.ts';
import { invalidArgType } from './client-headers.ts';
import { closedByPeer, systemCause } from './client-socket.ts';
import { ConnectRefusal, type SocketPeer, connectRefusal } from './connect-options.ts';
import { loopbackAddress } from './exchange.ts';
import { checkShouldUseProxy, parseProxyConfigFromEnv } from './proxy-config.ts';
import { isRegistryOrigin } from './registry-route.ts';

type Options = Record<string, unknown>;

export interface Peer {
  readonly kind: SocketPeer;
  readonly tls: boolean;
  readonly url: URL;
  readonly port: number;
  /** Of a loopback one. */
  readonly address: string;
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
  if (tls && kind === 'loopback')
    throw new ConnectRefusal('node:https.loopback', 'no in-browser TLS server');
  return { kind, tls, url, port, address: loopbackAddress(url.hostname, options.family) };
}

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
