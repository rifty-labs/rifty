import { parse } from 'acorn';
import { describe, expect, it, vi } from 'vitest';
import { PreviewCookies } from '../cross-realm/preview-cookies.ts';
import { passSockets } from '../cross-realm/preview-socket-cookies.ts';
import { REALM_LOCK_PREFIX } from '../cross-realm/realm-life.ts';
import type { IncomingMessageFromFetch } from '../http/request.ts';
import { createServer } from '../http/server.ts';
import { type WebSocketUpgradeSocket, switchingHead } from '../http/upgrade-socket.ts';
import { webSocketBridgeClientScript } from './browser-client-script.ts';
import { channelNameFor, portChannelNameFor, portChannelNameForPort } from './channel.ts';
import { WebSocketServer } from './in-process.ts';

interface BrowserWindowLike {
  WebSocket?: unknown;
  origin: string;
  location: { href: string; hostname: string; pathname: string; origin: string };
  __riftyWebSocketBridgeInstalled?: boolean;
  __riftyHmrOpen?: boolean;
  __riftyHmrLastMessage?: unknown;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
  dispatchEvent(event: Event): boolean;
}

interface BrowserWebSocketLike extends EventTarget {
  readonly OPEN: number;
  readonly protocol: string;
  readonly url: string;
  binaryType: BinaryType;
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: unknown): void;
  close(code?: number, reason?: string): void;
}

interface BrowserWebSocketConstructor {
  readonly OPEN: number;
  new (url: string, protocols?: string | string[]): BrowserWebSocketLike;
}

interface ServerSocketLike {
  on(event: 'message', listener: (data: unknown) => void): void;
  on(event: 'close', listener: () => void): void;
  send(data: unknown): void;
  close(code?: number, reason?: string): void;
}

