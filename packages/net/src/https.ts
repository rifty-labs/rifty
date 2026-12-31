/**
 * `node:https` — client `request`/`get` over the page's TLS-validated `fetch`
 * (ADR-0181): the `node:http` client with `https.globalAgent` as default agent.
 * The agent decides the connection as in Node; a TLS one to an external host rides
 * the fetch, and what that cannot deliver (TLS options) is the request's `NotImplementedError`
 * (ADR-0600). One to a program of the project, and `https.Server`, is Node's own TLS (ADR-0739).
 */
import { type HttpExchange, isLoopbackHost, loadBuiltin } from '@riftydev/io';
import { invalidArgType } from './http/client-headers.ts';
import {
  type ClientRequest,
  type ClientResponse,
  type RequestOptions,
  httpGlobalAgent,
  requestWithAgent,
} from './http/client.ts';
import { exchangeHttp } from './http/exchange.ts';
import {
  HttpServer,
  type HttpServerConstructor,
  type RequestListener,
  checkConnections,
  connectionListener,
  kConnections,
  storeHttpOptions,
} from './http/server.ts';
import { WebSocketUpgradeSocket } from './http/upgrade-socket.ts';
import { HttpsAgent as Agent } from './https-agent.ts';
import { askTls, askTlsForPage, isPageRequest } from './https-page.ts';
import {
  Server as NetServer,
  type ServerOptions,
  inheritServer,
  portChanged,
  serveRequest,
} from './net.ts';
import { responseOf } from './port-exchange.ts';

type Options = Record<string, unknown>;
type HttpsCallback = (res: ClientResponse) => void;
type HttpsUrlInput = string | URL;

type HttpsRequestOptions = RequestOptions & Record<string, unknown>;

/** `https.js:634`: Node's default https agent; assignable, read per request. */
const globalAgent = /* @__PURE__ */ new Agent({
  keepAlive: true,
  scheduling: 'lifo',
  timeout: 5000,
});

export function request(
  urlOrOpts: HttpsUrlInput | HttpsRequestOptions,
  optsOrCb?: HttpsRequestOptions | HttpsCallback,
  maybeCb?: HttpsCallback,
): ClientRequest {
  return requestWithAgent(
    httpGlobalAgent.get,
    undefined,
    () => https.globalAgent,
    urlOrOpts,
    optsOrCb,
    maybeCb,
  );
}

export function get(
  urlOrOpts: HttpsUrlInput | HttpsRequestOptions,
  optsOrCb?: HttpsRequestOptions | HttpsCallback,
  maybeCb?: HttpsCallback,
): ClientRequest {
  const req = request(urlOrOpts, optsOrCb, maybeCb);
  req.end();
  return req;
}

/** `request`, whatever stands in its place in `https`. */
const ask = request;

/** Global `fetch` to an `https:` host: a program of the project, or the outside. */
export const exchangeHttps: HttpExchange = async (request) => {
  const { hostname, port } = new URL(request.url);
  if (!isLoopbackHost(hostname)) return exchangeHttp(request);
  const to = { host: hostname.replace(/^\[|\]$/g, ''), port: Number(port || 443) };
  const own = (options: object) => ask(options as HttpsRequestOptions);
  return responseOf(await askTls(to, request, globalAgent, own));
};

/** `https.js` `Server`: Node's `tls.Server`, its connections read as an `http.Server`'s bytes (ADR-0739). */
function defineServer(): HttpServerConstructor {
  /** Read with the first server: `tls.Server` is in `node-crypto.wasm`. */
  let tlsServer: { prototype: object } | undefined;
  function Server(
    this: HttpServer,
    options?: ServerOptions | RequestListener | null,
    requestListener?: RequestListener,
  ): HttpServer | undefined {
    if (!(this instanceof Server))
      return new (Server as unknown as HttpServerConstructor)(options, requestListener);
    const listener = typeof options === 'function' ? options : requestListener;
    const opts = (typeof options === 'function' ? {} : (options ?? {})) as ServerOptions & Options;
    if (typeof opts !== 'object' || Array.isArray(opts))
      throw invalidArgType('options', 'of type object', opts);
    const { ALPNProtocols, ALPNCallback } = opts;
    if (!tlsServer) {
      tlsServer = (loadBuiltin('tls') as { Server: { prototype: object } }).Server;
      Object.setPrototypeOf(Server.prototype, tlsServer.prototype);
      Object.setPrototypeOf(Server, tlsServer);
    }
    storeHttpOptions(this, opts);
    const alpn = ALPNProtocols || ALPNCallback ? undefined : ['http/1.1'];
    Reflect.apply(tlsServer as never, this, [
      { noDelay: true, ALPNProtocols: alpn, ...opts },
      connectionListener,
    ]);
    // A page's WebSocket comes past TLS: nothing there to decrypt. The program hears of it all the same.
    const [encrypt] = this.listeners('connection') as ((socket: object) => void)[];
    if (encrypt) {
      this.removeListener('connection', encrypt as never);
      this.on('connection', ((socket: object) => {
        if (!(socket instanceof WebSocketUpgradeSocket)) encrypt.call(this, socket);
      }) as never);
    }
    this.httpAllowHalfOpen = false;
    if (listener) this.on('request', listener as never);
    this.on('tlsClientError', ((error: Error, socket: { destroy(error: Error): void }) => {
      if (!this.emit('clientError', error, socket as never)) socket.destroy(error);
    }) as never);
    this.timeout = 0;
    this.maxHeadersCount = null;
    this[kConnections] = new Set();
    this.on('listening', checkConnections as never);
    return undefined;
  }
  inheritServer(Server, NetServer);
  const { setTimeout, closeAllConnections, closeIdleConnections, close } = HttpServer.prototype;
  Object.assign(Server.prototype, { setTimeout, closeAllConnections, closeIdleConnections, close });
  const proto = Server.prototype as HttpServer;
  // A page's WebSocket comes as an upgrade, past TLS.
  proto[portChanged] = HttpServer.prototype[portChanged];
  let agent: Agent | undefined;
  proto[serveRequest] = function servePage(request) {
    if (!isPageRequest(request)) return NetServer.prototype[serveRequest].call(this, request);
    // Chromium's connections to a host: a request goes again at most once more than it keeps of them.
    agent ??= new Agent({ keepAlive: true, maxFreeSockets: 6 });
    // The certificate is taken as it is: the user opens their own project.
    const to = { host: 'localhost', port: this._handle?.port ?? 0, rejectUnauthorized: false };
    return askTlsForPage(to, request, agent, (options) => ask(options as HttpsRequestOptions));
  };
  return Server as unknown as HttpServerConstructor;
}

const Server = /* @__PURE__ */ defineServer();

export function createServer(
  options?: ServerOptions | RequestListener | null,
  requestListener?: RequestListener,
): HttpServer {
  return new Server(options, requestListener);
}

const https = {
  request,
  get,
  createServer,
  Server,
  Agent,
  globalAgent,
};

export { globalAgent, Agent, Server };
export default https;
