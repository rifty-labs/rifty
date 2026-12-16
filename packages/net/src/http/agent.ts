/**
 * `node:http.Agent`, transcribed from Node v24.16.0 `lib/_http_agent.js` (line
 * cited beside each function; ADR-0600). A request it carries rides rifty's
 * transport. Base createConnection and an agent’s direct net.connect classify
 * the actual connection options before minting the request’s exchange.
 */
import { EventEmitter, NotImplementedError, deferTick, loadBuiltin } from '@riftydev/io';
import { isIP } from '../ip-address.ts';
import { type PortRegistration, kPreviewBridge, portRegistration } from '../port-registrations.ts';
import {
  type TransportExchange,
  connResetException,
  transportExchange,
} from './client-connection.ts';
import { invalidArgType, outOfRange } from './client-headers.ts';
import { DirectSocket, loopTask } from './client-socket.ts';
import { connectRefusal } from './connect-options.ts';
import { isLoopbackHost, routeClientRequest } from './loopback.ts';
import {
  type ProxyConfig,
  checkShouldUseProxy,
  kProxyConfig,
  parseProxyConfigFromEnv,
} from './proxy-config.ts';

type Options = Record<string, unknown>;
const kRequestOptions = Symbol('requestOptions');
type Sockets = Record<string, AgentSocket[]>;

/** The socket side the agent touches (`client-socket.ts`, or a guest's passed in). */
export interface AgentSocket extends EventEmitter {
  writable: boolean;
  timeout: number;
  _httpMessage: AgentRequest | null;
  destroy(err?: Error): unknown;
  setTimeout(ms: number): unknown;
  setKeepAlive(enable: boolean, delay: number): unknown;
  /** A `net.Socket`'s; a transport exchange has no handle to unref. */
  unref?(): unknown;
  ref?(): unknown;
}

/** The request side the agent touches (`ClientRequest`). */
export interface AgentRequest {
  timeout?: number;
  reusedSocket: boolean;
  shouldKeepAlive: boolean;
  res?: { headers: Record<string, unknown> } | null;
  getHeader(name: string): unknown;
  onSocket(socket: AgentSocket | undefined, err?: Error): void;
  [kRequestOptions]?: Options | undefined;
}

type Callback = (err: Error | null, s?: AgentSocket) => void;

export interface AgentInstance extends EventEmitter {
  [kProxyConfig]?: ProxyConfig | null;
  options: Options;
  defaultPort: number;
  protocol: string;
  requests: Record<string, AgentRequest[]>;
  sockets: Sockets;
  freeSockets: Sockets;
  keepAliveMsecs: number;
  keepAlive: boolean;
  maxSockets: number;
  maxFreeSockets: number;
  scheduling: string;
  maxTotalSockets: number;
  totalSocketCount: number;
  agentKeepAliveTimeoutBuffer: number;
  getName(options?: Options): string;
  addRequest(req: AgentRequest, options: Options | string, port?: unknown, local?: unknown): void;
  createSocket(req: AgentRequest, options: Options, cb: Callback): void;
  createConnection(...args: unknown[]): object | undefined;
  removeSocket(s: AgentSocket, options: Options): void;
  keepSocketAlive(socket: AgentSocket): boolean;
  reuseSocket(socket: AgentSocket, req: AgentRequest): void;
  destroy(): void;
}

export interface AgentConstructor {
  new (options?: Options): AgentInstance;
  (options?: Options): AgentInstance;
  readonly prototype: AgentInstance;
  defaultMaxSockets: number;
}

const kOnKeylog = Symbol('onkeylog');
type Keyed = AgentInstance & { [kOnKeylog]?: (this: AgentSocket, keylog: unknown) => void };

/** `_http_agent.js:83` */
function freeSocketErrorListener(this: AgentSocket): void {
  this.destroy();
  this.emit('agentRemove');
}