function installWindow(
  opts: {
    href?: string;
    hostname?: string;
    pathname?: string;
    nativeWebSocket?: unknown;
  } = {},
): {
  readonly win: BrowserWindowLike;
  readonly restore: () => void;
} {
  const globalWithWindow = globalThis as unknown as { window: BrowserWindowLike | undefined };
  const previousWindow = globalWithWindow.window;
  const events = new EventTarget();
  const fallbackHostname = opts.hostname ?? 'preview.local';
  const fallbackPathname = opts.pathname ?? '/';
  const href = opts.href ?? `http://${fallbackHostname}:5174${fallbackPathname}`;
  const parsedLocation = new URL(href);
  const hostname = opts.hostname ?? parsedLocation.hostname;
  const pathname = opts.pathname ?? parsedLocation.pathname;
  const win: BrowserWindowLike = {
    WebSocket: opts.nativeWebSocket,
    origin: parsedLocation.origin,
    location: { href, hostname, pathname, origin: parsedLocation.origin },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
  globalWithWindow.window = win;
  return {
    win,
    restore(): void {
      if (previousWindow === undefined) {
        globalWithWindow.window = undefined;
        return;
      }
      globalWithWindow.window = previousWindow;
    },
  };
}

describe('webSocketBridgeClientScript', () => {
  it('falls through to native WebSocket for unconfigured same-page hosts', () => {
    const constructed: Array<{ url: string; protocols?: string | string[] }> = [];
    class NativeWebSocket extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readonly readyState = NativeWebSocket.CONNECTING;

      constructor(url: string, protocols?: string | string[]) {
        super();
        constructed.push({ url, protocols });
      }

      send(): void {}
      close(): void {}
    }
    const { win, restore } = installWindow({
      hostname: 'app.local',
      nativeWebSocket: NativeWebSocket,
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://app.local:9020/app-socket', 'app-protocol');

      expect(ws).toBeInstanceOf(NativeWebSocket);
      expect(constructed).toEqual([
        { url: 'ws://app.local:9020/app-socket', protocols: 'app-protocol' },
      ]);
    } finally {
      restore();
    }
  });

  it('bridges browser new WebSocket() to the ordinary WebSocketServer surface', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9020, path: '/hmr' });
    const serverSeen: string[] = [];
    server.on('connection', (sock) => {
      const socket = sock as ServerSocketLike;
      socket.on('message', (data: unknown) => serverSeen.push(String(data)));
      socket.send('server-hello');
    });

    try {
      const script = webSocketBridgeClientScript({
        bridgeHosts: ['preview.local'],
        instrumentation: {
          eventPrefix: 'rifty:hmr',
          openFlag: '__riftyHmrOpen',
          lastMessageFlag: '__riftyHmrLastMessage',
        },
      });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9020/hmr', 'vite-hmr');
      const clientSeen: string[] = [];
      ws.addEventListener('message', (e) => clientSeen.push(String((e as MessageEvent).data)));

      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );
      expect(ws.protocol).toBe('vite-hmr');
      expect(ws.readyState).toBe(BrowserWebSocket.OPEN);
      expect(win.__riftyHmrOpen).toBe(true);

      ws.send('client-hello');
      await waitFor(() => serverSeen.length === 1);

      expect(serverSeen).toEqual(['client-hello']);
      expect(clientSeen).toEqual(['server-hello']);
      expect(win.__riftyHmrLastMessage).toBe('server-hello');

      ws.close();
    } finally {
      server.close();
      restore();
    }
  });

  it('does not surface bridge control-opcode msg frames to the browser WebSocket', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9030, path: '/control' });
    server.on('connection', () => {});

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const url = 'ws://preview.local:9030/control';
      const ws = new BrowserWebSocket(url);
      const clientSeen: unknown[] = [];
      ws.addEventListener('message', (event) => clientSeen.push((event as MessageEvent).data));
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );

      const cid = (ws as unknown as { readonly __cid: string }).__cid;
      const channels = [
        new BroadcastChannel(channelNameFor(url)),
        new BroadcastChannel(portChannelNameFor(url)),
      ];
      for (const channel of channels) {
        channel.postMessage({
          type: 'msg',
          cid,
          data: new Uint8Array([1]),
          opcode: 0x9,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(clientSeen).toEqual([]);

      for (const channel of channels) channel.close();
      ws.close();
    } finally {
      server.close();
      restore();
    }
  });

  it('bridges a portless wss URL to a server listening on the default 443 port', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 443, path: '/secure' });
    server.on('connection', (sock) => {
      const socket = sock as ServerSocketLike;
      socket.send('secure-ok');
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('wss://preview.local/secure');
      const seen: string[] = [];
      ws.addEventListener('message', (event) => seen.push(String((event as MessageEvent).data)));

      await new Promise<void>((resolve, reject) => {
        ws.addEventListener('open', () => resolve(), { once: true });
        ws.addEventListener('error', () => reject(new Error('portless wss bridge failed')), {
          once: true,
        });
      });
      await waitFor(() => seen.length === 1);

      expect(seen).toEqual(['secure-ok']);

      ws.close();
    } finally {
      server.close();
      restore();
    }
  });

  it('closes with 1006 when no bridge server accepts the connection', async () => {
    const { win, restore } = installWindow();

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9021/missing');
      let errorSeen = false;
      ws.addEventListener('error', () => {
        errorSeen = true;
      });

      const closeEvent = await new Promise<CloseEvent>((resolve) =>
        ws.addEventListener('close', (e) => resolve(e as CloseEvent), { once: true }),
      );

      expect(errorSeen).toBe(true);
      expect(closeEvent.code).toBe(1006);
      expect(closeEvent.reason).toBe('');
    } finally {
      restore();
    }
  });

  it("connects by the browser's timers when the page's program has a fake clock", async () => {
    const { win, restore } = installWindow();
    const { setTimeout, clearTimeout } = globalThis;
    try {
      new Function(webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] }))();
      Object.assign(globalThis, { setTimeout: () => 0, clearTimeout: () => {} });
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9022/missing');
      const code = await new Promise((resolve) => {
        ws.addEventListener('close', (e) => resolve((e as CloseEvent).code), { once: true });
        setTimeout(resolve, 5_000, 'no answer');
      });
      expect(code).toBe(1006);
    } finally {
      Object.assign(globalThis, { setTimeout, clearTimeout });
      restore();
    }
  });

  it('throws InvalidStateError when send() is called before OPEN', () => {
    const { win, restore } = installWindow();

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9023/slow');

      expect(() => ws.send('too-early')).toThrow(/CONNECTING|InvalidStateError/);
      ws.close();
    } finally {
      restore();
    }
  });

  it('waits for the server close frame after client close()', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9024, path: '/hmr' });
    const order: string[] = [];
    server.on('connection', (sock) => {
      const socket = sock as ServerSocketLike;
      socket.on('close', () => order.push('server-close'));
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9024/hmr');
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );

      let clientCloseWasClean: boolean | undefined;
      const closed = new Promise<void>((resolve) =>
        ws.addEventListener(
          'close',
          (event) => {
            order.push(`client-close:${(event as CloseEvent).code}`);
            clientCloseWasClean = (event as CloseEvent).wasClean;
            resolve();
          },
          { once: true },
        ),
      );
      ws.close(3001, 'client-done');
      expect(order).toEqual([]);
      await closed;

      expect(order).toEqual(['server-close', 'client-close:3001']);
      // A client-initiated close completed by the server echo is a clean
      // handshake — wasClean must be true even though readyState was CLOSING.
      expect(clientCloseWasClean).toBe(true);
    } finally {
      server.close();
      restore();
    }
  });

  it('bridges binary frames with browser binaryType semantics', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9025, path: '/bytes' });
    const serverSeen: number[][] = [];
    server.on('connection', (sock) => {
      const socket = sock as ServerSocketLike;
      socket.on('message', (data: unknown) => {
        serverSeen.push([...new Uint8Array(data as ArrayBuffer)]);
        socket.send(new Uint8Array([9, 8, 7]));
      });
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9025/bytes');
      ws.binaryType = 'arraybuffer';
      const clientSeen: number[][] = [];
      ws.addEventListener('message', (event) => {
        clientSeen.push([...new Uint8Array((event as MessageEvent).data as ArrayBuffer)]);
      });
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );

      ws.send(new Blob([new Uint8Array([1, 2, 3])]));
      await waitFor(() => clientSeen.length === 1);

      expect(serverSeen).toEqual([[1, 2, 3]]);
      expect(clientSeen).toEqual([[9, 8, 7]]);
      ws.close();
    } finally {
      server.close();
      restore();
    }
  });

  it('preserves frame order when a Blob is sent before a string (FIFO)', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9029, path: '/order' });
    const serverSeen: string[] = [];
    server.on('connection', (sock) => {
      const socket = sock as ServerSocketLike;
      socket.on('message', (data: unknown) => {
        if (typeof data === 'string') serverSeen.push(`text:${data}`);
        else serverSeen.push(`bin:${[...new Uint8Array(data as ArrayBuffer)].join(',')}`);
      });
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9029/order');
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );

      // Blob reads are async; a real WebSocket still delivers in call order.
      ws.send(new Blob([new Uint8Array([1, 2, 3])]));
      ws.send('after-blob');
      // The Blob is still being read, so its bytes are buffered, not yet sent.
      expect(ws.bufferedAmount).toBeGreaterThan(0);

      await waitFor(() => serverSeen.length === 2);

      expect(serverSeen).toEqual(['bin:1,2,3', 'text:after-blob']);
      expect(ws.bufferedAmount).toBe(0);
      ws.close();
    } finally {
      server.close();
      restore();
    }
  });

  // Chromium queues Close behind the sends it took: a Blob still being read, and what follows, go first.
  it('sends a Blob and what follows it before the Close of a close() in the same turn', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9030, path: '/tail' });
    const serverSeen: string[] = [];
    server.on('connection', (sock) => {
      const socket = sock as unknown as {
        on(event: 'message', listener: (data: unknown) => void): void;
        on(event: 'close', listener: (code: number) => void): void;
      };
      socket.on('message', (data: unknown) => {
        if (typeof data === 'string') serverSeen.push(`text:${data}`);
        else serverSeen.push(`bin:${new TextDecoder().decode(data as ArrayBuffer)}`);
      });
      socket.on('close', (code) => serverSeen.push(`close:${code}`));
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9030/tail');
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );
      const closed = new Promise<CloseEvent>((resolve) =>
        ws.addEventListener('close', (e) => resolve(e as CloseEvent), { once: true }),
      );

      ws.send(new Blob(['piece']));
      const bytes = new Uint8Array([65]);
      ws.send(bytes);
      bytes[0] = 66;
      ws.send(bytes);
      structuredClone(bytes, { transfer: [bytes.buffer] });
      ws.send('finish');
      ws.close();
      expect(ws.readyState).toBe(2); // CLOSING at once
      ws.send('late');
      const event = await closed;

      expect(serverSeen).toEqual(['bin:piece', 'bin:A', 'bin:B', 'text:finish', 'close:1005']);
      expect([event.code, event.wasClean]).toEqual([1005, true]);
    } finally {
      server.close();
      restore();
    }
  });

  // A slice's clone holds its whole buffer: 24 MB sent by 64 KB behind a Blob took 10 GB.
  it('keeps of a slice sent behind a Blob its own bytes alone', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9033, path: '/slices' });
    const kept: number[] = [];
    const arrived: number[] = [];
    server.on('connection', (sock) => {
      const socket = sock as unknown as {
        on(event: 'message', listener: (data: ArrayBuffer | Uint8Array) => void): void;
      };
      socket.on('message', (data) => {
        arrived.push(data.byteLength);
        kept.push(ArrayBuffer.isView(data) ? data.buffer.byteLength : data.byteLength);
      });
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9033/slices');
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );
      const closed = new Promise<void>((resolve) =>
        ws.addEventListener('close', () => resolve(), { once: true }),
      );

      const whole = new Uint8Array(1000);
      ws.send(new Blob(['piece']));
      ws.send(whole.subarray(0, 10));
      ws.send(whole.subarray(10, 30));
      ws.close();
      await closed;

      expect(arrived).toEqual([5, 10, 20]);
      expect(kept).toEqual([5, 10, 20]);
    } finally {
      server.close();
      restore();
    }
  });

  it('closes after a send() that threw', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9032, path: '/threw' });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9032/threw');
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );
      const closed = new Promise<CloseEvent>((resolve) =>
        ws.addEventListener('close', (e) => resolve(e as CloseEvent), { once: true }),
      );

      expect(() => ws.send((() => {}) as unknown as string)).toThrow();
      ws.close();

      expect((await closed).code).toBe(1005);
    } finally {
      server.close();
      restore();
    }
  });

  it('validates protocols and close parameters like a browser WebSocket', () => {
    const { win, restore } = installWindow();

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;

      expect(() => new BrowserWebSocket('ws://preview.local:9026/hmr', ['chat', 'chat'])).toThrow(
        /duplicated|SyntaxError/,
      );
      expect(() => new BrowserWebSocket('ws://preview.local:9026/hmr', ['bad token'])).toThrow(
        /invalid|SyntaxError/,
      );

      const ws = new BrowserWebSocket('ws://preview.local:9026/hmr');
      expect(() => ws.close(1006)).toThrow(/code|InvalidAccessError/);
      expect(() => ws.close(3000, 'x'.repeat(124))).toThrow(/123 bytes|SyntaxError/);
      ws.close();
    } finally {
      restore();
    }
  });

  it('propagates server-initiated close frames to the browser WebSocket', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9022, path: '/hmr' });
    server.on('connection', (sock) => {
      const socket = sock as ServerSocketLike;
      socket.close(1001, 'server-going-away');
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9022/hmr');

      const closeEvent = await new Promise<CloseEvent>((resolve) =>
        ws.addEventListener('close', (e) => resolve(e as CloseEvent), { once: true }),
      );

      expect(closeEvent.code).toBe(1001);
      expect(closeEvent.reason).toBe('server-going-away');
      expect(closeEvent.wasClean).toBe(true);
    } finally {
      server.close();
      restore();
    }
  });

  it('client close() resolves with 1006 when the peer realm never echoes the close frame', async () => {
    // Models a terminated peer realm (navigated-away iframe, killed Real-Vite
    // worker): it acks the open handshake, then vanishes — the client close
    // frame is never echoed. A real WebSocket always ends up firing `close`;
    // the shim must too, via a close-handshake timeout, instead of hanging in
    // CLOSING forever and leaking its BroadcastChannels.
    const { win, restore } = installWindow();
    const peer = new BroadcastChannel('rifty:ws:preview.local:9028/hmr');
    const onPeer = (e: MessageEvent): void => {
      const f = e.data as { type?: string; cid?: string };
      if (f?.type === 'open') peer.postMessage({ type: 'open-ack', cid: f.cid, protocol: '' });
      // deliberately ignore 'close' — the peer realm is gone
    };
    peer.addEventListener('message', onPeer);

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9028/hmr');
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );

      ws.close(3001, 'client-done');
      const closeEvent = await Promise.race([
        new Promise<CloseEvent | null>((resolve) =>
          ws.addEventListener('close', (e) => resolve(e as CloseEvent), { once: true }),
        ),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
      ]);

      expect(closeEvent, 'close must fire even when the peer never echoes').not.toBeNull();
      expect((closeEvent as CloseEvent).code).toBe(1006);
      expect((closeEvent as CloseEvent).wasClean).toBe(false);
      expect(ws.readyState).toBe(3); // CLOSED
    } finally {
      peer.removeEventListener('message', onPeer);
      peer.close();
      restore();
    }
  });

  it('marks abnormal server close frames as unclean', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9027, path: '/hmr' });
    server.on('connection', (sock) => {
      const socket = sock as ServerSocketLike;
      socket.close(1006, 'socket destroyed');
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9027/hmr');

      const closeEvent = await new Promise<CloseEvent>((resolve) =>
        ws.addEventListener('close', (e) => resolve(e as CloseEvent), { once: true }),
      );

      expect(closeEvent.code).toBe(1006);
      expect(closeEvent.reason).toBe('');
      expect(closeEvent.wasClean).toBe(false);
    } finally {
      server.close();
      restore();
    }
  });
});

