/**
 * Node `http.request`/`http.get` over rifty's transports. Registered loopback
 * ports dispatch in-process; an unregistered loopback port probes sibling realms
 * (ADR-0180), then `ECONNREFUSED`; everything else issues through the host
 * `fetch` (ADR-0181). The request object is `ClientRequest` (`client-request.ts`).
 *
 * A body the fetch transport decoded is shown without `content-encoding` and the
 * coded `content-length`, as an HTTP intermediary that decodes shows it: the guest
 * cannot get the wire bytes on this transport (compat `http.md`). A length the
 * transport cannot vouch for (CORS hid the coding) is not shown.
 */
import {
  NotImplementedError,
  hasPortTable,
  isLoopbackHost,
  nodeNetwork,
  portOwner,
} from '@riftydev/io';
import { isNodeUrl, urlHttpOptions } from '@riftydev/io/internal';
import { claimWon } from '../cross-realm/port-claim.ts';
import { channelHeld } from '../cross-realm/realm-life.ts';
import { type PortAnswer, checkTarget } from '../port-exchange.ts';
import { getHandler } from '../registry.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import { type AgentInstance as Agent, Agent as HttpAgent } from './agent.ts';
import { connResetException, handoffUpgrade } from './client-connection.ts';
import { type OutgoingHeaderValue, invalidArgType, nodeError } from './client-headers.ts';
import { ClientRequest } from './client-request.ts';
import { socketRefusal } from './client-socket.ts';
import type { ClientTransport, TransportResult } from './client-transport.ts';
import {
  connRefusedError,
  isWebSocketUpgradeHeaders,
  openNativeWebSocketClientUpgrade,
  openWebSocketClientUpgrade,
} from './client-upgrade.ts';
import { transportDecodedHeaders } from './decoded-headers.ts';
import { CROSS_REALM_PROBE_MS, askPort, loopbackAddress } from './exchange.ts';
import { fetchHttp } from './registry-route.ts';
import type { IncomingMessageFromFetch } from './request.ts';
import { Socket } from './socket.ts';

export { ClientRequest, transportDecodedHeaders };

export interface RequestOptions {
  method?: string;
  host?: string;
  hostname?: string;
  port?: number;
  path?: string;
  headers?: Record<string, OutgoingHeaderValue> | readonly unknown[];
  protocol?: string;
  /** `false`: no pool (the response keeps its socket); an Agent assigns the socket (ADR-0600). */
  agent?: unknown;
  /** The module's default agent (`node:https` passes its `globalAgent`). */
  _defaultAgent?: unknown;
  socketPath?: string;
  defaultPort?: number;
  createConnection?: unknown;
  setHost?: boolean;
  setDefaultHeaders?: boolean;
  timeout?: number;
  auth?: string;
  signal?: AbortSignal;
}

type RequestUrlInput = string | URL;

export type ClientResponse = IncomingMessageFromFetch;

function bracketIpv6Host(host: string): string {
  if (host.startsWith('[')) return host;
  const colonCount = host.split(':').length - 1;
  return colonCount > 1 ? `[${host}]` : host;
}

export function buildRequestUrl(opts: RequestOptions): string {
  const protocol = opts.protocol ?? 'http:';
  const path = opts.path ?? '/';
  if (opts.hostname !== undefined) {
    const host = bracketIpv6Host(opts.hostname);
    const port = opts.port === undefined ? '' : `:${opts.port}`;
    return `${protocol}//${host}${port}${path}`;
  }
  if (opts.host !== undefined) {
    const host = bracketIpv6Host(opts.host);
    const port = opts.port === undefined ? '' : `:${opts.port}`;
    return `${protocol}//${host}${port}${path}`;
  }
  const port = opts.port === undefined ? '' : `:${opts.port}`;
  return `${protocol}//localhost${port}${path}`;
}

type ClientRoute =
  | { kind: 'local'; port: number }
  | { kind: 'refused'; address: string; port: number }
  | { kind: 'fetch' };

