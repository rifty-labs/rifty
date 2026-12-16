import { LookupUnavailable, deferTick } from '@riftydev/io';
import { isIP } from '../ip-address.ts';
import { localServer } from '../port-registrations.ts';
import type { AgentInstance, AgentRequest } from './agent.ts';
import { transportExchange } from './client-connection.ts';
import type { ClientRequest } from './client-request.ts';
import { ClientSocket, TlsExchange } from './client-socket.ts';
import { ConnectRefusal, connectRefusal } from './connect-options.ts';
import { isLoopbackHost } from './loopback.ts';
import { checkShouldUseProxy, kProxyConfig } from './proxy-config.ts';

// agent-base spreads options across promise jobs and can reuse them for another
// waiter. They identify the target. Only onSocket assigns the request.
export const kRequest = Symbol('request');
type Options = Record<string, unknown> & {
  [kRequest]?: ClientRequest;
};
let creating: Options | undefined;

/** _http_client.js:405–436. A callback and a return value compete for one assignment. */
export function startRequest(
  req: ClientRequest,
  agent: AgentInstance | undefined,
  options: Options,
) {
  options[kRequest] = req;
  if (agent) return agent.addRequest(req as unknown as AgentRequest, options);
  const outer = creating;
  creating = options;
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
  } finally {
    creating = outer;
  }
}

// A positional factory call has no request options to carry the symbol.
export function connectOptions(args: unknown[], tls: boolean): Options {
  const [port, host, third] = args;
  if (typeof port !== 'number' && !(typeof port === 'string' && Number(port) >= 0)) {
    const options = port as Options;
    if (!creating || !options || typeof options !== 'object' || options[kRequest]) return options;
    return Object.create(options, { [kRequest]: { value: creating[kRequest] } });
  }
  const extra = tls && (typeof host === 'object' ? host : third);
  return {
    ...(creating && { [kRequest]: creating[kRequest] }),
    port,
    ...(typeof host === 'string' ? { host } : {}),
    ...(extra && typeof extra === 'object' ? extra : {}),
  };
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

export function connectHttp(options: Options, tls: boolean): ClientSocket {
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
  let pending: Promise<Error | undefined> | undefined;
  if (lookup) {
    // A synchronous resolver throw belongs to connect. Only the matching
    // built-in lookup gap delegates DNS to fetch. An address cannot be applied.
    let answer!: (error?: Error) => void;
    pending = new Promise((resolve) => {
      answer = resolve;
    });
    lookup(target.host, { family: 0, hints: 32, all: true }, (err?: Error) => {
      if (err instanceof LookupUnavailable && err.host === target.host) answer();
      else answer(err || new ConnectRefusal('http.Agent.lookup', 'fetch cannot select an address'));
    });
  }
  const { host, port, protocol } = target;
  const Socket = tls ? TlsExchange : ClientSocket;
  const socket = new Socket({ host, port, protocol }, pending);
  if (opts.timeout) socket.setTimeout(opts.timeout);
  return socket;
}