// Fault: the read of a Blob fails (a File whose disk file is gone: NotReadableError) while Close waits behind it.
describe('webSocketBridgeClientScript faults: a Blob that cannot be read', () => {
  class UnreadableBlob extends Blob {
    override arrayBuffer(): Promise<ArrayBuffer> {
      return Promise.reject(new DOMException('gone', 'NotReadableError'));
    }
  }

  it('fails the socket as Chromium does: error and 1006 here, 1001 to the server, nothing behind the Blob', async () => {
    const { win, restore } = installWindow();
    const server = new WebSocketServer({ port: 9031, path: '/tail' });
    const serverSeen: string[] = [];
    server.on('connection', (sock) => {
      const socket = sock as unknown as {
        on(event: 'message', listener: (data: unknown) => void): void;
        on(event: 'close', listener: (code: number) => void): void;
      };
      socket.on('message', (data: unknown) => serverSeen.push(`msg:${String(data)}`));
      socket.on('close', (code) => serverSeen.push(`close:${code}`));
    });

    try {
      const script = webSocketBridgeClientScript({ bridgeHosts: ['preview.local'] });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://preview.local:9031/tail');
      await new Promise<void>((resolve) =>
        ws.addEventListener('open', () => resolve(), { once: true }),
      );
      const told: string[] = [];
      ws.addEventListener('error', () => told.push(`error ${ws.readyState}`));
      const closed = new Promise<void>((resolve) =>
        ws.addEventListener('close', (e) => {
          const { code, reason, wasClean } = e as CloseEvent;
          told.push(`close ${code} '${reason}' ${wasClean}`);
          resolve();
        }),
      );

      ws.send(new UnreadableBlob(['piece']));
      ws.send('finish');
      ws.close();
      await closed;
      await waitFor(() => serverSeen.length > 0);

      expect(told).toEqual(['error 3', "close 1006 '' false"]);
      expect(serverSeen).toEqual(['close:1001']);
    } finally {
      server.close();
      restore();
    }
  });
});