/**
 * Route an outgoing client request. `http:` + loopback host: a registered port
 * dispatches in-process; an unregistered one is a dead end (the registry is the
 * realm's whole network namespace), surfaced as Node-shaped `ECONNREFUSED`
 * instead of leaking to the host machine's real loopback. Anything else
 * (external hosts, `https:`) keeps real `fetch` egress.
 */
function routeClientRequest(url: string): ClientRoute {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: 'fetch' };
  }
  if (parsed.protocol !== 'http:' || !isLoopbackHost(parsed.hostname)) return { kind: 'fetch' };
  const port = parsed.port === '' ? 80 : Number(parsed.port);
  if (!Number.isInteger(port)) return { kind: 'fetch' };
  if (getHandler(port) !== null) return { kind: 'local', port };
  return { kind: 'refused', address: loopbackAddress(parsed.hostname), port };
}

function headerRecord(pairs: readonly [string, string][]): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [name, value] of pairs) {
    const key = name.toLowerCase();
    record[key] = record[key] === undefined ? value : `${record[key]}, ${value}`;
  }
  return record;
}

/** The no-COI tier's mark on its realms (`runtime-js` `sandbox-toolchain-realm.ts`). */
const NO_COI_REALM = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');

/** Longer than a client that goes on without it does: the AWS SDK waits 6 s. */
const CONTINUE_MS = 10_000;
const NO_CONTINUE =
  "a browser tells of no 100, and the program waits for 'continue' to send its body";

const refusedOutside = (feature: string, reason: string): Error =>
  new NotImplementedError(`http.request.${feature}`, reason);

const transport: ClientTransport = async (req, out): Promise<TransportResult> => {
  let route = out.socket instanceof Socket ? out.socket.route() : routeClientRequest(out.url);
  if (!route) throw connResetException('socket hang up');
  if (route.kind === 'refused' && (await claimWon(route.port))) route = routeClientRequest(out.url);
  // The table knows every server (ADR-0671): refused at once, an upload still arriving or not.
  if (route.kind === 'refused' && hasPortTable() && portOwner(route.port) === 0)
    throw connRefusedError(route.address, route.port);
  const headers = headerRecord(out.headers);
  if (out.socket instanceof Socket && headers.upgrade) {
    throw socketRefusal('upgrade', 'a direct local connection carries plain HTTP only');
  }
  if (isWebSocketUpgradeHeaders(headers)) {
    if (route.kind === 'refused' && Reflect.get(globalThis, NO_COI_REALM) === true) {
      // Commands share a realm there, and their drains count no connection: a timer holds the process.
      const waiting = setTimeout(() => {}, 60_000);
      const server = await channelHeld(portChannelNameForPort(route.port)).finally(() =>
        clearTimeout(waiting),
      );
      throw server
        ? socketRefusal('upgrade', 'the no-COI tier reaches no WebSocket server of another process')
        : connRefusedError(route.address, route.port);
    }
    out.signal.throwIfAborted();
    const { url, target } = out;
    if (route.kind === 'fetch') {
      checkTarget(target);
      nodeNetwork()?.upgradeHeaders?.(url, headers);
    }
    const opts = {
      url,
      headers,
      onUpgrade: handoffUpgrade.bind(null, req),
      onFailure: (err: Error) => req.socket?.destroy(err),
    };
    let onResponse!: (response?: PortAnswer) => void;
    // Never, once upgraded or failed.
    const refused = new Promise<PortAnswer | undefined>((resolve) => {
      onResponse = resolve;
    });
    const opened =
      route.kind === 'fetch'
        ? openNativeWebSocketClientUpgrade(opts)
        : openWebSocketClientUpgrade({
            ...opts,
            address: '127.0.0.1',
            ...route,
            probeTimeoutMs: CROSS_REALM_PROBE_MS,
            method: out.method,
            target,
            sent: out.headers,
            onResponse,
          });
    // The request's socket was destroyed.
    out.signal.addEventListener('abort', () => {
      opened.socket.destroy();
      opened.cleanup();
    });
    const response = await refused;
    if (response) return { response };
  }
  if (out.method === 'CONNECT') throw refusedOutside('method', 'no tunnel is opened');
  if (route.kind !== 'fetch') {
    // Not bound in this realm: a sibling's port, or refused.
    const address = route.kind === 'refused' ? route.address : '127.0.0.1';
    const sent = { ...out, headers: [...out.headers, ...out.framing] };
    return { response: await askPort(route.port, address, sent) };
  }
  checkTarget(out.target);
  if (out.method === 'TRACE' || out.method === 'TRACK')
    throw refusedOutside('method', `a browser sends no ${out.method}`);
  if (out.body !== null && (out.method === 'GET' || out.method === 'HEAD'))
    throw refusedOutside('body', `a browser sends no body with ${out.method}`);
  const init: RequestInit & { headers: [string, string][]; duplex?: 'half' } = {
    method: out.method,
    headers: out.headers as [string, string][],
    signal: out.signal,
  };
  if (out.body !== null) {
    init.body = out.body as unknown as BodyInit;
    init.duplex = 'half';
  }
  // Sending the headers counts as activity on an idle-timed connection.
  out.socket.activity();
  const waits = headers.expect
    ? setTimeout(() => {
        if (!out.begun() && req.listenerCount('continue') > 0)
          out.socket.destroy(refusedOutside('expect', NO_CONTINUE));
      }, CONTINUE_MS)
    : undefined;
  const response = await fetchHttp(out.url, init).finally(() => clearTimeout(waits));
  return { response, headers: transportDecodedHeaders(out.method, response) };
};

