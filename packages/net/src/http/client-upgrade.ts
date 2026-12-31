/**
 * What a WebSocket upgrade of a client is known by, and the way to `client-upgrade-file.ts`, with what it
 * takes from the start bundle.
 */
import {
  Buffer,
  NotImplementedError,
  openHostBroadcastChannel,
  ownTarget,
  unpooledFromString,
} from '@riftydev/io';
import {
  clearTimeout,
  dateNow,
  enterTurn,
  hostWebSocket,
  queueMicrotask,
  setTimeout,
  turnEvents,
} from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { REALM, channelHeld, holdRealm, onRealmDeath } from '../cross-realm/realm-life.ts';
import type { PortAnswer } from '../port-exchange.ts';
import { LoopHandle } from '../registry.ts';
import { channelNameFor, portChannelNameFor } from '../ws/channel.ts';
import { connResetException } from './client-connection.ts';
import { maxHeaderSize } from './methods.ts';
import { IncomingMessage } from './node-messages.ts';
import { Reply, connectionReset } from './reply.ts';
import {
  WebSocketClientSocket,
  headerOverflow,
  headerOverflowError,
  headerValueOf,
  parseResponseHead,
  switchingHead,
} from './upgrade-socket.ts';

import type { ClientUpgrades, UpgradeBindings } from './client-upgrade-file.ts';

export type { ClientUpgrades };

export function connRefusedError(address: string, port: number): Error {
  return Object.assign(new Error(`connect ECONNREFUSED ${address}:${port}`), {
    errno: -111,
    code: 'ECONNREFUSED',
    syscall: 'connect',
    address,
    port,
  });
}

export function isWebSocketUpgradeHeaders(headers: Record<string, string>): boolean {
  return (
    headerValue(headers, 'upgrade')?.toLowerCase() === 'websocket' &&
    connectionHasToken(headerValue(headers, 'connection'), 'upgrade')
  );
}

export function connectionHasToken(value: string | null | undefined, token: string): boolean {
  return value
    ? value
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .includes(token)
    : false;
}

export interface UpgradeOptions {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly onUpgrade: (response: object, socket: WebSocketClientSocket, head: Uint8Array) => void;
  readonly onFailure: (error: Error) => void;
  /** Its refusing server ended the connection; without it that ends with the refusal. */
  readonly onEnd?: () => void;
}

export interface ClientUpgrade {
  readonly socket: WebSocketClientSocket;
  readonly cleanup: () => void;
}

/** Of a server of the project. */
export interface PortUpgradeOptions extends UpgradeOptions {
  readonly address: string;
  readonly port: number;
  readonly probeTimeoutMs: number;
  readonly method: string;
  readonly target: string;
  /** As the program gave them. */
  readonly sent: readonly (readonly [string, string])[];
  /** The server refused with a response; without one it serves the request as any other. */
  readonly onResponse: (response?: PortAnswer) => void;
}

const webSocket: object = hostWebSocket()?.prototype ?? {};
/** Its heir, with its members as the start bundle found them: the program may replace one. */
const untouched: object = Object.create(webSocket, Object.getOwnPropertyDescriptors(webSocket));
/** Another class in the browser's place keeps its own. */
const webSocketPrototype = (now: object): object => (now === webSocket ? untouched : now);

const bindings: UpgradeBindings = {
  Buffer,
  NotImplementedError,
  openHostBroadcastChannel,
  ownTarget,
  clearTimeout,
  dateNow,
  enterTurn,
  hostWebSocket,
  queueMicrotask,
  setTimeout,
  turnEvents,
  webSocketPrototype,
  AbortController,
  REALM,
  channelHeld,
  holdRealm,
  onRealmDeath,
  LoopHandle,
  channelNameFor,
  portChannelNameFor,
  connResetException,
  IncomingMessage,
  Reply,
  connectionReset,
  WebSocketClientSocket,
  headerOverflow,
  headerOverflowError,
  headerValueOf,
  parseResponseHead,
  switchingHead,
  connRefusedError,
  headerValue,
  isValidWebSocketKey,
  maxHeaderSize,
};
let loaded: ClientUpgrades | undefined;
/** Their file comes over the network with the first handshake; one that did not is asked for again. */
export async function loadUpgrades(): Promise<ClientUpgrades> {
  const { clientUpgrades } = await import('./client-upgrade-file.ts');
  loaded ??= clientUpgrades(bindings);
  return loaded;
}
/** Without a turn once it is here. */
export const upgradesHere = (): ClientUpgrades | undefined => loaded;

export function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

export function isValidWebSocketKey(key: string | undefined): key is string {
  if (!key) return false;
  try {
    return unpooledFromString(key, 'base64').byteLength === 16;
  } catch {
    return false;
  }
}
