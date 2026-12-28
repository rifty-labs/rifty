import { deferTick, delegatesDns, isLoopbackHost } from '@riftydev/io';
import { isIP } from '@riftydev/io/internal';
import { localServer } from '../port-registrations.ts';
import type { AgentInstance, AgentRequest } from './agent.ts';
import { transportExchange } from './client-connection.ts';
import type { ClientRequest } from './client-request.ts';
import { ClientSocket, TlsExchange, kFamily } from './client-socket.ts';
import { ConnectRefusal, connectRefusal } from './connect-options.ts';
import { checkShouldUseProxy, kProxyConfig } from './proxy-config.ts';

// agent-base spreads options across promise jobs and can reuse them for another
// waiter. They identify the target. Only onSocket assigns the request.
export const kRequest = Symbol('request');
type Options = Record<string, unknown> & {
  [kRequest]?: ClientRequest;
};

/** _http_client.js:405–436. A callback and a return value compete for one assignment. */
export function startRequest(
  req: ClientRequest,
  agent: AgentInstance | undefined,
  options: Options,
) {
  options[kRequest] = req;
  if (agent) return agent.addRequest(req as unknown as AgentRequest, options);
  if (options.path || options.socketPath) options.path = options.socketPath || undefined;
  let assigned = false;
  const done = (error: Error | null, socket?: ClientSocket) => {
    if (assigned) return;
    assigned = true;
    if (error) deferTick(() => req.emit('error', error));
    else req.onSocket(socket);
  };
  try {
    const socket = (options.createConnection as (opts: Options, cb: typeof done) => ClientSocket)(
      options,
      done,
    );
    if (socket) done(null, socket);
  } catch (error) {
    done(error as Error);
  }
}

export function hasIntent(options?: Options): boolean {
  const req = options?.[kRequest];
  const target = req && transportExchange.get(req);
  if (!req || !target) return false;
  if (!isLoopbackHost(target.host)) return true;
  // Registered HTTP sockets can prove readiness. Upgrades need the bridge.
  return (
    !req.agent &&
    (Number(options?.port) !== target.port || !localServer(target.port) || req.hasHeader('upgrade'))
  );
}

export function connectHttp(options: Options, tls: boolean, listener?: unknown): ClientSocket {
  const req = options?.[kRequest];
  const target = req && transportExchange.get(req);
  const name = tls ? 'tls.connect' : 'net.connect';
  if (!req || !target || target.protocol !== (tls ? 'https:' : 'http:'))
    throw new ConnectRefusal(name, 'expected an active HTTP request of the same protocol');
  if (checkShouldUseProxy(req.agent?.[kProxyConfig], options))
    throw new ConnectRefusal('http.Agent.proxyEnv', 'proxy sockets are unavailable');
  const opts =
    tls && target.readEnv?.().NODE_TLS_REJECT_UNAUTHORIZED === '0'
      ? { rejectUnauthorized: false, ...options }
      : options;
  const lookup = !isIP(target.host) && typeof opts.lookup === 'function' ? opts.lookup : undefined;
  const checked: Options = lookup ? Object.create(opts, { lookup: { value: undefined } }) : opts;
  const invalid = connectRefusal(checked, target, tls, req.agent?.options);
  if (invalid) throw invalid;
  if (tls && isLoopbackHost(target.host))
    throw new ConnectRefusal('node:https.loopback', 'no in-browser TLS server');
  const { host, port, protocol } = target;
  // Fetch owns resolution. Callback results cannot select its peer.
  if (
    lookup &&
    !delegatesDns(host, () => lookup(host, { family: 0, hints: 32, all: true }, () => {}))
  )
    throw new ConnectRefusal(
      'http.Agent.lookup',
      'browser fetch resolves names, a lookup must delegate to dns.lookup synchronously',
    );
  const Socket = tls ? TlsExchange : ClientSocket;
  const socket = new Socket({ host, port, protocol });
  socket[kFamily] = opts.family;
  if (socket instanceof TlsExchange) {
    if (typeof listener === 'function') socket.once('secureConnect', listener as () => void);
    socket.secures();
  }
  if (opts.timeout) socket.setTimeout(opts.timeout);
  return socket;
}