/**
 * `http.request(url | opts[, opts][, cb])`. Options override URL parts (Node's
 * 3-arg form). A body streams, so `req.write()` chunk boundaries reach a local
 * server's `IncomingMessage`; a browser sends it outside once the program ended it.
 */
export function request(
  urlOrOpts: RequestUrlInput | RequestOptions,
  optsOrCb?: RequestOptions | ((res: ClientResponse) => void),
  maybeCb?: (res: ClientResponse) => void,
): ClientRequest {
  return requestWithAgent(httpGlobalAgent.get, undefined, undefined, urlOrOpts, optsOrCb, maybeCb);
}

export function requestWithAgent(
  globalAgent: () => unknown,
  readEnv: (() => Record<string, string | undefined>) | undefined,
  httpsAgent: (() => unknown) | undefined,
  urlOrOpts: RequestUrlInput | RequestOptions,
  optsOrCb?: RequestOptions | ((res: ClientResponse) => void),
  maybeCb?: (res: ClientResponse) => void,
): ClientRequest {
  const url = typeof urlOrOpts === 'string' ? new URL(urlOrOpts) : urlOrOpts;
  const fromUrl = isNodeUrl(url);
  const cb = fromUrl && typeof optsOrCb !== 'function' ? maybeCb : optsOrCb;
  const opts: RequestOptions = fromUrl
    ? { ...urlHttpOptions(url), ...(typeof optsOrCb === 'object' ? optsOrCb : undefined) }
    : { ...(url as RequestOptions) };
  if (httpsAgent) opts._defaultAgent = httpsAgent();
  const create = httpsAgent ? secure['node:https:request'] : createRequest;
  return create(opts, globalAgent, readEnv, cb);
}

