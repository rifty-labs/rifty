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
  s._receiveBridgeMessage('now');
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
    socket._receiveBridgeMessage('a');
    socket._receiveBridgeMessage('b');
    const seen: string[] = [];
    socket.on('data', (value) => {
      const frame = value as Buffer;
      const masked = (frame[1]! & 0x80) !== 0;
      seen.push(String.fromCharCode(masked ? frame[6]! ^ frame[2]! : frame[2]!));
      if (seen.length === 1) socket.pause();
    });
    socket._receiveBridgeMessage('c');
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
    socket._receiveBridgeMessage('a');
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
    socket._receiveBridgeMessage('x');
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
  it.each([1000, 1006])('delivers pending data before end and close for %i', async (code) => {
    const socket = new Socket({
      cid: 'peer',
      url: '/',
      protocols: [],
      sendBridgeFrame() {},
    }).pause();
    const events: string[] = [];
    socket.on('data', (d) => {
      const frame = d as Buffer;
      const payload =
        frame[1]! & 0x80 ? [frame[6]! ^ frame[2]!, frame[7]! ^ frame[3]!] : frame.subarray(2);
      events.push(Buffer.from([frame[0]!, ...payload]).toString('hex'));
    });
    socket.on('end', () => events.push('end'));
    socket.on('close', () => events.push('close'));
    socket._receiveBridgeMessage('hi');
    socket._receiveBridgeClose(code);
    socket._receiveBridgeMessage('late');
    socket._receiveBridgeClose(code);
    expect(Reflect.get(socket, 'errored')).toBeNull();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
    socket.resume();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(
      code === 1000 ? ['816869', '8803e8', 'end', 'close'] : ['816869', 'end', 'close'],
    );
  });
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
    for (let i = 0; i < 130; i++) s._receiveBridgeMessage(new Uint8Array(1024).fill(i));
    expect(s._readableState.length).toBe(134160);
    s._receiveBridgeClose();
    s.resume();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(seen).toEqual([...Array.from({ length: 130 }, (_, i) => i), -1]);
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