describe('webSocketBridgeClientScript previewPort: a page of http://localhost:<port> (ADR-0702)', () => {
  interface OpenFrame {
    readonly type?: string;
    readonly cid?: string;
    readonly url?: string;
    readonly protocols?: readonly string[];
    readonly headers?: readonly string[];
    readonly tls?: boolean;
  }

  function ackingPeer(guestPort: number): {
    readonly opens: OpenFrame[];
    readonly close: () => void;
  } {
    const peer = new BroadcastChannel(portChannelNameForPort(guestPort));
    const opens: OpenFrame[] = [];
    const onPeer = (e: MessageEvent): void => {
      const f = e.data as OpenFrame;
      if (f?.type === 'open') {
        opens.push(f);
        peer.postMessage({ type: 'open-ack', cid: f.cid, protocol: f.protocols?.[0] ?? '' });
      }
    };
    peer.addEventListener('message', onPeer);
    return {
      opens,
      close(): void {
        peer.removeEventListener('message', onPeer);
        peer.close();
      },
    };
  }

  async function openOrClose(ws: BrowserWebSocketLike): Promise<'open' | 'close'> {
    return new Promise((resolve) => {
      ws.addEventListener('open', () => resolve('open'), { once: true });
      ws.addEventListener('close', () => resolve('close'), { once: true });
    });
  }

  it("takes the site's own address for the page's port, also on a localhost site", async () => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/9040/' });
    const peer = ackingPeer(9040);

    try {
      const script = webSocketBridgeClientScript({ previewPort: 9040 });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      // Stock dev-client shape: aims at `location.host`, the site's.
      const ws = new BrowserWebSocket('ws://localhost:5174/ws', 'vite-hmr');

      await expect(openOrClose(ws)).resolves.toBe('open');
      expect(ws.protocol).toBe('vite-hmr');
      expect(ws.url).toBe('ws://localhost:5174/ws');
      expect(peer.opens).toEqual([
        expect.objectContaining({
          url: 'ws://localhost:9040/ws',
          protocols: ['vite-hmr'],
          headers: ['Origin', 'http://localhost:9040'],
        }),
      ]);
      ws.close();
    } finally {
      peer.close();
      restore();
    }
  });

  it('refuses a page without an origin by name: nothing of the project hears it', async () => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/9045/' });
    win.origin = 'null';
    const peer = ackingPeer(9045);
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9045 }))();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://localhost:9045/ws');
      await expect(openOrClose(ws)).resolves.toBe('close');
      expect(said).toHaveBeenCalledWith(expect.stringContaining('without an origin'));
      expect(peer.opens).toEqual([]);
    } finally {
      said.mockRestore();
      peer.close();
      restore();
    }
  });

  it('says port 80 as a browser does, in `Host` and in `Origin`', async () => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/80/' });
    const peer = ackingPeer(80);

    try {
      new Function(webSocketBridgeClientScript({ previewPort: 80 }))();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://localhost:5174/ws');
      await expect(openOrClose(ws)).resolves.toBe('open');
      ws.close();
      // Port 0 is nobody's, not the default one.
      const none = new BrowserWebSocket('ws://localhost:0/ws');
      await expect(openOrClose(none)).resolves.toBe('close');
      expect(peer.opens).toEqual([
        expect.objectContaining({
          url: 'ws://localhost/ws',
          headers: ['Origin', 'http://localhost'],
        }),
      ]);
    } finally {
      peer.close();
      restore();
    }
  });

  it("goes by the port: the site's own address, its hostname and localhost with another one", async () => {
    const { win, restore } = installWindow({
      href: 'https://rifty.example/preview/9041/nested/page',
    });
    const [own, other] = [ackingPeer(9041), ackingPeer(9051)];

    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9041 }))();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      for (const url of [
        'wss://rifty.example/a',
        'wss://rifty.example:9041/b',
        'wss://rifty.example:9051/c',
        'ws://127.0.0.1:9051/d',
        // The scheme a program copies from its page.
        'wss://localhost:9051/e',
      ]) {
        const ws = new BrowserWebSocket(url);
        await expect(openOrClose(ws), url).resolves.toBe('open');
        ws.close();
      }
      expect(own.opens.map((f) => f.url)).toEqual([
        'ws://localhost:9041/a',
        'ws://localhost:9041/b',
      ]);
      expect(other.opens.map((f) => f.url)).toEqual([
        'ws://localhost:9051/c',
        'ws://127.0.0.1:9051/d',
        'ws://localhost:9051/e',
      ]);
      expect(new Set([...own.opens, ...other.opens].map((f) => String(f.headers)))).toEqual(
        new Set(['Origin,http://localhost:9041']),
      );
    } finally {
      own.close();
      other.close();
      restore();
    }
  });

  /** A page whose realm lock the browser grants when `grant` is called, and its server on `port`. */
  async function pageWithoutLock(port: number) {
    const { win, restore } = installWindow({
      hostname: 'localhost',
      pathname: `/preview/${port}/`,
    });
    const upgrades: (string | undefined)[] = [];
    const server = createServer();
    server.on('upgrade', (request, peer) => {
      const { url, headers } = request as IncomingMessageFromFetch;
      upgrades.push(url);
      const head = switchingHead(String(headers['sec-websocket-key']), undefined);
      (peer as WebSocketUpgradeSocket).write(`${head}\r\n\r\n`);
    });
    await new Promise<void>((resolve) => server.listen(port, resolve));
    const stopHost = passSockets(port, new PreviewCookies());
    // The script names its realm by it: a name of its own for each page, which keeps the lock.
    const random = vi.spyOn(Math, 'random').mockReturnValue(port / 65_536);
    const lock = REALM_LOCK_PREFIX + Math.random().toString(36).slice(2);
    new Function(webSocketBridgeClientScript({ previewPort: port }))();
    random.mockRestore();
    let grant = (): void => {};
    await new Promise<void>((held) => {
      void navigator.locks.request(lock, () => {
        held();
        return new Promise<void>((resolve) => {
          grant = resolve;
        });
      });
    });
    return {
      BrowserWebSocket: win.WebSocket as BrowserWebSocketConstructor,
      upgrades,
      grant,
      close(): void {
        grant();
        stopHost();
        server.close();
        restore();
      },
    };
  }

  it('asks a server of a socket only after it told of it, however late the lock comes', async () => {
    const page = await pageWithoutLock(9046);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const came = openOrClose(new page.BrowserWebSocket('ws://localhost:9046/late'));
      await vi.advanceTimersByTimeAsync(1_000);
      // Behind what the page may have asked of this lock.
      const server = portChannelNameForPort(9046);
      await navigator.locks.request(server, { mode: 'shared', ifAvailable: true }, () => {});
      page.grant();
      await expect(came).resolves.toBe('open');
      expect(page.upgrades).toEqual(['/late']);
    } finally {
      vi.useRealTimers();
      page.close();
    }
  });

  it.each([0, 1_500])(
    'lets a socket in, with the cookies, once the host has mounted its port: %d ms after the page asked',
    async (late) => {
      const port = 9052 + Number(late > 0);
      const { win, restore } = installWindow({
        hostname: 'localhost',
        pathname: `/preview/${port}/`,
      });
      const upgrades: unknown[] = [];
      const server = createServer();
      server.on('upgrade', (request, peer) => {
        const { headers } = request as IncomingMessageFromFetch;
        upgrades.push(headers.cookie);
        const head = switchingHead(String(headers['sec-websocket-key']), undefined);
        (peer as WebSocketUpgradeSocket).write(`${head}\r\n\r\n`);
      });
      await new Promise<void>((resolve) => server.listen(port, resolve));
      const frames = new BroadcastChannel(portChannelNameForPort(port));
      const asked = new Promise((resolve) => {
        const last = late ? 'probe' : 'open';
        frames.onmessage = ({ data }) => data.type === last && resolve(undefined);
      });
      const cookies = new PreviewCookies();
      cookies.set('a=1; HttpOnly', '/');
      let stopHost = (): void => {};
      try {
        new Function(webSocketBridgeClientScript({ previewPort: port }))();
        const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
        const came = openOrClose(new BrowserWebSocket(`ws://localhost:${port}/`));
        await asked;
        stopHost = passSockets(port, cookies);
        await expect(came).resolves.toBe('open');
        expect(upgrades).toEqual(['a=1']);
      } finally {
        stopHost();
        frames.close();
        server.close();
        restore();
      }
    },
  );

  it('tells no server of a socket closed before the lock came', async () => {
    const page = await pageWithoutLock(9047);
    try {
      const told: string[] = [];
      const given = new page.BrowserWebSocket('ws://localhost:9047/given-up');
      const closed = new Promise<void>((resolve) => {
        for (const type of ['open', 'error', 'close'])
          given.addEventListener(type, (event) => {
            told.push(`${type} ${(event as CloseEvent).code ?? ''}`.trim());
            if (type === 'close') resolve();
          });
      });
      given.close();
      page.grant();
      await closed;
      const next = new page.BrowserWebSocket('ws://localhost:9047/next');
      await expect(openOrClose(next)).resolves.toBe('open');
      expect(told).toEqual(['error', 'close 1006']);
      expect(page.upgrades).toEqual(['/next']);
    } finally {
      page.close();
    }
  });

  // As Chromium does while a debugger pauses the page; the browser row is preview-paused.spec.ts.
  it('asks again for each lock the browser refused as it granted it', async () => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/9048/' });
    const real = navigator.locks.request.bind(navigator.locks) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const refused = new Set<string>();
    const locks = vi.spyOn(navigator.locks, 'request').mockImplementation(((...args: unknown[]) => {
      const name = String(args[0]);
      const granted = args.pop() as (lock: Lock | null) => unknown;
      return real(...args, (lock: Lock | null) => {
        if (refused.has(name)) return granted(lock);
        refused.add(name);
        return Promise.reject(new Error('The provided callback is no longer runnable.'));
      });
    }) as typeof navigator.locks.request);
    let die = (): void => {};
    const life = new Promise<void>((resolve) => {
      die = resolve;
    });
    const server = new BroadcastChannel(portChannelNameForPort(9048));
    server.onmessage = ({ data }) => {
      if (data.type !== 'open') return;
      server.postMessage({ type: 'accept', cid: data.cid, realm: 'paused-9048' });
      server.postMessage({ type: 'open-ack', cid: data.cid, protocol: '' });
    };
    void real('rifty:realm:paused-9048', () => life);
    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9048 }))();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const live = new BrowserWebSocket('ws://localhost:9048/live');
      await expect(openOrClose(live)).resolves.toBe('open');
      const lost = new Promise<unknown>((resolve) => live.addEventListener('close', resolve));
      die();
      await expect(lost).resolves.toMatchObject({ code: 1006 });
      // Nobody listens there.
      await expect(openOrClose(new BrowserWebSocket('ws://localhost:9049/'))).resolves.toBe(
        'close',
      );
      expect(refused.size).toBe(3);
    } finally {
      locks.mockRestore();
      server.close();
      restore();
    }
  });

  it.each([
    ['of the page', REALM_LOCK_PREFIX, 1],
    ['of the server', portChannelNameForPort(9050), 2],
  ])('ends a socket when the lock %s is refused for good', async (_whose, refused, asked) => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/9050/' });
    const real = navigator.locks.request.bind(navigator.locks) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const locks = vi
      .spyOn(navigator.locks, 'request')
      .mockImplementation(((...args: unknown[]) =>
        String(args[0]).startsWith(refused)
          ? Promise.reject(new DOMException('Access to the Locks API is denied.', 'SecurityError'))
          : real(...args)) as typeof navigator.locks.request);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9050 }))();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const told: string[] = [];
      const socket = new BrowserWebSocket('ws://localhost:9050/');
      for (const type of ['open', 'error', 'close'])
        socket.addEventListener(type, (event) => {
          told.push(`${type} ${(event as CloseEvent).code ?? ''}`.trim());
        });
      for (let i = 0; i < 12; i++) {
        await vi.advanceTimersByTimeAsync(100);
        // Real turns: Node grants a lock in one.
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(told).toEqual(['error', 'close 1006']);
      expect(vi.getTimerCount()).toBe(0);
      expect(locks).toHaveBeenCalledTimes(asked);
    } finally {
      vi.useRealTimers();
      locks.mockRestore();
      restore();
    }
  });

  it('takes a frame made of text for a page of the site: it has the origin, not the address', async () => {
    const { win, restore } = installWindow({ href: 'about:srcdoc' });
    win.origin = 'https://rifty.example';
    const [own, other] = [ackingPeer(9042), ackingPeer(9052)];

    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9042 }))();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      for (const url of ['wss://rifty.example/a', 'wss://localhost:9052/b']) {
        const ws = new BrowserWebSocket(url);
        await expect(openOrClose(ws), url).resolves.toBe('open');
        ws.close();
      }
      const headers = ['Origin', 'http://localhost:9042'];
      // The scheme of the site: it tells nothing of the server.
      expect(own.opens).toEqual([
        expect.objectContaining({ url: 'ws://localhost:9042/a', headers, tls: false }),
      ]);
      expect(other.opens).toEqual([
        expect.objectContaining({ url: 'ws://localhost:9052/b', headers }),
      ]);
    } finally {
      own.close();
      other.close();
      restore();
    }
  });

  // webpack-dev-server writes it into its client with `--server-type https`.
  it('tells the server of `wss:` on a site without TLS', async () => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/9046/' });
    const [own, other] = [ackingPeer(9046), ackingPeer(9056)];

    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9046 }))();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      for (const url of ['wss://localhost:9046/ws', 'wss://localhost:9056/ws']) {
        const ws = new BrowserWebSocket(url);
        await expect(openOrClose(ws), url).resolves.toBe('open');
        ws.close();
      }
      expect(own.opens).toMatchObject([{ url: 'ws://localhost:9046/ws', tls: true }]);
      expect(other.opens).toMatchObject([{ url: 'ws://localhost:9056/ws', tls: true }]);
    } finally {
      own.close();
      other.close();
      restore();
    }
  });

  it('bridges every host that is the project itself, by the rule of a request (loopbackHost)', async () => {
    const { win, restore } = installWindow({
      hostname: 'rifty.example',
      pathname: '/preview/9044/',
    });
    const peer = ackingPeer(9054);
    const urls = [
      'localhost',
      'localhost.',
      '127.0.0.5',
      '0.0.0.0',
      '[::1]',
      '[::]',
      '[::ffff:0:0]',
    ].map((host) => `ws://${host}:9054/a`);

    try {
      const script = webSocketBridgeClientScript({ previewPort: 9044 });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;

      for (const url of urls) {
        const ws = new BrowserWebSocket(url);
        await expect(openOrClose(ws), url).resolves.toBe('open');
        ws.close();
      }
      expect(peer.opens.map((f) => f.url)).toEqual(urls);
    } finally {
      peer.close();
      restore();
    }
  });

  it('strips the page /preview/<port>/ prefix from page-base-resolved WS URLs (guest sees its own path)', async () => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/9043/' });
    const peer = ackingPeer(9043);

    try {
      const script = webSocketBridgeClientScript({ previewPort: 9043 });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;

      // Document-relative URL (WHATWG WebSocket allows it): resolves against
      // the iframe's /preview/<port>/ base — that prefix is the HOST page's
      // routing artifact, never a path the guest serves (the SW strips the
      // same prefix for HTTP requests).
      const relative = new BrowserWebSocket('ws');
      await expect(openOrClose(relative)).resolves.toBe('open');
      relative.close();

      // Root-relative stays untouched (no prefix in the resolved path).
      const rootRelative = new BrowserWebSocket('/api/socket');
      await expect(openOrClose(rootRelative)).resolves.toBe('open');
      rootRelative.close();

      expect(peer.opens.map((f) => f.url)).toEqual([
        'ws://localhost:9043/ws',
        'ws://localhost:9043/api/socket',
      ]);
    } finally {
      peer.close();
      restore();
    }
  });

  it('resolves a relative URL against the address the page has now', async () => {
    const { win, restore } = installWindow({ hostname: 'localhost', pathname: '/preview/9049/' });
    const peer = ackingPeer(9049);

    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9049 }))();
      // As history.pushState does.
      win.location.pathname = '/preview/9049/chat/room';
      win.location.href = `http://localhost:5174${win.location.pathname}`;
      const ws = new (win.WebSocket as BrowserWebSocketConstructor)('ws');
      await expect(openOrClose(ws)).resolves.toBe('open');
      ws.close();
      expect(peer.opens.map((f) => f.url)).toEqual(['ws://localhost:9049/chat/ws']);
    } finally {
      peer.close();
      restore();
    }
  });

  it('keeps native WebSocket for non-loopback foreign hosts (real egress stays real)', () => {
    const constructed: string[] = [];
    class NativeWebSocket extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      constructor(url: string) {
        super();
        constructed.push(url);
      }

      send(): void {}
      close(): void {}
    }
    const { win, restore } = installWindow({
      hostname: 'localhost',
      pathname: '/preview/9042/',
      nativeWebSocket: NativeWebSocket,
    });

    try {
      const script = webSocketBridgeClientScript({ previewPort: 9042 });
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('wss://echo.example.com/socket');

      expect(ws).toBeInstanceOf(NativeWebSocket);
      expect(constructed).toEqual(['wss://echo.example.com/socket']);
    } finally {
      restore();
    }
  });

  it('does not remap without a preview port (loopback falls through to native)', () => {
    const constructed: string[] = [];
    class NativeWebSocket extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      constructor(url: string) {
        super();
        constructed.push(url);
      }

      send(): void {}
      close(): void {}
    }
    const { win, restore } = installWindow({
      hostname: 'localhost',
      pathname: '/preview/9043/',
      nativeWebSocket: NativeWebSocket,
    });

    try {
      const script = webSocketBridgeClientScript();
      expect(() => new Function(script)()).not.toThrow();
      const BrowserWebSocket = win.WebSocket as BrowserWebSocketConstructor;
      const ws = new BrowserWebSocket('ws://localhost:9043/ws');

      expect(ws).toBeInstanceOf(NativeWebSocket);
      expect(constructed).toEqual(['ws://localhost:9043/ws']);
    } finally {
      restore();
    }
  });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for condition');
}

