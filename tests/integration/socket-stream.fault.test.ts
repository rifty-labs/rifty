import { once } from 'node:events';
import { Socket as NodeSocket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { Duplex, PassThrough, finished } from '../../packages/io/src/index.ts';
import {
  WebSocketClientSocket,
  WebSocketUpgradeSocket,
} from '../../packages/net/src/http/upgrade-socket.ts';
import { HttpFramedSocket, Socket, createServer } from '../../packages/net/src/net.ts';
import { dispatchToPort } from '../../packages/net/src/registry.ts';

const serverSocket = () =>
  new WebSocketUpgradeSocket({ cid: 'f', url: '/', protocols: [], sendBridgeFrame() {} });
describe.each([
  ['bare', () => new Socket()],
  ['upgrade', serverSocket],
  ['framed', () => new HttpFramedSocket()],
  ['client upgrade', () => new WebSocketClientSocket({ cid: 'late', sendBridgeFrame() {} })],
] as const)('%s Duplex', (_, open) => {
  it('uses the installed core and reports premature close to a late observer', async () => {
    const socket = open();
    expect(socket).toBeInstanceOf(Duplex);
    const close = new Promise((resolve) => socket.once('close', resolve));
    socket.destroy();
    await close;
    expect(Reflect.get(socket, 'readableDidRead')).toBe(socket instanceof WebSocketClientSocket);
    const err = await new Promise((resolve) => finished(socket, resolve));
    expect(err).toMatchObject({ code: 'ERR_STREAM_PREMATURE_CLOSE' });
  });
  it('does not rethrow a handled error from a detached pipe', async () => {
    const socket = open();
    const errors: unknown[] = [];
    socket.on('error', (e) => errors.push(e));
    socket.pipe(new PassThrough()).destroy();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const err = new Error('boom');
    socket.destroy(err);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(errors).toEqual([err]);
  });
});
it('emits a flowing upgrade frame inside push', () => {
  const s = serverSocket();
  const delivered: unknown[] = [];
  s.on('data', (d) => delivered.push(d));
  WebSocketUpgradeSocket.receive(s, 'now');
  expect(delivered).toHaveLength(1);
  s.destroy();
});
describe.each([
  ['client', WebSocketClientSocket],
  ['server', WebSocketUpgradeSocket],
] as const)('%s input faults', (_, Socket) => {
  const open = () => new Socket({ cid: 'f', url: '/', protocols: [], sendBridgeFrame() {} });

  it('drains in order for a late listener and honors pause inside data', async () => {
    const socket = open();
    WebSocketUpgradeSocket.receive(socket, 'a');
    WebSocketUpgradeSocket.receive(socket, 'b');
    const seen: string[] = [];
    socket.on('data', (value) => {
      const frame = value as Buffer;
      const masked = (frame[1]! & 0x80) !== 0;
      seen.push(String.fromCharCode(masked ? frame[6]! ^ frame[2]! : frame[2]!));
      if (seen.length === 1) socket.pause();
    });
    WebSocketUpgradeSocket.receive(socket, 'c');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(seen).toEqual(['a']);
    socket.resume();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(seen).toEqual(['a', 'b', 'c']);
    expect(socket._readableState.length).toBe(0);
    socket.destroy();
  });

  it('prepends bytes before a partial read and never repeats them', () => {
    const socket = open().pause();
    WebSocketUpgradeSocket.receive(socket, 'a');
    const input = socket as unknown as import('node:stream').Duplex;
    input.unshift(Buffer.from('b'));
    input.unshift(Buffer.from('a'));
    expect(String(socket.read(2))).toBe('ab');
    expect((socket.read(1) as Buffer)[0]).toBe(0x81);
    expect(socket.readableLength).toBe(socket._readableState.length);
    socket.destroy();
  });

  it('drains incoming data after resume even with no listener', async () => {
    const socket = open().resume();
    WebSocketUpgradeSocket.receive(socket, 'x');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(socket._readableState.length).toBe(0);
    socket.destroy();
  });

  it('defers destruction errors and rejects a later write only by callback', async () => {
    const socket = open();
    const trace: string[] = [];
    socket.on('error', (err) => trace.push((err as Error).message));
    socket.on('close', () => trace.push('close'));
    const err = new Error('stop');
    socket.destroy(err);
    expect(socket.write('x', (e) => trace.push((e as NodeJS.ErrnoException).code!))).toBe(false);
    expect(trace).toEqual([]);
    expect(Reflect.get(socket, 'errored')).toBe(err);
    expect(socket._readableState.errored).toBe(err);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(trace).toEqual(['stop', 'ERR_STREAM_DESTROYED', 'close']);
  });
});

describe.each([
  ['client', WebSocketClientSocket],
  ['server', WebSocketUpgradeSocket],
] as const)('%s peer EOF', (_, Socket) => {
  it.each([false, true])(
    'lets a deferred Close reply finish before EOF (paused %s)',
    async (paused) => {
      const socket = new Socket({ cid: 'peer', url: '/', protocols: [], sendBridgeFrame() {} });
      const server = socket instanceof WebSocketUpgradeSocket;
      if (server)
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
        );
      const events: string[] = [];
      if (paused) socket.pause();
      socket.on('data', (d) => {
        const frame = d as Buffer;
        if (frame[0] !== 0x88) {
          events.push('message');
          return;
        }
        events.push('Close');
        setImmediate(() => {
          const reply = Buffer.from(server ? '880203e8' : '88820000000003e8', 'hex');
          socket.end(reply, (err) => events.push(err?.message ?? 'reply'));
        });
      });
      socket.on('finish', () => events.push('finish'));
      socket.on('end', () => events.push('end'));
      socket.on('close', () => events.push('close'));
      WebSocketUpgradeSocket.receive(socket, 'hi');
      WebSocketUpgradeSocket.receiveClose(socket, 1000);
      WebSocketUpgradeSocket.receive(socket, 'late');
      WebSocketUpgradeSocket.receiveClose(socket, 1000);
      if (paused) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(events).toEqual([]);
        socket.resume();
      }
      await once(socket, 'close');
      expect(events).toEqual(['message', 'Close', 'reply', 'finish', 'end', 'close']);
    },
  );

  it('drains queued bytes before EOF on 1006 without a Close frame', async () => {
    const socket = new Socket({
      cid: 'peer',
      url: '/',
      protocols: [],
      sendBridgeFrame() {},
    }).pause();
    const events: string[] = [];
    socket.on('data', (d) => events.push((d as Buffer)[0] === 0x81 ? 'message' : 'unexpected'));
    socket.on('end', () => events.push('end'));
    socket.on('close', () => events.push('close'));
    WebSocketUpgradeSocket.receive(socket, 'hi');
    WebSocketUpgradeSocket.receiveClose(socket, 1006);
    WebSocketUpgradeSocket.receive(socket, 'late');
    WebSocketUpgradeSocket.receiveClose(socket, 1006);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
    const ended = once(socket, 'end');
    socket.resume();
    await ended;
    if (socket instanceof WebSocketUpgradeSocket) {
      expect(events).toEqual(['message', 'end']);
      socket.end();
    }
    await once(socket, 'close');
    expect(events).toEqual(['message', 'end', 'close']);
  });
});

