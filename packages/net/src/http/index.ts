/**
 * Barrel for the streaming `@riftydev/net` HTTP layer (ADR-0017 phase 1) and
 * owner of the `node:http` module object.
 */
import { Agent } from './agent.ts';
import { get, httpGlobalAgent, request } from './client.ts';
import { METHODS, maxHeaderSize } from './methods.ts';
import {
  IncomingMessage,
  OutgoingMessage,
  ServerResponse,
  validateHeaderName,
  validateHeaderValue,
} from './node-messages.ts';
import { HttpServer, createServer } from './server.ts';
import { STATUS_CODES } from './status-codes.ts';

export { IncomingMessageFromFetch } from './request.ts';
export { IncomingMessage, OutgoingMessage, ServerResponse } from './node-messages.ts';
export { METHODS, maxHeaderSize } from './methods.ts';
export { ClientRequest, get, request } from './client.ts';
export { HttpServer, createServer } from './server.ts';
export { STATUS_CODES } from './status-codes.ts';
export { WebSocketUpgradeSocket } from './upgrade-socket.ts';
export type { WebSocketBridgeFrame, WebSocketUpgradeSocketOptions } from './upgrade-socket.ts';

const http = {
  createServer,
  request,
  get,
  Server: HttpServer,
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
};
export default http;