// A program's top-level `const URL` or `class EventTarget` is a binding the global object lacks: a name the
// bridge reads when a socket is made is the program's then (C09).
describe('webSocketBridgeClientScript: what it takes of the global', () => {
  it('names no global: it takes each from the global object before any program runs', () => {
    const script = webSocketBridgeClientScript({
      bridgeHosts: ['preview.local'],
      previewPort: 5173,
      instrumentation: { eventPrefix: 'e', openFlag: 'o', lastMessageFlag: 'l' },
    });
    // No script may declare `undefined`; `globalThis` is for a module, which has no `this`.
    expect(freeNames(script).filter((name) => name !== 'undefined')).toEqual(['globalThis']);
  });

  it('is there in a module too, which has no `this`', () => {
    const { win, restore } = installWindow();
    try {
      const script = webSocketBridgeClientScript({ previewPort: 9051 });
      new Function(`"use strict";${script}`)();
      expect(win.__riftyWebSocketBridgeInstalled).toBeDefined();
      Reflect.deleteProperty(win, '__riftyWebSocketBridgeInstalled');
      // Nor is a host's `this` the global always.
      new Function(script).call({});
      expect(win.__riftyWebSocketBridgeInstalled).toBeDefined();
    } finally {
      restore();
    }
  });

  it('takes no function of the browser for the program’s, however the engine prints it', () => {
    const print = Function.prototype.toString;
    // No window: a Worker. The install ends at its word, so Node's own global stays as it is.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {
      throw new Error('said');
    });
    // Firefox: `function Map() {\n    [native code]\n}`.
    const firefox = vi.spyOn(Function.prototype, 'toString').mockImplementation(function (
      this: unknown,
    ) {
      return print.call(this).replace('{ [native code] }', '{\n    [native code]\n}');
    });
    vi.stubGlobal('WeakSet', function own() {});
    try {
      const script = webSocketBridgeClientScript({ previewPort: 9052 });
      expect(() => new Function(script)()).toThrow('said');
      const said = String(error.mock.calls[0]?.[0]);
      expect(said).toMatch(/\bown\b/);
      expect(said).not.toMatch(/\b(Array|Map|Promise)\b/);
    } finally {
      vi.unstubAllGlobals();
      firefox.mockRestore();
      error.mockRestore();
    }
  });

  it('says nothing on a page: its script is there before any of the program’s', () => {
    const { restore } = installWindow();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A fake clock of a test runner, put there before the page.
    vi.stubGlobal('WeakSet', function own() {});
    try {
      new Function(webSocketBridgeClientScript({ previewPort: 9053 }))();
      expect(error).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      error.mockRestore();
      restore();
    }
  });

  it('finds what a script reads of the global', () => {
    const script =
      '(function (a, { b = c }) { var d; let [e] = f; class G extends H { [i]() { return j.k + this.l; } } try {} catch (m) { m; } for (const n of o) n; return { p, q: r }; })();';
    expect(freeNames(script)).toEqual(['c', 'f', 'H', 'i', 'j', 'o', 'p', 'r']);
  });
});