/** `_http_agent.js:209` */
function maybeEnableKeylog(this: Keyed, eventName: unknown): void {
  if (eventName !== 'keylog') return;
  this.removeListener('newListener', maybeEnableKeylog as never);
  const agent = this;
  this[kOnKeylog] = function onkeylog(keylog) {
    agent.emit('keylog', keylog, this);
  };
  const sockets = Object.values(this.sockets) as unknown as AgentSocket[];
  for (const s of sockets) s.on('keylog', this[kOnKeylog] as never);
}

/** `_http_agent.js:609` */
function setRequestSocket(agent: AgentInstance, req: AgentRequest, socket: AgentSocket): void {
  req.onSocket(socket);
  const agentTimeout = (agent.options.timeout as number) || 0;
  if (req.timeout === undefined || req.timeout === agentTimeout) return;
  socket.setTimeout(req.timeout);
}

// An agent may copy the options and connect after yielding. The enumerable
// symbol carries only a weak-map key, scoped to this createSocket invocation.
const kConnect = Symbol('connect');
const { apply } = Reflect;
type Creation = [AgentRequest, Options, Callback, ...unknown[]];
type Claim = NonNullable<TransportExchange['claim']>;

function retire(exchange: TransportExchange, failed: boolean): void {
  if (!exchange.claim) return;
  transportExchange.delete(exchange.claim.key);
  exchange.claim = undefined;
  const unused = exchange.socket();
  if (failed && unused instanceof DirectSocket && !unused._httpMessage) unused.destroy();
}

function ownershipError(exchange: TransportExchange | undefined, socket: AgentSocket | undefined) {
  const own = exchange?.socket();
  if (socket !== own && (socket instanceof DirectSocket || own instanceof DirectSocket)) {
    return new NotImplementedError(
      'http.ClientRequest.onSocket',
      'the socket belongs to another request',
    );
  }
}

// Direct createSocket delegation continues the same callback chain. Only the
// receiving agent may use the copied options. An unrelated request gets no key.
function forReceiver(agent: AgentInstance, req: AgentRequest, options: Options): Options {
  const key = (options as Options & { [kConnect]?: symbol })?.[kConnect];
  if (!key) return options;
  const exchange = transportExchange.get(req);
  if (exchange?.claim?.key !== key) {
    const { [kConnect]: _discard, ...rest } = options as Options & { [kConnect]?: symbol };
    return rest;
  }
  if (exchange.claim.agent === agent) return options;
  transportExchange.delete(key);
  exchange.claim.agent = agent;
  exchange.claim.key = Symbol();
  transportExchange.set(exchange.claim.key, exchange);
  return { ...options, [kConnect]: exchange.claim.key };
}

function createForRequest(
  agent: AgentInstance,
  args: Creation,
  create = agent.createSocket,
  onRefusal?: (error: Error) => void,
): unknown {
  const [req, options, cb] = args;
  const exchange = transportExchange.get(req);
  if (!exchange) return apply(create, agent, args);
  retire(exchange, true);
  if (req[kRequestOptions]) req[kRequestOptions] = undefined;
  const claim: Claim = { key: Symbol(), agent };
  exchange.claim = claim;
  transportExchange.set(claim.key, exchange);
  args[1] = { __proto__: null, ...options, [kConnect]: claim.key };
  args[2] = function (this: unknown, ...result: Parameters<Callback>) {
    // A delegating agent can report an error after another agent took the
    // request. Deliver that error without assigning or destroying a socket.
    const current = exchange.claim === claim;
    if (result[0]) {
      if (current) retire(exchange, true);
      if (result[1]) result[1] = undefined;
      return apply(cb, this, result);
    }
    if (!current) return;
    const mismatch = ownershipError(exchange, result[1]);
    retire(exchange, !!mismatch);
    return apply(cb, this, mismatch ? [mismatch] : result);
  };
  try {
    return apply(create, agent, args);
  } catch (err) {
    if (exchange.claim !== claim) throw err;
    retire(exchange, true);
    if (onRefusal && claim.refusal && err === claim.refusal) return onRefusal(claim.refusal);
    throw err;
  }
}

