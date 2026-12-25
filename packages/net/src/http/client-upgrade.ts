/**
 * The client's end of a WebSocket upgrade: over the port's channel to a server of the project, in this
 * process or another one, or over the host's `WebSocket` to anywhere else.
 */
import {
  Buffer,
  NotImplementedError,
  openHostBroadcastChannel,
  unpooledFromString,
} from '@riftydev/io';
import { REALM, holdRealm, onRealmDeath, portHeld } from '../cross-realm/realm-life.ts';
import { getHandler, holdLoop } from '../registry.ts';
import { channelNameFor, portChannelNameFor } from '../ws/channel.ts';
import type { WsMessage } from '../ws/in-process.ts';
import { connResetException } from './client-connection.ts';
import { connectionReset } from './reply.ts';
import {
  HANDSHAKE_REFUSALS,
  type WebSocketBridgeFrame,
  WebSocketClientSocket,
  createWebSocketAccept,
} from './upgrade-socket.ts';

export function connRefusedError(address: string, port: number): Error {
  return Object.assign(new Error(`connect ECONNREFUSED ${address}:${port}`), {
    code: 'ECONNREFUSED',
    errno: -111,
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

interface UpgradeOptions {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly onUpgrade: (response: object, socket: WebSocketClientSocket, head: Uint8Array) => void;
  readonly onFailure: (error: Error) => void;
  /** Aborted when the request's socket is destroyed. */
  readonly signal: AbortSignal;
}

/** Holds its process, as a socket's handle does, until `unref()`, EOF or its end. */
class HeldClientSocket extends WebSocketClientSocket {
  #over = false;
  #release: (() => void) | undefined = holdLoop();

  constructor(options: ConstructorParameters<typeof WebSocketClientSocket>[0]) {
    super(options);
    this.once('end', () => this.#end());
  }

  override ref(): this {
    if (!this.#over) this.#release ??= holdLoop();
    return this;
  }

  override unref(): this {
    this.#release?.();
    this.#release = undefined;
    return this;
  }

  override _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    this.#end();
    super._destroy(err, cb);
  }

  #end(): void {
    this.#over = true;
    this.#release?.();
    this.#release = undefined;
  }
}

/** To a server of this process or of another one: only its owner answers on the port's channel. */
export function openWebSocketClientUpgrade(
  opts: UpgradeOptions & {
    readonly address: string;
    readonly port: number;
    readonly probeTimeoutMs: number;
  },
): {
  readonly socket: WebSocketClientSocket;
  readonly cleanup: () => void;
} {
  const wsUrl = toWebSocketUrl(opts.url);
  const cid = `http-ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const key = headerValue(opts.headers, 'sec-websocket-key');
  if (!isValidWebSocketKey(key)) {
    throw new Error('WebSocket client upgrade missing a valid Sec-WebSocket-Key header');
  }
  const protocols = splitHeaderList(headerValue(opts.headers, 'sec-websocket-protocol'));
  const origin = headerValue(opts.headers, 'origin');
  const channels = [...new Set([channelNameFor(wsUrl), portChannelNameFor(wsUrl)])].map((name) =>
    openHostBroadcastChannel(name),
  );
  let activeChannel: BroadcastChannel | null = null;
  let accepted = false;
  let opened = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  // As in `dispatchCrossRealmLoopback`: the port's holder tells who is there, not the clock.
  const ask = (): void => {
    timer = setTimeout(async () => {
      const held = getHandler(opts.port) !== null || (await portHeld(opts.port));
      if (accepted || closed) return;
      if (held) {
        post({ type: 'probe', cid });
        ask();
      } else {
        cleanup();
        opts.onFailure(connRefusedError(opts.address, opts.port));
      }
    }, opts.probeTimeoutMs);
  };

  const post = (frame: WebSocketBridgeFrame): void => {
    if (closed) return;
    const targets = activeChannel ? [activeChannel] : channels;
    for (const channel of targets) channel.postMessage(frame);
  };
  const socket = new HeldClientSocket({ cid, sendBridgeFrame: post });
  const over = new AbortController();
  const serverDied = (): void => {
    cleanup();
    if (opened) WebSocketClientSocket.receiveClose(socket, 1006);
    else opts.onFailure(connectionReset());
  };
  const cleanup = (): void => {
    if (closed) return;
    // Given up before an answer: a server that still ponders the upgrade learns it.
    if (!opened) socket.destroy();
    closed = true;
    clearTimeout(timer);
    over.abort();
    for (const channel of channels) {
      channel.removeEventListener('message', onMessage);
      channel.close();
    }
  };

  const closeInactiveChannels = (): void => {
    for (const channel of channels) {
      if (channel === activeChannel) continue;
      channel.removeEventListener('message', onMessage);
      channel.close();
    }
  };

  const onMessage = (event: MessageEvent): void => {
    const frame = event.data as WebSocketBridgeFrame;
    if (!frame || frame.cid !== cid) return;
    if (frame.type === 'accept' && frame.realm !== undefined) {
      // The server is there; how long its handshake takes is the program's matter.
      accepted = true;
      clearTimeout(timer);
      onRealmDeath(frame.realm, over.signal, serverDied);
      return;
    }
    if (frame.type === 'open-ack' && !opened) {
      accepted = opened = true;
      clearTimeout(timer);
      activeChannel =
        channels.find((channel) => channel === event.currentTarget) ??
        activeChannel ??
        channels[0] ??
        null;
      closeInactiveChannels();
      const responseHeaders: Record<string, string> = {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-accept': createWebSocketAccept(key),
      };
      if (frame.protocol) responseHeaders['sec-websocket-protocol'] = frame.protocol;
      opts.onUpgrade(
        {
          statusCode: 101,
          statusMessage: 'Switching Protocols',
          headers: responseHeaders,
        },
        socket,
        Buffer.alloc(0),
      );
      return;
    }
    if (frame.type === 'msg' && opened && frame.data !== undefined) {
      WebSocketClientSocket.receive(socket, frame.data, frame.opcode);
      return;
    }
    if (frame.type === 'close' && frame.from === 'server') {
      if (!opened) {
        cleanup();
        const reason = frame.reason || 'websocket upgrade rejected';
        // The bridge carries no refusal's status: no error code of Node's fits one.
        opts.onFailure(
          HANDSHAKE_REFUSALS.has(reason) ? new Error(reason) : connResetException(reason),
        );
        return;
      }
      WebSocketClientSocket.receiveClose(socket, frame.code ?? 1000, frame.reason ?? '');
      cleanup();
    }
  };

  for (const channel of channels) channel.addEventListener('message', onMessage);
  opts.signal.addEventListener(
    'abort',
    () => {
      socket.destroy();
      cleanup();
    },
    { signal: over.signal },
  );
  ask();
  void holdRealm().then(() =>
    post({
      type: 'open',
      cid,
      url: wsUrl,
      ...(origin === undefined ? {} : { origin }),
      key,
      protocols,
      realm: REALM,
    }),
  );
  socket.once('close', cleanup);
  return { socket, cleanup };
}

export function openNativeWebSocketClientUpgrade(opts: UpgradeOptions): {
  readonly socket: WebSocketClientSocket;
  readonly cleanup: () => void;
} {
  if (typeof WebSocket === 'undefined') {
    throw new NotImplementedError(
      'net.websocket.native-client',
      'external WebSocket egress requires the browser/worker WebSocket primitive',
    );
  }
  const wsUrl = toWebSocketUrl(opts.url);
  const key = headerValue(opts.headers, 'sec-websocket-key');
  if (!isValidWebSocketKey(key)) {
    throw new Error('WebSocket client upgrade missing a valid Sec-WebSocket-Key header');
  }
  const protocols = splitHeaderList(headerValue(opts.headers, 'sec-websocket-protocol'));
  const cid = `http-native-ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let opened = false;
  let closed = false;
  const native = new WebSocket(wsUrl, [...protocols]);
  native.binaryType = 'arraybuffer';

  const sendNative = (frame: WebSocketBridgeFrame): void => {
    if (closed) return;
    if (frame.type === 'msg') {
      if (frame.opcode === 0x9 || frame.opcode === 0xa) {
        const err = new NotImplementedError(
          'net.websocket.native-client-control-frame',
          'browser WebSocket egress cannot originate ping/pong control frames',
        );
        queueMicrotask(() => socket.destroy(err));
        return;
      }
      if (native.readyState !== WebSocket.OPEN) return;
      if (frame.data !== undefined) native.send(toNativeWebSocketPayload(frame.data));
      return;
    }
    if (frame.type === 'close' && frame.from === 'client') {
      try {
        if (frame.code === undefined || frame.code === 1005 || frame.code === 1006) {
          native.close();
        } else {
          native.close(frame.code, frame.reason ?? '');
        }
      } catch (err) {
        queueMicrotask(() => socket.destroy(err as Error));
      }
    }
  };
  const socket = new WebSocketClientSocket({ cid, sendBridgeFrame: sendNative });

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    native.removeEventListener('open', onOpen);
    native.removeEventListener('message', onMessage);
    native.removeEventListener('close', onClose);
    native.removeEventListener('error', onError);
    if (native.readyState === WebSocket.CONNECTING || native.readyState === WebSocket.OPEN) {
      try {
        native.close();
      } catch {
        /* already closing/closed */
      }
    }
  };

  const onOpen = (): void => {
    if (opts.signal.aborted) {
      cleanup();
      return;
    }
    opened = true;
    const responseHeaders: Record<string, string> = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-accept': createWebSocketAccept(key),
    };
    if (native.protocol) responseHeaders['sec-websocket-protocol'] = native.protocol;
    opts.onUpgrade(
      {
        statusCode: 101,
        statusMessage: 'Switching Protocols',
        headers: responseHeaders,
      },
      socket,
      Buffer.alloc(0),
    );
  };

  const onMessage = (event: MessageEvent): void => {
    if (opts.signal.aborted) return;
    void normaliseNativeWebSocketMessage(event.data).then(
      (data) => WebSocketClientSocket.receive(socket, data),
      (err) => socket.destroy(err as Error),
    );
  };

  const onClose = (event: CloseEvent): void => {
    if (!opened) {
      onError();
      return;
    }
    WebSocketClientSocket.receiveClose(socket, event.code, event.reason);
    cleanup();
  };

  const onError = (): void => {
    const err = new Error('WebSocket connection failed');
    if (!opened) {
      cleanup();
      opts.onFailure(err);
      return;
    }
    socket.destroy(err);
  };

  native.addEventListener('open', onOpen);
  native.addEventListener('message', onMessage);
  native.addEventListener('close', onClose);
  native.addEventListener('error', onError);
  socket.once('close', cleanup);
  return { socket, cleanup };
}

function toNativeWebSocketPayload(data: WsMessage): string | ArrayBuffer {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return data;
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

async function normaliseNativeWebSocketMessage(data: unknown): Promise<WsMessage> {
  if (typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return data as WsMessage;
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return await data.arrayBuffer();
  }
  return String(data);
}

function toWebSocketUrl(url: string): string {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return parsed.href;
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function splitHeaderList(value: string | undefined): readonly string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function isValidWebSocketKey(key: string | undefined): key is string {
  if (!key) return false;
  try {
    return unpooledFromString(key, 'base64').byteLength === 16;
  } catch {
    return false;
  }
}
