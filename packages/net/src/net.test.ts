/**
 * Tests for `net.ts` — HTTP-framed socket (formerly `Socket`).
 *
 * The class previously named `Socket` actually serialises a Request to HTTP
 * text and parses the response — it is HTTP-framed, NOT a TCP socket.
 * Per Item 2 of 2026-05-25 review, the class is now `HttpFramedSocket`, with
 * `net.Socket` kept as a deprecated alias that emits a one-shot `console.warn`
 * on instantiation.
 */

import { describe, expect, it, vi } from 'vitest';
import { createServer as createHttpServer } from './http/index.ts';
import net, { HttpFramedSocket, Socket, connect, createConnection, createServer } from './net.ts';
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

describe('net.Socket — deprecated alias', () => {
  it('is exported and produces HttpFramedSocket-compatible instances', () => {
    expect(Socket).toBeDefined();
    expect(net.Socket).toBeDefined();
  });

  it('emits a one-shot deprecation warn across multiple instantiations', async () => {
    // The deprecation flag is module-scoped; importing fresh isolates this
    // test from any prior `new Socket()` call.
    vi.resetModules();
    const fresh = await import('./net.ts');
    const originalWarn = console.warn;
    const warnSpy = vi.fn();
    console.warn = warnSpy;
    try {
      const a = new fresh.Socket();
      const b = new fresh.Socket();
      const c = new fresh.Socket();
      expect(a).toBeInstanceOf(fresh.HttpFramedSocket);
      expect(b).toBeInstanceOf(fresh.HttpFramedSocket);
      expect(c).toBeInstanceOf(fresh.HttpFramedSocket);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const msg = String(warnSpy.mock.calls[0]?.[0] ?? '');
      expect(msg).toMatch(/HttpFramedSocket/);
    } finally {
      console.warn = originalWarn;
    }
  });
});

describe('HttpFramedSocket.connect — non-HTTP usage is loud', () => {
  it('throws NotImplementedError on connect()', () => {
    const s = new HttpFramedSocket();
    expect(() => s.connect(80, 'localhost')).toThrowError(
      /net\.Socket\.connect.*raw TCP sockets.*http\/fetch\/WebSocket/i,
    );
  });

  it('throws directed NotImplementedError for net.connect/createConnection', () => {
    expect(() => connect(80, 'localhost')).toThrowError(/net\.connect.*raw TCP sockets/i);
    expect(() => createConnection({ port: 80, host: 'localhost' })).toThrowError(
      /net\.connect.*raw TCP sockets/i,
    );
    expect(() => net.connect(80, 'localhost')).toThrowError(/net\.connect.*raw TCP sockets/i);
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

it('plain Socket.connect refuses synchronously before end can report success', () => {
  const socket = new Socket();
  const finish = vi.fn();
  socket.on('error', () => {});
  socket.on('finish', finish);
  expect(() => {
    socket.connect(443, 'registry.test');
    socket.end(finish);
  }).toThrow(/net\.Socket\.connect/);
  expect(finish).not.toHaveBeenCalled();
  socket.destroy();
});