// An override may shift a waiter itself and call this.createSocket with the
// failed request's options. Only the new req identifies that claim (ADR-0600).
function forwardQueuedCreation(agent: AgentInstance, base: AgentInstance): void {
  let proto: object | null = Object.getPrototypeOf(agent);
  while (proto && proto !== base) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'createSocket');
    if (!descriptor) {
      proto = Object.getPrototypeOf(proto);
      continue;
    }
    if (typeof descriptor.value !== 'function') return;
    Object.defineProperty(agent, 'createSocket', {
      configurable: true,
      writable: true,
      value: function createSocket(this: AgentInstance, ...args: Creation) {
        const create: AgentInstance['createSocket'] = Reflect.get(
          Object.getPrototypeOf(agent),
          'createSocket',
          this,
        );
        const [req, options, cb] = args;
        if (transportExchange.has(req) && req[kRequestOptions] && typeof cb === 'function')
          return createForRequest(this, args, create);
        if (options) args[1] = forReceiver(this, req, options);
        return apply(create, this, args);
      },
    });
    return;
  }
}

function hasCapacity(agent: AgentInstance, name: string): boolean {
  return (
    (agent.sockets[name]?.length ?? 0) < agent.maxSockets &&
    agent.totalSocketCount < agent.maxTotalSockets
  );
}

/**
 * A replacement exchange belongs to one request. Claim it before createSocket
 * can yield; a second release must get the next waiter, even on the same origin.
 */
function startNext(agent: AgentInstance, name: string, options: Options): void {
  const key = agent.requests[name]?.length ? name : Object.keys(agent.requests)[0];
  if (key === undefined || !hasCapacity(agent, key) || (key !== name && agent.sockets[key]?.length))
    return;
  const queue = agent.requests[key];
  if (!queue) return;
  const req = queue.shift();
  if (!req) return;
  if (!queue.length) delete agent.requests[key];
  // As in Node, the releasing socket supplies same-origin options.
  const next = key === name ? options : (req[kRequestOptions] as Options);
  createForRequest(
    agent,
    [
      req,
      next,
      (err, socket) => {
        if (err) req.onSocket(undefined, err);
        else setRequestSocket(agent, req, socket as AgentSocket);
      },
    ],
    agent.createSocket,
    (error) => {
      // No socket was created to release this slot. Report the transport refusal
      // to the already returned request and continue after its close.
      req.onSocket(undefined, error);
      deferTick(() => startNext(agent, name, options));
    },
  );
}

/** `_http_agent.js:410` */
function normalizeServerName(options: Options, req: AgentRequest): void {
  if (!options.servername && options.servername !== '')
    options.servername = calculateServerName(options, req);
}

/** `_http_agent.js:415` */
function calculateServerName(options: Options, req: AgentRequest): unknown {
  let servername = options.host;
  const hostHeader = req.getHeader('host');
  if (hostHeader) {
    if (typeof hostHeader !== 'string')
      throw invalidArgType('options.headers.host', 'of type string', hostHeader);
    if (hostHeader[0] === '[') {
      const index = hostHeader.indexOf(']');
      servername = index === -1 ? hostHeader : hostHeader.substring(1, index);
    } else {
      servername = hostHeader.split(':', 1)[0];
    }
  }
  // Don't implicitly set invalid (IP) servernames.
  if (isIP(servername as string)) servername = '';
  return servername;
}

/** `_http_agent.js:443` */
function installListeners(agent: Keyed, s: AgentSocket, options: Options): void {
  function onFree(): void {
    agent.emit('free', s, options);
  }
  s.on('free', onFree);
  function onClose(): void {
    agent.totalSocketCount--;
    agent.removeSocket(s, options);
  }
  s.on('close', onClose);
  function onTimeout(): void {
    const sockets = agent.freeSockets;
    if (Object.keys(sockets).some((name) => sockets[name]?.includes(s))) s.destroy();
  }
  s.on('timeout', onTimeout);
  function onRemove(): void {
    agent.totalSocketCount--;
    agent.removeSocket(s, options);
    s.removeListener('close', onClose);
    s.removeListener('free', onFree);
    s.removeListener('timeout', onTimeout);
    s.removeListener('agentRemove', onRemove);
  }
  s.on('agentRemove', onRemove);
  if (agent[kOnKeylog]) s.on('keylog', agent[kOnKeylog] as never);
}

