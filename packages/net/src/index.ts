export { isLoopbackHost } from '@riftydev/io';
export { connectedRegistry, installHttpRegistry, registryOrigin } from './http/registry-route.ts';
export {
  default as net,
  createServer as createNetServer,
  connect as netConnect,
  createConnection as createNetConnection,
  Server as NetServer,
  HttpFramedSocket,
  Socket,
} from './net.ts';
export {
  default as http,
  createServer as createHttpServer,
  get as httpGet,
  request,
  HttpServer,
  IncomingMessage,
  ServerResponse,
  STATUS_CODES,
  METHODS,
  maxHeaderSize,
} from './http.ts';
export {
  registerPort,
  unregisterPort,
  getHandler,
  isPortRegisteredBy,
  listPorts,
  portsHoldLoop,
  dispatchToPort,
  onRegistryChange,
} from './registry.ts';
export type { PortHandler, PortRegistrationOwner } from './registry.ts';
export type { AddressInfo } from './server-address.ts';
export {
  WebSocket,
  WebSocketServer,
  WebSocketConnection,
  State,
  BridgedWebSocket,
  BridgedWebSocketServer,
  BridgedWebSocketConnection,
  channelNameFor,
  createCrossRealmBridge,
  portChannelNameFor,
  webSocketBridgeClientScript,
} from './ws.ts';
export type {
  CrossRealmBridge,
  WebSocketBridgeClientScriptOptions,
  WebSocketBridgeInstrumentation,
  WsMessage,
} from './ws.ts';

export { bridgeCrossRealmPreview } from './cross-realm/preview-port.ts';
export { leaveRealm } from './cross-realm/realm-life.ts';
export { getPreviewTransportError } from './cross-realm/preview-transport-error.ts';
// ADR-0186 — cross-realm bind-claim window knob (the `listen()` claim defers
// `'listening'` by this long; injectable so single-realm harnesses/tests can run
// it at 0 and deployments can tune the bound). `releasePort` is the `close()`
// counterpart (mirrors the public `unregisterPort`); `claimPort` stays internal
// to `listen`.
export {
  getDefaultClaimWindowMs,
  releasePort,
  setDefaultClaimWindowMs,
} from './cross-realm/port-claim.ts';
export type {
  CrossRealmPortHandler,
  PreviewDispatchStruct,
} from './cross-realm/preview-port.ts';
