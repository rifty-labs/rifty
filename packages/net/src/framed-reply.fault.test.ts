import { Buffer } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { type ConnectionListener, createServer } from './net.ts';
import { dispatchToPort } from './registry.ts';

async function exchange(reply: ConnectionListener): Promise<Response> {
  const server = createServer((socket) => socket.once('data', () => reply(socket)));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const port = server.address()!.port;
    return await dispatchToPort(port, new Request(`http://localhost:${port}/asset`));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('net framed reply faults', () => {
  it('keeps binary bytes out of guest Buffer text conversions across a delayed split', async () => {
    const head = 'HTTP/1.1 206 Part\xe9\r\nX-Info: a\x80\xff';
    const asset = Buffer.alloc(64 * 1024, 0x9c);
    asset.set([0, 255, 13, 10, 13, 10]);
    const expected = new Uint8Array(asset);
    const decode = Buffer.prototype.toString;
    let longest = 0;
    Buffer.prototype.toString = function (...args) {
      const text = decode.apply(this, args);
      if (args[0] === 'latin1') longest = Math.max(longest, text.length);
      return text;
    };
    try {
      const response = await exchange((socket) => {
        socket.write(Buffer.from(head, 'latin1'));
        socket.write('\r');
        socket.write('\n');
        socket.write('\r');
        setImmediate(() => {
          socket.write('\n');
          socket.write(asset, () => {
            asset.fill(0);
            socket.end();
          });
        });
      });
      expect(response.status).toBe(206);
      expect(response.statusText).toBe('Part\xe9');
      expect(response.headers.get('x-info')).toBe('a\x80\xff');
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected);
      expect(longest).toBeLessThanOrEqual(head.length);
    } finally {
      Buffer.prototype.toString = decode;
    }
  });

  it('returns every byte as a 200 body for an incomplete separator', async () => {
    const raw = Uint8Array.of(255, 0, 13, 10, 13);
    const response = await exchange((socket) => socket.end(raw));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(raw);
  });

  it('rejects a destroyed socket even after a complete head and partial body', async () => {
    const response = exchange((socket) => {
      socket.write('HTTP/1.1 200 OK\r\n\r\npartial');
      socket.destroy();
    });
    await expect(response).rejects.toMatchObject({ code: 'ECONNRESET' });
  });
});