/** `validateOneOf(scheduling, 'scheduling', ['fifo', 'lifo'])` */
function validateScheduling(value: unknown): void {
  if (value === 'fifo' || value === 'lifo') return;
  // Node: `inspect(value)`; `util` is the guest's (a bare `@riftydev/net` has none).
  const inspect = loadBuiltin('util')?.inspect as ((v: unknown) => string) | undefined;
  const shown = inspect ? inspect(value) : typeof value === 'string' ? `'${value}'` : String(value);
  throw Object.assign(
    new TypeError(`The argument 'scheduling' must be one of: 'fifo', 'lifo'. Received ${shown}`),
    { code: 'ERR_INVALID_ARG_VALUE' },
  );
}

function refusalFor(
  agent: AgentInstance,
  options: Options,
  exchange: TransportExchange,
  tls: boolean,
  origin: Options,
) {
  // `_http_agent.js:237`: a request the agent's proxyEnv proxies connects to the proxy.
  if (
    (!tls || (options.protocol || agent.protocol) === 'https:') &&
    checkShouldUseProxy(agent[kProxyConfig], options)
  ) {
    return new NotImplementedError(
      'http.Agent.proxyEnv',
      'the agent connects to its proxy; rifty has no socket to it',
    );
  }
  return connectRefusal(options, exchange, tls, origin);
}

function localServer(registration: PortRegistration | undefined): registration is PortRegistration {
  return !!registration && !(kPreviewBridge in registration.handler);
}

/** net.connect(options[, callback]) before or inside the base createSocket. */
export function directConnect(args: unknown[]): DirectSocket | undefined {
  const options = args[0] as (Options & { [kConnect]?: symbol }) | undefined;
  const key = options?.[kConnect];
  if (typeof key !== 'symbol' || !options) return;
  const exchange = transportExchange.get(key);
  if (exchange?.claim?.key !== key) return;
  const claim = exchange.claim;
  const { agent } = claim;
  const { port } = exchange;
  const local = isLoopbackHost(exchange.host);
  const refusal = local && refusalFor(agent, options, exchange, false, agent.options);
  const route = routeClientRequest(exchange.url);
  if (
    refusal ||
    !local ||
    route.kind !== 'local' ||
    route.port !== port ||
    !localServer(route.registration)
  ) {
    claim.refusal =
      refusal || new NotImplementedError('net.connect', 'no local HTTP server for this request');
    throw claim.refusal;
  }
  const socket = new DirectSocket(route.registration);
  exchange.mint(options.timeout as number | undefined, undefined, false, socket);
  const listener = args.at(-1);
  if (typeof listener === 'function') socket.once('connect', listener as never);
  loopTask(() => {
    if (socket.destroyed) return;
    if (!socket.ownsPort(port)) {
      socket.destroy(connResetException('socket hang up'));
      return;
    }
    socket.connecting = false;
    socket.emit('connect');
    socket.emit('ready');
  });
  return socket;
}

/** The request whose `createSocket` is running (`connectExchange`). */
let connecting: { exchange: TransportExchange; oncreate: Callback; created(): boolean } | undefined;

/**
 * The base `createConnection` (`net.createConnection`; an https agent's `tls.connect`).
 * rifty: the request's own transport exchange, on the options Node would connect
 * with; one the transport cannot carry is that exchange's connect error.
 */
