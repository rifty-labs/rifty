import { LookupUnavailable, deferTick } from '@riftydev/io';
import { isIP } from '../ip-address.ts';
import type { AgentInstance, AgentRequest } from './agent.ts';
import { transportExchange } from './client-connection.ts';
import type { ClientRequest } from './client-request.ts';
import type { ClientSocket } from './client-socket.ts';
import { ConnectRefusal, connectRefusal } from './connect-options.ts';
import { isLoopbackHost } from './loopback.ts';
import { checkShouldUseProxy, kProxyConfig } from './proxy-config.ts';

// agent-base spreads the options and calls connect in a promise job. Bind the
// request, never a host/port slot or the agent (both can have many waiters).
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

export function hasIntent(options?: Options): boolean {
  const req = options?.[kRequest];
  // Keep same-realm agents on the independent registration-backed socket path.
  return (
    !!creating || (!!req && (!req.agent || !isLoopbackHost(transportExchange.get(req)?.host ?? '')))
  );
}

export function connectHttp(args: unknown[], tls: boolean): ClientSocket {
  const options: Options =
    typeof args[0] === 'number' && creating
      ? { port: args[0], host: args[1], [kRequest]: creating[kRequest] }
      : (args[0] as Options);
  const req = options?.[kRequest];
  const target = req && transportExchange.get(req);
  const name = tls ? 'tls.connect' : 'net.connect';
  if (!req || !target || req.destroyed || target.protocol !== (tls ? 'https:' : 'http:'))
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
  const { socket, refusal } = target.mint(opts.timeout as number | undefined, undefined, tls);
  if (refusal) throw refusal;
  if (lookup) {
    // net.js:1450. The wrapper must return the resolver's own gap unchanged.
    // An address (even the result of a cache hit) cannot be selected by fetch.
    target.lookup = new Promise<Error | undefined>((resolve) => {
      lookup(target.host, { family: 0, hints: 32, all: true }, (err?: Error) => {
        if (err instanceof LookupUnavailable && err.host === target.host) resolve(undefined);
        else
          resolve(err || new ConnectRefusal('http.Agent.lookup', 'fetch cannot select an address'));
      });
    }).catch((err: Error) => err || new ConnectRefusal('http.Agent.lookup'));
  }
  return socket;
}