it('a client timeout after an unanswered Close ends the silent server', async () => {
  const frames: number[] = [];
  const client = new WebSocketClientSocket({
    cid: 'timeout',
    sendBridgeFrame(f) {
      if (f.type === 'close') frames.push(f.code!);
    },
  });
  client.write(Buffer.from('88820000000003e8', 'hex'));
  client.destroy();
  expect(frames).toEqual([1000, 1006]);
});

describe('WebSocket input retention faults', () => {
  const open = () =>
    new WebSocketUpgradeSocket({ cid: 'x', url: '/', protocols: [], sendBridgeFrame() {} });
  it('drains a long pause in order through the close frame', async () => {
    const s = open().pause();
    const seen: number[] = [];
    s.on('data', (d) => {
      const frame = d as Buffer;
      seen.push(frame[0] === 0x88 ? -1 : frame[8]! ^ frame[4]!);
    });
    for (let i = 0; i < 130; i++) WebSocketUpgradeSocket.receive(s, new Uint8Array(1024).fill(i));
    expect(s._readableState.length).toBe(134160);
    WebSocketUpgradeSocket.receiveClose(s);
    s.once('end', () => seen.push(-2));
    s.resume();
    s.end();
    await once(s, 'end');
    expect(seen).toEqual([...Array.from({ length: 130 }, (_, i) => i), -1, -2]);
    expect(s._readableState.length).toBe(0);
    s.destroy();
  });

  it.each([false, true])('matches Node after local destroy (flowing %s)', async (flowing) => {
    async function read(socket: import('node:stream').Duplex) {
      const seen: string[] = [];
      socket.pause();
      socket.push(Buffer.from('a'));
      socket.push(Buffer.from('b'));
      socket.on('data', (value) => {
        seen.push(String(value));
        socket.destroy();
      });
      const closed = new Promise<void>((resolve) => socket.on('close', resolve));
      if (flowing) socket.resume();
      else socket.destroy();
      await closed;
      return { seen, buffered: socket.readableLength };
    }
    expect(await read(open() as unknown as import('node:stream').Duplex)).toEqual(
      await read(new NodeSocket()),
    );
  });
});

describe('framed socket faults', () => {
  it('rejects the exchange when a framed status cannot become a Response', async () => {
    const server = createServer((socket) => {
      socket.once('data', () => socket.end('HTTP/1.1 999 Invalid\r\n\r\n'));
    }).listen(0);
    try {
      const port = server.address()!.port;
      await expect(
        dispatchToPort(port, new Request(`http://localhost:${port}/`)),
      ).rejects.toBeInstanceOf(RangeError);
    } finally {
      server.close();
    }
  });

  it('holds EOF while paused', async () => {
    const socket = new HttpFramedSocket().pause();
    socket.push(null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(socket.readableEnded).toBe(false);
    socket.resume();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(socket.readableEnded).toBe(true);
  });
});