function createRequest(
  opts: RequestOptions,
  globalAgent: () => unknown,
  readEnv: (() => Record<string, string | undefined>) | undefined,
  cb: unknown,
) {
  const { agent, protocol, defaultPort } = resolveAgent(opts, globalAgent);
  // `_http_client.js:249-256`
  const port = opts.port || defaultPort || 80;
  opts.port = port as number;
  // `:255`
  const host =
    validateHost(opts.hostname, 'hostname') || validateHost(opts.host, 'host') || 'localhost';
  // `:315`; a target no browser sends is refused where it would be sent (`checkTarget`).
  const path = opts.path || '/';
  const url = buildRequestUrl({ hostname: host, port: Number(port), protocol });
  const hostHeader = (opts.setHost === undefined ? opts.setDefaultHeaders !== false : opts.setHost)
    ? `${bracketIpv6Host(host)}${port && Number(port) !== defaultPort ? `:${port}` : ''}`
    : undefined;
  return new ClientRequest(
    {
      url,
      readEnv,
      method: opts.method,
      host,
      path,
      protocol,
      headers: opts.headers,
      hostHeader,
      timeout: opts.timeout,
      auth: opts.auth,
      signal: opts.signal,
      agent: { agent, options: agentOptions(opts, host, port) },
    },
    transport,
    // An invalid second argument in the object form is the response listener.
    cb as ((res: ClientResponse) => void) | undefined,
  );
}

/** `http.globalAgent` (`_http_agent.js:630`): made on first read, assignable. */
const globals: { agent?: unknown } = {};
export const httpGlobalAgent = {
  get: (): unknown => {
    if (!('agent' in globals)) globals.agent = builtinAgent();
    return globals.agent;
  },
  set: (value: unknown): void => {
    globals.agent = value;
  },
};
function builtinAgent(): Agent {
  return new HttpAgent({ keepAlive: true, scheduling: 'lifo', timeout: 5000 });
}

/** `_http_client.js:186` */
function validateHost(host: unknown, name: string): string | null | undefined {
  if (host !== null && host !== undefined && typeof host !== 'string') {
    throw invalidArgType(`options.${name}`, 'of type string or one of undefined or null', host);
  }
  return host;
}

// agent-base reads the HTTPS frame at protocol selection and at addRequest.
const secure = {
  'node:https:request'(...args: Parameters<typeof createRequest>) {
    return createRequest(...args);
  },
};

/** `_http_client.js:215-247`: the agent, the path and the protocol checked against it. */
function resolveAgent(opts: RequestOptions, globalAgent: () => unknown) {
  let agent = opts.agent as Agent | false | null | undefined;
  const defaultAgent = (opts._defaultAgent || globalAgent()) as Agent;
  if (agent === false) {
    agent = new (defaultAgent.constructor as new () => Agent)();
  } else if (agent === null || agent === undefined) {
    agent = typeof opts.createConnection === 'function' ? undefined : defaultAgent;
  } else if (typeof agent.addRequest !== 'function') {
    throw invalidArgType('options.agent', 'one of Agent-like Object, undefined, or false', agent);
  }
  // `:232`
  if (opts.path && /[^\u0021-\u00ff]/.test(String(opts.path))) {
    throw nodeError(
      new TypeError('Request path contains unescaped characters'),
      'ERR_UNESCAPED_CHARACTERS',
    );
  }
  const protocol = String(opts.protocol || defaultAgent.protocol);
  const expected = agent?.protocol || defaultAgent.protocol;
  if (protocol !== expected) {
    throw Object.assign(
      new TypeError(`Protocol "${protocol}" not supported. Expected "${expected}"`),
      { code: 'ERR_INVALID_PROTOCOL' },
    );
  }
  return { agent, protocol, defaultPort: opts.defaultPort || agent?.defaultPort };
}

/** Node's `optsWithoutSignal` (`_http_client.js:190`): what `addRequest` gets. */
function agentOptions(opts: RequestOptions, host: string, port: number): Record<string, unknown> {
  const { signal: _signal, ...rest } = opts;
  return { __proto__: null, ...rest, host, port };
}

export function get(
  urlOrOpts: RequestUrlInput | RequestOptions,
  optsOrCb?: RequestOptions | ((res: ClientResponse) => void),
  maybeCb?: (res: ClientResponse) => void,
): ClientRequest {
  const req = request(urlOrOpts, optsOrCb, maybeCb);
  req.end();
  return req;
}