export function connectExchange(agent: AgentInstance, args: unknown[], tls: boolean): object {
  const current = connecting;
  if (current === undefined) {
    throw new NotImplementedError(
      `${tls ? 'https' : 'http'}.Agent.createConnection`,
      'rifty has no socket layer: the base createConnection connects only the http.request whose createSocket runs it',
    );
  }
  const { exchange, oncreate } = current;
  let options = connectionOptions(args, tls);
  // internal/tls/wrap.js:1725: defaults precede even an own undefined.
  if (tls && exchange.readEnv?.().NODE_TLS_REJECT_UNAUTHORIZED === '0')
    options = { rejectUnauthorized: false, ...options };
  const unsupported = refusalFor(
    agent,
    options,
    exchange,
    tls,
    typeof args[0] === 'string' && options.path ? options : agent.options,
  );
  const { socket, refusal } = exchange.mint(
    options.timeout as number | undefined,
    unsupported,
    tls,
  );
  const listener = args.at(-1);
  // net.connect's listener and socket observers hear the same event. Non-proxied
  // https.js:367 calls tls.connect(options) without the agent's callback.
  const callback = !tls && typeof listener === 'function' && listener !== oncreate;
  if (callback) socket.once('connect', listener as never);
  if (refusal || callback || (!tls && isLoopbackHost(exchange.host))) {
    loopTask(() => {
      if (socket.destroyed) return;
      let error = refusal;
      if (!error) {
        if (isLoopbackHost(exchange.host) && localServer(portRegistration(exchange.port))) {
          socket.emit('connect');
          return;
        }
        // A mere event observer can accompany an independent delayed oncreate.
        // Neither fetch nor the broker reports readiness before dispatch.
        if (!callback || current.created()) return;
        error = new NotImplementedError(
          'http.Agent.createConnection',
          'the transport cannot report a connection before the request is sent',
        );
      }
      // Let a subclass translate the error. Only bridge an otherwise unhandled refusal.
      if (!current.created() && socket.listenerCount('error') === 0)
        socket.once('error', oncreate as never);
      socket.destroy(error);
    });
  }
  return socket;
}

/** net.js normalizeArgs; https.js:326 additionally accepts (port, [host,] options). */
function connectionOptions(args: unknown[], tls: boolean): Options {
  const [first, second, third] = args;
  const object = (v: unknown): v is Options => v !== null && typeof v === 'object';
  if (object(first) && !tls) return first;
  if (!tls && typeof first === 'string' && !(Number(first) >= 0)) return { path: first };
  const options: Options = object(first)
    ? first
    : tls && object(second)
      ? { ...second }
      : tls && object(third)
        ? { ...third }
        : {};
  if (typeof first === 'number' || !tls) options.port = first;
  if (typeof second === 'string') options.host = second;
  return options;
}

