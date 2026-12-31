/**
 * The client's end of a WebSocket upgrade: over the port's channel to a server of the project, in this
 * process or another one, or over the host's `WebSocket` to anywhere else. `client-upgrade.ts` loads it with
 * the first handshake.
 */
import type * as io from '@riftydev/io';
import type * as internal from '@riftydev/io/internal';
import type * as webClasses from '@riftydev/io/internal/web-classes';
import type * as realmLife from '../cross-realm/realm-life.ts';
import type * as registry from '../registry.ts';
import type * as channel from '../ws/channel.ts';
import type { WsMessage } from '../ws/in-process.ts';
import type * as connection from './client-connection.ts';
import type * as upgrade from './client-upgrade.ts';
import type { ClientUpgrade, PortUpgradeOptions, UpgradeOptions } from './client-upgrade.ts';
import type * as messages from './node-messages.ts';
import type * as replies from './reply.ts';
import type * as sockets from './upgrade-socket.ts';
import type { WebSocketBridgeFrame } from './upgrade-socket.ts';

export interface UpgradeBindings {
  readonly Buffer: typeof io.Buffer;
  readonly NotImplementedError: typeof io.NotImplementedError;
  readonly openHostBroadcastChannel: typeof io.openHostBroadcastChannel;
  readonly ownTarget: typeof io.ownTarget;
  readonly clearTimeout: typeof internal.clearTimeout;
  readonly dateNow: typeof internal.dateNow;
  readonly enterTurn: typeof internal.enterTurn;
  readonly hostWebSocket: typeof internal.hostWebSocket;
  readonly queueMicrotask: typeof internal.queueMicrotask;
  readonly runTurn: typeof internal.runTurn;
  readonly setTimeout: typeof internal.setTimeout;
  readonly turnEvents: typeof internal.turnEvents;
  readonly AbortController: typeof webClasses.AbortController;
  readonly REALM: typeof realmLife.REALM;
  readonly channelHeld: typeof realmLife.channelHeld;
  readonly holdRealm: typeof realmLife.holdRealm;
  readonly onRealmDeath: typeof realmLife.onRealmDeath;
  readonly LoopHandle: typeof registry.LoopHandle;
  readonly channelNameFor: typeof channel.channelNameFor;
  readonly portChannelNameFor: typeof channel.portChannelNameFor;
  readonly connResetException: typeof connection.connResetException;
  readonly IncomingMessage: typeof messages.IncomingMessage;
  readonly Reply: typeof replies.Reply;
  readonly connectionReset: typeof replies.connectionReset;
  readonly WebSocketClientSocket: typeof sockets.WebSocketClientSocket;
  readonly headerOverflow: typeof sockets.headerOverflow;
  readonly headerOverflowError: typeof sockets.headerOverflowError;
  readonly headerValueOf: typeof sockets.headerValueOf;
  readonly parseResponseHead: typeof sockets.parseResponseHead;
  readonly switchingHead: typeof sockets.switchingHead;
  readonly connRefusedError: typeof upgrade.connRefusedError;
  readonly headerValue: typeof upgrade.headerValue;
  readonly isValidWebSocketKey: typeof upgrade.isValidWebSocketKey;
  readonly maxHeaderSize: number;
}

export interface ClientUpgrades {
  openWebSocketClientUpgrade(opts: PortUpgradeOptions): ClientUpgrade;
  openNativeWebSocketClientUpgrade(opts: UpgradeOptions): ClientUpgrade;
}

