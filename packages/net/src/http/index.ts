/**
 * Barrel for the streaming `@riftydev/net` HTTP layer (ADR-0017 phase 1) and
 * owner of the `node:http` module object.
 */
import { Agent } from './agent.ts';
import { clientRequestClass } from './client-request-class.ts';
import { get, httpGlobalAgent, request } from './client.ts';
import { METHODS, maxHeaderSize } from './methods.ts';
import {
  IncomingMessage,
  OutgoingMessage,
  STATUS_CODES,
  ServerResponse,
  validateHeaderName,
  validateHeaderValue,
} from './node-messages.ts';
import { HttpServer, connectionListener, createServer } from './server.ts';

export { IncomingMessageFromFetch } from './request.ts';
export { IncomingMessage, OutgoingMessage, STATUS_CODES, ServerResponse } from './node-messages.ts';
export { METHODS, maxHeaderSize } from './methods.ts';
export { ClientRequest, get, request } from './client.ts';
export { HttpServer, createServer } from './server.ts';
export { WebSocketUpgradeSocket } from './upgrade-socket.ts';
export type { WebSocketBridgeFrame, WebSocketUpgradeSocketOptions } from './upgrade-socket.ts';

const { CloseEvent, MessageEvent } = globalThis;
/** Its `constructor` is the realm's wrapper once there is one, whatever the program puts on the global. */
const WebSocketPrototype = globalThis.WebSocket?.prototype;

const http = {
  _connectionListener: connectionListener,
  createServer,
  request,
  get,
  Server: HttpServer,
  ClientRequest: /* @__PURE__ */ clientRequestClass(httpGlobalAgent.get, undefined),
  IncomingMessage,
  OutgoingMessage,
  ServerResponse,
  validateHeaderName,
  validateHeaderValue,
  STATUS_CODES,
  METHODS,
  maxHeaderSize,
  Agent,
  get globalAgent(): unknown {
    return httpGlobalAgent.get();
  },
  set globalAgent(value: unknown) {
    httpGlobalAgent.set(value);
  },
  // Node's are the globals too.
  get WebSocket(): unknown {
    return WebSocketPrototype?.constructor;
  },
  get CloseEvent(): unknown {
    return CloseEvent;
  },
  get MessageEvent(): unknown {
    return MessageEvent;
  },
};
export default http;