function defineAgent(): AgentConstructor {
  /** `_http_agent.js:90` */
  function Agent(this: Keyed, options?: Options): AgentInstance | undefined {
    if (!(this instanceof Agent)) return new (Agent as unknown as AgentConstructor)(options);
    (EventEmitter as unknown as (this: AgentInstance) => void).call(this);
    this.options = { __proto__: null, ...options };
    this.defaultPort = (this.options.defaultPort as number) || 80;
    this.protocol = (this.options.protocol as string) || 'http:';
    if (this.options.noDelay === undefined) this.options.noDelay = true;
    // Don't confuse net and make it think that we're connecting to a pipe
    this.options.path = null;
    this.requests = { __proto__: null } as never;
    this.sockets = { __proto__: null } as never;
    this.freeSockets = { __proto__: null } as never;
    this.keepAliveMsecs = (this.options.keepAliveMsecs as number) || 1000;
    this.keepAlive = (this.options.keepAlive as boolean) || false;
    this.maxSockets = (this.options.maxSockets as number) || Agent.defaultMaxSockets;
    this.maxFreeSockets = (this.options.maxFreeSockets as number) || 256;
    this.scheduling = (this.options.scheduling as string) || 'lifo';
    this.maxTotalSockets = this.options.maxTotalSockets as number;
    this.totalSocketCount = 0;
    const buffer = this.options.agentKeepAliveTimeoutBuffer;
    this.agentKeepAliveTimeoutBuffer =
      typeof buffer === 'number' && buffer >= 0 && Number.isFinite(buffer) ? buffer : 1000;
    const proxyEnv = this.options.proxyEnv;
    if (typeof proxyEnv === 'object' && proxyEnv !== null) {
      this[kProxyConfig] = parseProxyConfigFromEnv(proxyEnv as Options, this.protocol);
    }
    validateScheduling(this.scheduling);
    if (this.maxTotalSockets === undefined) this.maxTotalSockets = Number.POSITIVE_INFINITY;
    else if (typeof this.maxTotalSockets !== 'number')
      throw invalidArgType('maxTotalSockets', 'of type number', this.maxTotalSockets);
    else if (!(this.maxTotalSockets >= 1))
      throw outOfRange('maxTotalSockets', '>= 1', this.maxTotalSockets);

    this.on('free', ((socket: AgentSocket, options: Options) => {
      const name = this.getName(options);
      if (!socket.writable) {
        socket.destroy();
        return;
      }
      const requests = this.requests[name];
      if (requests?.length) {
        // Finished exchanges cannot be reused. removeSocket starts the next waiter.
        if (socket._httpMessage) {
          socket.emit('agentRemove');
          return;
        }
        const req = requests.shift() as AgentRequest;
        setRequestSocket(this, req, socket);
        if (requests.length === 0) delete this.requests[name];
        return;
      }
      const req = socket._httpMessage;
      if (!req || !req.shouldKeepAlive || !this.keepAlive) {
        socket.destroy();
        return;
      }
      // rifty: no pool to keep it in (`keepSocketAlive` not asked): it leaves the books;
      // the transport keeps its own connection.
      socket.emit('agentRemove');
    }) as never);
    this.on('newListener', maybeEnableKeylog);
    forwardQueuedCreation(this, Agent.prototype);
    return undefined;
  }
  Object.setPrototypeOf(Agent.prototype, EventEmitter.prototype);
  Object.setPrototypeOf(Agent, EventEmitter);
  const proto = Agent.prototype as AgentInstance;
  Agent.defaultMaxSockets = Number.POSITIVE_INFINITY;

  /** `_http_agent.js:231` → `net.createConnection`. */
  proto.createConnection = function createConnection(...args: unknown[]): object {
    return connectExchange(this, args, false);
  };

  /** `_http_agent.js:261` */
  proto.getName = function getName(options: Options = {}): string {
    let name = (options.host as string) || 'localhost';
    name += ':';
    if (options.port) name += options.port;
    name += ':';
    if (options.localAddress) name += options.localAddress;
    if (options.family === 4 || options.family === 6) name += `:${options.family}`;
    if (options.socketPath) name += `:${options.socketPath}`;
    return name;
  };

  /** `_http_agent.js:292`. rifty: `freeSockets` is never filled, so no reuse branch. */
  proto.addRequest = function addRequest(req, opts, port, localAddress): void {
    // A delegating agent may never call its creation callback. Retire its key
    // before the new agent can queue the request or apply its own proxy policy.
    const exchange = transportExchange.get(req);
    if (exchange) retire(exchange, true);
    let options: Options =
      typeof opts === 'string' ? { __proto__: null, host: opts, port, localAddress } : opts;
    // Here the agent options will override per-request options.
    options = { __proto__: null, ...options, ...this.options };
    if (options.socketPath) options.path = options.socketPath;
    normalizeServerName(options, req);
    const name = this.getName(options);
    this.sockets[name] ||= [];
    if (hasCapacity(this, name)) {
      createForRequest(this, [
        req,
        options,
        (err, s) => {
          if (err) req.onSocket(s, err);
          else setRequestSocket(this, req, s as AgentSocket);
        },
      ]);
    } else {
      // We are over limit so we'll add it to the queue.
      this.requests[name] ||= [];
      req[kRequestOptions] = options;
      // rifty: no `kRequestAsyncResource` (`QueuedRequest`): an async scope captures no store here.
      this.requests[name].push(req);
    }
  };

  /** `_http_agent.js:363` */
  proto.createSocket = function createSocket(req, opts, cb): void {
    const options: Options = { __proto__: null, ...forReceiver(this, req, opts), ...this.options };
    if (options.socketPath) options.path = options.socketPath;
    normalizeServerName(options, req);
    // Make sure per-request timeout is respected.
    const timeout = req.timeout || (this.options.timeout as number) || undefined;
    if (timeout) options.timeout = timeout;
    const name = this.getName(options);
    options._agentKey = name;
    options.encoding = null;
    let created = false;
    const oncreate = (err: Error | null, s?: AgentSocket): void => {
      if (created || exchange?.claim !== claim) return;
      created = true;
      const failure = err || ownershipError(exchange, s);
      if (failure) {
        cb(failure);
        return;
      }
      this.sockets[name] ||= [];
      this.sockets[name].push(s as AgentSocket);
      this.totalSocketCount++;
      installListeners(this, s as AgentSocket, options);
      cb(null, s);
    };
    if (this.keepAlive) {
      options.keepAlive = this.keepAlive;
      options.keepAliveInitialDelay = this.keepAliveMsecs;
    }
    // rifty: the base `createConnection` connects the request this call is for.
    const outer = connecting;
    const exchange = transportExchange.get(req);
    const claim = exchange?.claim;
    connecting = exchange && { exchange, oncreate, created: () => created };
    let newSocket: unknown;
    try {
      newSocket = this.createConnection(options, oncreate);
    } finally {
      connecting = outer;
    }
    if (newSocket) oncreate(null, newSocket as AgentSocket);
  };

  /** `_http_agent.js:491` */
  proto.removeSocket = function removeSocket(s, opts): void {
    const options: Options | undefined = opts;
    const name = this.getName(options);
    const sets = [this.sockets];
    // If the socket was destroyed, remove it from the free buffers too.
    if (!s.writable) sets.push(this.freeSockets);
    for (const sockets of sets) {
      const list = sockets[name];
      if (!list) continue;
      const index = list.indexOf(s);
      if (index !== -1) {
        list.splice(index, 1);
        if (list.length === 0) delete sockets[name];
      }
    }
    startNext(this, name, opts);
  };

  /** `_http_agent.js:552`. rifty: no request asks it (no pool); direct calls only. */
  proto.keepSocketAlive = function keepSocketAlive(socket): boolean {
    socket.setKeepAlive(true, this.keepAliveMsecs);
    (socket as Required<AgentSocket>).unref();
    let agentTimeout = (this.options.timeout as number) || 0;
    let canKeepSocketAlive = true;
    if (socket._httpMessage?.res) {
      const keepAliveHint = socket._httpMessage.res.headers['keep-alive'] as string | undefined;
      if (keepAliveHint) {
        const hint = /^timeout=(\d+)/.exec(keepAliveHint)?.[1];
        if (hint) {
          let serverHintTimeout = Number.parseInt(hint) * 1000 - this.agentKeepAliveTimeoutBuffer;
          serverHintTimeout = serverHintTimeout > 0 ? serverHintTimeout : 0;
          if (serverHintTimeout === 0) canKeepSocketAlive = false;
          else if (serverHintTimeout < agentTimeout) agentTimeout = serverHintTimeout;
        }
      }
    }
    if (socket.timeout !== agentTimeout) socket.setTimeout(agentTimeout);
    return canKeepSocketAlive;
  };

  /** `_http_agent.js:588`. rifty: no request asks it (no pool); direct calls only. */
  proto.reuseSocket = function reuseSocket(socket, req): void {
    socket.removeListener('error', freeSocketErrorListener as never);
    req.reusedSocket = true;
    (socket as Required<AgentSocket>).ref();
  };

  /** `_http_agent.js:595` */
  proto.destroy = function destroy(): void {
    for (const set of [this.freeSockets, this.sockets])
      for (const key of Object.keys(set)) for (const s of set[key] ?? []) s.destroy();
  };

  return Agent as unknown as AgentConstructor;
}

/** Bound under another local name: a top-level `Agent` makes a bundler rename Node's `function AgentInstance`. */
const HttpAgent: AgentConstructor = /* @__PURE__ */ defineAgent();
export { HttpAgent as Agent };