export function clientUpgrades({
  Buffer,
  NotImplementedError,
  openHostBroadcastChannel,
  ownTarget,
  clearTimeout,
  dateNow,
  enterTurn,
  hostWebSocket,
  queueMicrotask,
  runTurn,
  setTimeout,
  turnEvents,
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
}: UpgradeBindings): ClientUpgrades {
  type WebSocketClientSocket = sockets.WebSocketClientSocket;
  type Reply = replies.Reply;
  /** To a server of this process or of another one: only its owner answers on the port's channel. */
  function openWebSocketClientUpgrade(opts: PortUpgradeOptions): ClientUpgrade {
    const wsUrl = toWebSocketUrl(opts.url);
    const cid = `http-ws-${dateNow().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const key = headerValue(opts.headers, 'sec-websocket-key');
    if (!isValidWebSocketKey(key)) {
      throw new Error('WebSocket client upgrade missing a valid Sec-WebSocket-Key header');
    }
    const protocols = splitHeaderList(headerValue(opts.headers, 'sec-websocket-protocol'));
    const channels = [...new Set([channelNameFor(wsUrl), portChannelNameFor(wsUrl)])].map((name) =>
      openHostBroadcastChannel(name),
    );
    let activeChannel: BroadcastChannel | null = null;
    let accepted = false;
    let opened = false;
    let closed = false;
    let reply: Reply | undefined;
    let timer: ReturnType<typeof setTimeout>;
    // As in `requestSiblingRealm`: the lock tells whether a server is there, not the clock.
    // One that began to listen after the dial never got its `open`: Node had refused by then.
    const server = portChannelNameFor(wsUrl);
    const listened = channelHeld(server);
    const ask = (): void => {
      timer = setTimeout(async () => {
        const held = (await listened) && (await channelHeld(server));
        if (accepted || closed) return;
        if (held) {
          post({ type: 'probe', cid, passed: true });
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
    const socket = new WebSocketClientSocket({
      cid,
      handle: new LoopHandle(),
      sendBridgeFrame: post,
    });
    const over = new AbortController();
    /** The server is gone without a 101; what came of its refusal was the whole of it. */
    const left = (error: Error): void => {
      cleanup();
      if (reply) {
        reply.end();
        opts.onEnd?.();
      } else opts.onFailure(error);
    };
    const serverDied = (): void => {
      if (opened) {
        cleanup();
        WebSocketClientSocket.receiveClose(socket, 1006);
      } else left(connectionReset());
    };
    const cleanup = (): void => {
      if (closed) return;
      // Given up before an answer: a server that still ponders the upgrade learns it.
      if (!opened) socket.destroy();
      closed = true;
      clearTimeout(timer);
      for (const channel of channels) {
        channel.removeEventListener('message', onMessage);
        channel.close();
      }
    };

    const closeInactiveChannels = (): void => {
      for (const channel of channels) {
        if (channel === activeChannel) continue;
        channel.removeEventListener('message', onMessage);
        const left = {
          type: 'close',
          cid,
          code: 1006,
          from: 'client',
        } satisfies WebSocketBridgeFrame;
        channel.postMessage(left);
        channel.close();
      }
    };

    /** Read as any answer of a server is. */
    const refused = (bytes: Uint8Array): void => {
      if (!reply) {
        reply = new Reply(opts.method, 64 * 1024, {
          whole: opts.onEnd ? () => {} : cleanup,
          gone: cleanup,
        });
        reply.response.then(opts.onResponse, opts.onFailure);
      }
      try {
        reply.write(bytes);
      } catch (err) {
        cleanup();
        opts.onFailure(err as Error);
      }
    };

    const onMessage = (event: MessageEvent): void => {
      if (closed) return; // put off behind a tick that gave it up (`turn-events`)
      const frame = event.data as WebSocketBridgeFrame;
      if (!frame || frame.cid !== cid) return;
      if (frame.type === 'accept' && frame.realm !== undefined) {
        // The server is there; how long its handshake takes is the program's matter.
        accepted = true;
        clearTimeout(timer);
        onRealmDeath(frame.realm, over.signal, serverDied);
        return;
      }
      if ((frame.type === 'reply' || (frame.type === 'open-ack' && !reply)) && !opened) {
        accepted = true;
        clearTimeout(timer);
        if (!activeChannel) {
          activeChannel = event.currentTarget as BroadcastChannel;
          closeInactiveChannels();
        }
        if (frame.type === 'reply' && frame.data instanceof Uint8Array) {
          refused(frame.data);
          return;
        }
        const head =
          typeof frame.data === 'string' ? frame.data : switchingHead(key, frame.protocol);
        const { statusMessage, raw } = parseResponseHead(head);
        if (headerOverflow(statusMessage, raw, maxHeaderSize)) {
          cleanup();
          opts.onFailure(headerOverflowError());
          return;
        }
        opened = true;
        opts.onUpgrade(upgradeResponse(statusMessage, raw, socket), socket, Buffer.alloc(0));
        return;
      }
      if (frame.type === 'plain' && !opened) {
        cleanup();
        opts.onResponse();
        return;
      }
      if (frame.type === 'msg' && opened && frame.data !== undefined) {
        WebSocketClientSocket.receive(socket, frame.data, frame.opcode);
        return;
      }
      if (frame.type === 'close' && frame.from === 'server') {
        if (opened) {
          if (frame.code === 1006) over.abort();
          WebSocketClientSocket.receiveClose(socket, frame.code ?? 1000, frame.reason ?? '');
          cleanup();
        } else left(connResetException('socket hang up'));
      }
    };

    for (const channel of channels) ownTarget(channel).addEventListener('message', onMessage);
    void holdRealm().then(() => {
      if (closed) return;
      post({
        type: 'open',
        cid,
        url: wsUrl,
        method: opts.method,
        target: opts.target,
        // The bridge has no compression: its server gets no offer of it (`net/ws-permessage-deflate`).
        headers: opts.sent
          .filter(([name]) => !/^sec-websocket-extensions$/i.test(name))
          .flatMap(([name, value]) => [name, headerValueOf(value)]),
        protocols,
        realm: REALM,
        passed: true,
      });
      ask();
    });
    socket.once('close', () => {
      cleanup();
      // Not at a Close: its server can still die on a client that has not read it.
      over.abort();
    });
    return { socket, cleanup };
  }

  function openNativeWebSocketClientUpgrade(opts: UpgradeOptions): ClientUpgrade {
    const WebSocket = hostWebSocket();
    if (WebSocket === undefined) {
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
    const cid = `http-native-ws-${dateNow().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let opened = false;
    let closed = false;
    /** Its `end()` before a Close: the server's answer is its FIN, no frame. */
    let shut = false;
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
    // The socket's hold, not the browser's socket's life: that one may wait for a server that reads nothing.
    const handle = native.hold;
    const socket = new WebSocketClientSocket({
      cid,
      handle,
      sendBridgeFrame: sendNative,
      shutdown: () => {
        shut = true;
        sendNative({ type: 'close', cid, from: 'client' });
      },
    });

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      handle?.end();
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
      opened = true;
      const { statusMessage, raw } = parseResponseHead(switchingHead(key, native.protocol));
      opts.onUpgrade(upgradeResponse(statusMessage, raw, socket), socket, Buffer.alloc(0));
    };

    // A turn, as Node's read: what a listener throws is uncaught, ahead of its ticks. Opened here:
    // `turn-events` throws an error on, and its report loses the place.
    const onMessage = ({ data }: MessageEvent<unknown>): void => {
      if (typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        enterTurn(() => WebSocketClientSocket.receive(socket, data as WsMessage));
        return;
      }
      // The program replaced `binaryType` of the browser's prototype.
      void normaliseNativeWebSocketMessage(data).then(
        (whole) => runTurn(() => WebSocketClientSocket.receive(socket, whole)),
        (err) => socket.destroy(err as Error),
      );
    };
    turnEvents.opensOwnTurn.add(onMessage);

    const onClose = (event: CloseEvent): void => {
      if (!opened) {
        onError();
        return;
      }
      if (shut) WebSocketClientSocket.receiveClose(socket, 1006);
      else WebSocketClientSocket.receiveClose(socket, event.code, event.reason);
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
    ownTarget(native).addEventListener('message', onMessage);
    native.addEventListener('close', onClose);
    native.addEventListener('error', onError);
    socket.once('close', cleanup);
    return { socket, cleanup };
  }

  function upgradeResponse(statusMessage: string, raw: string[], socket: WebSocketClientSocket) {
    const res = new IncomingMessage(socket);
    Object.assign(res, { statusCode: 101, statusMessage, upgrade: true, method: null });
    Object.assign(res, { httpVersion: '1.1', httpVersionMajor: 1, httpVersionMinor: 1 });
    res._addHeaderLines(raw, raw.length);
    res.complete = true;
    res.push(null);
    return res;
  }

  function toNativeWebSocketPayload(data: WsMessage): string | ArrayBuffer {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) return data;
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }

  async function normaliseNativeWebSocketMessage(data: unknown): Promise<WsMessage> {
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

  function splitHeaderList(value: string | undefined): readonly string[] {
    if (!value) return [];
    return value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }

  return { openWebSocketClientUpgrade, openNativeWebSocketClientUpgrade };
}
