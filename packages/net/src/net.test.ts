/**
 * Tests for `net.ts`: the server's HTTP-framed socket, `net.Server`, a socket not connected.
 */

import { describe, expect, it } from 'vitest';
import { createServer as createHttpServer } from './http/index.ts';
import { HttpFramedSocket, Socket, createServer } from './net.ts';
import { isPortBound } from './registry.ts';

describe('HttpFramedSocket — Item 2', () => {
  it('is exported under the new name', () => {
    expect(HttpFramedSocket).toBeDefined();
    const s = new HttpFramedSocket();
    expect(s).toBeInstanceOf(HttpFramedSocket);
  });

  it('basic write/end shape works (HTTP framing surface)', () => {
    const s = new HttpFramedSocket();
    const received: Uint8Array[] = [];
    s.on('write', (c) => received.push(c as Uint8Array));
    s.write('hello');
    s.end();
    expect(s.writableEnded).toBe(true);
    expect(received.length).toBeGreaterThan(0);
  });
});

describe('HttpFramedSocket.connect — non-HTTP usage is loud', () => {
  it('throws NotImplementedError on connect()', () => {
    const s = new HttpFramedSocket();
    expect(() => s.connect(80, 'localhost')).toThrowError(
      /net\.Socket\.connect.*raw TCP sockets.*http\/fetch\/WebSocket/i,
    );
  });
});

describe.each([
  ['net', createServer],
  ['http', createHttpServer],
] as const)('%s.Server.listen on a path', (_name, create) => {
  it.each(['/tmp/a.pipe', { path: '/tmp/a.pipe' }])('refuses %j by name', (target) => {
    const server = create();
    const listen = () => (server.listen as (target: unknown) => unknown)(target);
    expect(listen).toThrow(/net\.Server\.listen\.path/);
    expect(server.address()).toBeNull();
  });

  it('takes a port beside a path, as Node', () => {
    const server = create();
    (server.listen as (target: unknown) => unknown)({ port: 0, path: '/tmp/a.pipe' });
    expect(server.address()?.port).toBeGreaterThan(0);
    server.close();
  });
});

describe('net.Server.listen(0) — virtual ephemeral ports', () => {
  it('assigns a virtual ephemeral port exposed via address().port', async () => {
    const srv = createServer();
    await new Promise<void>((resolve) => srv.listen(0, () => resolve()));
    const port = srv.address()?.port as number;
    expect(port).toBeGreaterThanOrEqual(49152);
    expect(port).toBeLessThanOrEqual(65535);
    expect(isPortBound(port)).toBe(true);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    expect(isPortBound(port)).toBe(false);
  });

  it('listen({ port: 0 }) options form also allocates a virtual ephemeral port', async () => {
    const srv = createServer();
    await new Promise<void>((resolve) => srv.listen({ port: 0 }, () => resolve()));
    const port = srv.address()?.port as number;
    expect(port).toBeGreaterThanOrEqual(49152);
    expect(port).toBeLessThanOrEqual(65535);
    expect(isPortBound(port)).toBe(true);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    expect(isPortBound(port)).toBe(false);
  });
});

it('unconnected Socket subclasses deliver the failed write, error and close', async () => {
  class CustomSocket extends Socket {}
  const socket = new CustomSocket();
  const trace: string[] = [];
  socket.on('error', (err) => trace.push((err as NodeJS.ErrnoException).code!));
  socket.on('close', () => trace.push('close'));
  expect(socket.write('x', (err) => trace.push((err as NodeJS.ErrnoException).code!))).toBe(false);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(trace).toEqual(['ERR_SOCKET_CLOSED', 'ERR_SOCKET_CLOSED', 'close']);
});

it.each(['fd', 'handle', 'onread'])('new Socket({ %s }) refuses: there is no OS socket', (key) => {
  expect(() => new Socket({ [key]: 1 })).toThrow(`net.Socket.${key}`);
});

it('a socket connects once', () => {
  const socket = new Socket().connect(443, 'outside.test');
  socket.destroy();
  expect(() => socket.connect(443, 'outside.test')).toThrow(/net\.Socket\.connect/);
  // No host, no file system with names.
  expect(() => new Socket().connect('/tmp/a.sock')).toThrow(/net\.connect\.path/);
});
