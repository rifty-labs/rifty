/**
 * `node:https` — client `request`/`get` over the page's TLS-validated `fetch`
 * (ADR-0181): the `node:http` client with `https.globalAgent` as default agent.
 * The agent decides the connection as in Node; a TLS one to an external host rides
 * the fetch, everything the transport cannot deliver (TLS options, a loopback TLS
 * target) is the request's `NotImplementedError` where Node connects (ADR-0600).
 * `https.Server` is a class to check against; making one throws: no in-browser TLS server (ADR-0010 ceiling).
 */
import { NotImplementedError } from '@riftydev/io';
import {
  type ClientRequest,
  type ClientResponse,
  type RequestOptions,
  httpGlobalAgent,
  requestWithAgent,
} from './http/client.ts';
import { HttpServer, type HttpServerConstructor } from './http/server.ts';
import { HttpsAgent as Agent } from './https-agent.ts';
import { Server as NetServer, inheritServer } from './net.ts';

type HttpsCallback = (res: ClientResponse) => void;
type HttpsUrlInput = string | URL;

type HttpsRequestOptions = RequestOptions & Record<string, unknown>;

/** `https.js:634`: Node's default https agent; assignable, read per request. */
const globalAgent = /* @__PURE__ */ new Agent({
  keepAlive: true,
  scheduling: 'lifo',
  timeout: 5000,
});

function tlsCeiling(feature: string, hint: string): never {
  throw new NotImplementedError(`node:https.${feature}`, hint);
}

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

function refuseTlsServer(): never {
  return tlsCeiling(
    'createServer',
    'TLS termination is not available in the browser — there is no in-browser HTTPS server (use http and rely on page TLS, or https.request/get for client calls)',
  );
}

/** Node's `https.Server`: what programs check `instanceof` against (Apollo Server) and extend at load. */
function defineServer(): HttpServerConstructor {
  function Server(): never {
    return refuseTlsServer();
  }
  const { setTimeout, closeAllConnections, closeIdleConnections } = HttpServer.prototype;
  inheritServer(Server, NetServer);
  Object.assign(Server.prototype, { setTimeout, closeAllConnections, closeIdleConnections });
  return Server as unknown as HttpServerConstructor;
}

const Server = /* @__PURE__ */ defineServer();

export function createServer(..._args: unknown[]): never {
  return refuseTlsServer();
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