type Tree = { type: string; start: number; [key: string]: unknown };
const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && typeof (value as Tree).type === 'string';
const field = (tree: Tree, key: string): Tree => tree[key] as Tree;
const list = (tree: Tree, key: string): Tree[] => tree[key] as Tree[];

/** The names a script reads that none of its own scopes declares, in order. */
function freeNames(source: string): string[] {
  const free: string[] = [];
  const bound = (pattern: Tree | null, into: Set<string>): void => {
    if (!pattern) return;
    if (pattern.type === 'Identifier') into.add(pattern.name as string);
    if (pattern.type === 'ObjectPattern')
      for (const p of list(pattern, 'properties'))
        bound(p.type === 'RestElement' ? field(p, 'argument') : field(p, 'value'), into);
    if (pattern.type === 'ArrayPattern') for (const e of list(pattern, 'elements')) bound(e, into);
    if (pattern.type === 'RestElement') bound(field(pattern, 'argument'), into);
    if (pattern.type === 'AssignmentPattern') bound(field(pattern, 'left'), into);
  };
  // What a block declares for itself.
  const lexical = (statements: Tree[], into: Set<string>): Set<string> => {
    for (const s of statements) {
      if (s.type === 'VariableDeclaration' && s.kind !== 'var')
        for (const d of list(s, 'declarations')) bound(field(d, 'id'), into);
      if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id)
        into.add(field(s, 'id').name as string);
    }
    return into;
  };
  // What a function declares with `var`, in any block of it.
  const vars = (tree: unknown, into: Set<string>): Set<string> => {
    if (Array.isArray(tree)) for (const one of tree) vars(one, into);
    if (!isTree(tree) || /Function/.test(tree.type)) return into;
    if (tree.type === 'VariableDeclaration' && tree.kind === 'var')
      for (const d of list(tree, 'declarations')) bound(field(d, 'id'), into);
    for (const value of Object.values(tree)) vars(value, into);
    return into;
  };
  const walk = (tree: unknown, scopes: Set<string>[]): undefined => {
    if (Array.isArray(tree)) for (const one of tree) walk(one, scopes);
    if (!isTree(tree)) return;
    const within = (own: Set<string>, ...parts: unknown[]) => walk(parts, [...scopes, own]);
    switch (tree.type) {
      case 'Identifier':
        if (!scopes.some((scope) => scope.has(tree.name as string))) free.push(tree.name as string);
        return;
      case 'Program':
        return within(lexical(list(tree, 'body'), vars(tree.body, new Set())), tree.body);
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        const own = new Set(tree.type === 'ArrowFunctionExpression' ? [] : ['arguments']);
        if (tree.type === 'FunctionExpression' && tree.id)
          own.add(field(tree, 'id').name as string);
        for (const p of list(tree, 'params')) bound(p, own);
        const body = field(tree, 'body');
        if (body.type !== 'BlockStatement') return within(own, tree.params, body);
        return within(lexical(list(body, 'body'), vars(body, own)), tree.params, body.body);
      }
      case 'ClassDeclaration':
      case 'ClassExpression':
        walk(tree.superClass, scopes);
        return within(
          new Set(tree.id ? [field(tree, 'id').name as string] : []),
          field(tree, 'body').body,
        );
      case 'MethodDefinition':
      case 'PropertyDefinition':
      case 'Property':
        return walk(tree.computed ? [tree.key, tree.value] : tree.value, scopes);
      case 'MemberExpression':
        return walk(tree.computed ? [tree.object, tree.property] : tree.object, scopes);
      case 'BlockStatement':
        return within(lexical(list(tree, 'body'), new Set()), tree.body);
      case 'SwitchStatement':
        walk(tree.discriminant, scopes);
        return within(
          lexical(
            list(tree, 'cases').flatMap((c) => list(c, 'consequent')),
            new Set(),
          ),
          tree.cases,
        );
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const head = field(tree, tree.type === 'ForStatement' ? 'init' : 'left');
        const own =
          head?.type === 'VariableDeclaration' && head.kind !== 'var'
            ? lexical([head], new Set())
            : new Set<string>();
        return within(own, tree.init, tree.test, tree.update, tree.left, tree.right, tree.body);
      }
      case 'CatchClause': {
        const own = new Set<string>();
        bound(field(tree, 'param'), own);
        return within(own, tree.param, tree.body);
      }
      case 'LabeledStatement':
        return walk(tree.body, scopes);
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
        return;
      default:
        for (const [key, value] of Object.entries(tree)) if (key !== 'type') walk(value, scopes);
    }
  };
  walk(parse(source, { ecmaVersion: 'latest' }), []);
  return free;
}
