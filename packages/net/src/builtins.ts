/**
 * `node:net`, `node:http`, `node:https` as one builtin group. They plug into the registry in
 * `@riftydev/io` from above (ADR-0035): runtime-* must not depend on net.
 */
import { type BuiltinGroup, registerHttpBuiltinFactory, registerHttpTls } from '@riftydev/io';
import { dropClaims, releasePort } from './cross-realm/port-claim.ts';
import { connectHttp, hasIntent } from './http/agent-connect.ts';
import { requestWithAgent } from './http/client.ts';
import http from './http/index.ts';
import { connectOptions, registryConnect } from './http/registry-socket.ts';
import {
  HttpServer as BaseHttpServer,
  type RequestListener,
  type ServerOptions,
  assertSupportedServerOptions,
} from './http/server.ts';
import https from './https.ts';
import net, { type HttpFramedSocket, Server as BaseNetServer } from './net.ts';
import {
  type PortRegistrationOwner,
  bindPortRegistrationOwner,
  isPortRegisteredBy,
  listPorts,
  unregisterPort,
} from './registry.ts';

export const netBuiltins: BuiltinGroup = {
  builtins: {
    net: () => net,
    http: () => http,
    // `https` client `request`/`get` route over the page fetch (ADR-0181); the
    // TLS server/socket surface (`createServer`/`Agent`/TLS opts) still throws —
    // ADR-0010 ceiling. Imports always resolve.
    https: () => https,
  },
  install() {
    // Node's `http.Server` name (`[Server]` in a MaxListeners warning; the export stays `HttpServer`).
    // Here, not beside the class: a top-level statement there keeps the class — and node:events with
    // it — in every bundle that imports net (the SDK document entry's io budget).
    Object.defineProperty(BaseHttpServer, 'name', { value: 'Server', configurable: true });

    registerHttpBuiltinFactory(guestHttpBuiltins);
    registerHttpTls((...args) => {
      const options = connectOptions(args, true);
      if (!hasIntent(options)) {
        const socket = registryConnect(options, true, args.at(-1));
        if (socket) return socket;
      }
      return connectHttp(options, true);
    });
  },
};

type Namespace = Record<string, unknown>;

/** Node pre_execution: the flag is startup-only. Any initial proxy loads http;
 * otherwise the agent parses proxyEnv on first require. https loads separately. */
function guestHttpBuiltins(readEnv: () => Record<string, string | undefined>) {
  const env = readEnv();
  const useProxy = env.NODE_USE_ENV_PROXY === '1';
  let httpAgent: unknown;
  const defaultHttp = () => httpAgent;
  function makeAgent(secure: boolean) {
    const Agent = secure ? https.Agent : http.Agent;
    return new Agent({
      keepAlive: true,
      scheduling: 'lifo',
      timeout: 5000,
      proxyEnv: useProxy ? readEnv() : undefined,
    });
  }
  if (useProxy && (env.http_proxy || env.HTTP_PROXY || env.https_proxy || env.HTTPS_PROXY))
    httpAgent = makeAgent(false);
  function create(secure: boolean, source: Namespace): Namespace {
    if (!plain) httpAgent ??= makeAgent(false);
    const ns: Namespace = Object.defineProperties({}, Object.getOwnPropertyDescriptors(source));
    Object.defineProperty(
      ns,
      'globalAgent',
      secure
        ? { configurable: true, enumerable: true, writable: true, value: makeAgent(true) }
        : {
            configurable: true,
            enumerable: true,
            get: defaultHttp,
            set: (value: unknown) => {
              httpAgent = value;
            },
          },
    );
    const httpsAgent = secure ? () => ns.globalAgent : undefined;
    type Args = Parameters<typeof http.request>;
    function request(input: Args[0], options?: Args[1], cb?: Args[2]) {
      return requestWithAgent(defaultHttp, readEnv, httpsAgent, input, options, cb);
    }
    function get(input: Args[0], options?: Args[1], cb?: Args[2]) {
      const req = request(input, options, cb);
      req.end();
      return req;
    }
    // https.js accepts a variadic request, HTTP and both get functions take three arguments.
    const methods = secure
      ? { request: (...args: Args) => request(...args), get }
      : { request, get };
    return Object.assign(ns, methods);
  }
  let plain: Namespace | undefined;
  let secure: Namespace | undefined;
  return (id: string, source: Namespace): Namespace => {
    if (id === 'node:https') {
      if (source !== https) return source;
      secure ??= create(true, source);
      return secure;
    }
    if (source !== http && !ResidentHttp.is(source)) return source;
    plain ??= create(false, source);
    return plain;
  };
}

// Only our server-owner facade needs guest-local clients. Other overrides are complete.
class ResidentHttp {
  [key: string]: unknown;
  #resident = true;
  static is(source: Namespace): boolean {
    return #resident in source;
  }
}

function createOwnedHttpBuiltin(owner: PortRegistrationOwner): Record<string, unknown> {
  class HttpServer extends BaseHttpServer {
    constructor(handler?: RequestListener) {
      super(handler);
      bindPortRegistrationOwner(this, owner);
    }
  }
  Object.defineProperty(HttpServer, 'name', {
    value: BaseHttpServer.name,
    configurable: true,
  });
  function createServer(
    optionsOrHandler?: ServerOptions | RequestListener,
    maybeHandler?: RequestListener,
  ): HttpServer {
    const handler = typeof optionsOrHandler === 'function' ? optionsOrHandler : maybeHandler;
    if (typeof optionsOrHandler !== 'function') assertSupportedServerOptions(optionsOrHandler);
    return new HttpServer(handler);
  }
  // Descriptors, not values: `globalAgent` stays the module's accessor.
  const local = Object.defineProperties(new ResidentHttp(), Object.getOwnPropertyDescriptors(http));
  return Object.assign(local, { createServer, Server: HttpServer });
}

function createOwnedNetBuiltin(owner: PortRegistrationOwner): Record<string, unknown> {
  class Server extends BaseNetServer {
    constructor(handler?: (socket: HttpFramedSocket) => void) {
      super(handler);
      bindPortRegistrationOwner(this, owner);
    }
  }
  Object.defineProperty(Server, 'name', {
    value: BaseNetServer.name,
    configurable: true,
  });
  function createServer(handler?: (socket: HttpFramedSocket) => void): Server {
    return new Server(handler);
  }
  return { ...net, createServer, Server } as Record<string, unknown>;
}

/** Loader-local node:http/node:net modules carrying one causal bind owner. */
export function createNetBuiltinOverrides(
  owner: PortRegistrationOwner,
): ReadonlyMap<string, Record<string, unknown>> {
  return new Map([
    ['node:http', createOwnedHttpBuiltin(owner)],
    ['node:net', createOwnedNetBuiltin(owner)],
  ]);
}

/** The ports `owner`'s program listens on. */
export function ownedPorts(owner: PortRegistrationOwner): number[] {
  return listPorts().filter((port) => isPortRegisteredBy(port, owner));
}

/** The program ended: the OS closes its ports, those still binding too. */
export function closeOwnedPorts(owner: PortRegistrationOwner): void {
  dropClaims(owner);
  for (const port of ownedPorts(owner)) {
    releasePort(port);
    unregisterPort(port);
  }
}
