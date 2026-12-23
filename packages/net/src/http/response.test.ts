import { Buffer, NotImplementedError, Readable, pipeline } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { exchange } from './exchange.fixture.ts';
import { IncomingMessageFromFetch } from './request.ts';
import type { ServerSocket } from './server-socket.ts';

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
};

describe('ServerResponse — response body pressure', () => {
  it('waits for the whole burst, including writes past false, then drains before callbacks', async () => {
    const { res, reply } = exchange();
    const events: string[] = [];
    res.on('drain', () => events.push('drain'));
    // Node counts the head and the chunk framing as well (live v24.16.0: 65000 → true, 65532 → false).
    const first = Buffer.alloc(65000);
    expect(res.write(first, () => events.push('first'))).toBe(true);
    expect(res.write('🌊'.repeat(300), 'utf8', () => events.push('second'))).toBe(false);
    expect(res.write('more', () => events.push('third'))).toBe(false);
    expect(res.writableNeedDrain).toBe(true);
    const reader = (await reply).body!.getReader();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
    expect((await reader.read()).value?.length).toBe(first.length);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('🌊'.repeat(300));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
    const drained = new Promise<void>((resolve) => res.once('drain', () => resolve()));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('more');
    await drained;
    expect(res.writableNeedDrain).toBe(false);
    expect(events).toEqual(['drain', 'first', 'second', 'third']);
    res.end();
    expect((await reader.read()).done).toBe(true);
  });

  it('counts a large first write even with a read already waiting', async () => {
    const { res, reply } = exchange();
    res.flushHeaders();
    const reader = (await reply).body!.getReader();
    const pending = reader.read();
    expect(res.write(Buffer.alloc(65536))).toBe(false);
    const drained = new Promise<void>((resolve) => res.once('drain', () => resolve()));
    expect((await pending).value?.length).toBe(65536);
    await drained;
    res.end();
  });

  it('end under pressure suppresses drain and preserves callbacks, finish, close order', async () => {
    const { res, reply } = exchange();
    const events: string[] = [];
    for (const name of ['drain', 'finish', 'close']) res.on(name, () => events.push(name));
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    expect(res.write(Buffer.alloc(65536), () => events.push('write'))).toBe(false);
    res.end('ff', 'hex', () => events.push('end'));
    expect(res.writableEnded).toBe(true);
    expect(res.writableNeedDrain).toBe(false);
    const bytes = new Uint8Array(await (await reply).arrayBuffer());
    expect(bytes.length).toBe(65537);
    expect(bytes.at(-1)).toBe(255);
    await closed;
    expect(events).toEqual(['write', 'finish', 'end', 'close']);
    expect(res.writableFinished).toBe(true);
  });

  it('cancellation releases pending callbacks once without finish or drain', async () => {
    const { res, reply } = exchange();
    const events: unknown[] = [];
    for (const name of ['drain', 'finish', 'close', 'error']) res.on(name, () => events.push(name));
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    expect(
      res.write(Buffer.alloc(65536), (e) => events.push((e as NodeJS.ErrnoException)?.code)),
    ).toBe(false);
    await (await reply).body!.cancel();
    await closed;
    res.destroy();
    expect(res.writableFinished).toBe(false);
    expect(res.writableNeedDrain).toBe(false);
    expect(res.write('late', (e) => events.push((e as NodeJS.ErrnoException)?.code))).toBe(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(['ECANCELED', 'close', 'ERR_STREAM_DESTROYED']);
  });

  it('server destroy cancels the write under way and breaks the response body', async () => {
    const { res, reply } = exchange();
    const boom = new Error('boom');
    const errors: unknown[] = [];
    res.write(Buffer.alloc(65536), (e) => errors.push(e));
    const reader = (await reply).body!.getReader();
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    res.destroy(boom);
    await expect(reader.read()).rejects.toMatchObject({ code: 'ECONNRESET' });
    await closed;
    expect(errors).toEqual([expect.objectContaining({ code: 'ECANCELED' })]);
  });

  it('accepts a small end synchronously and refuses another callback', async () => {
    const { res, reply } = exchange();
    const events: unknown[] = [];
    res.end('ok', () => events.push('end'));
    expect(res.writableFinished).toBe(true);
    res.end((e) => events.push((e as NodeJS.ErrnoException)?.code));
    expect(events).toEqual(['ERR_STREAM_ALREADY_FINISHED']);
    res.destroy();
    expect(await (await reply).text()).toBe('ok');
    expect(events).toEqual(['ERR_STREAM_ALREADY_FINISHED', 'end']);
  });

  it('ignores a late end with data after close but rejects a second empty end', async () => {
    const { res } = exchange();
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    res.end('ok');
    await closed;
    const calls: string[] = [];
    res.end('late', () => calls.push('late'));
    res.end((err) => calls.push((err as NodeJS.ErrnoException).code!));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual(['ERR_STREAM_ALREADY_FINISHED']);
  });

  it('destroy before dispatch resets the exchange and fails queued writes', async () => {
    const { res, reply } = exchange();
    const events: unknown[] = [];
    res.write(Buffer.alloc(65536), (e) => events.push((e as NodeJS.ErrnoException)?.code));
    res.destroy();
    await expect(reply).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(events).toEqual(['ERR_STREAM_DESTROYED']);
  });

  it('pipeline keeps the source error when teardown closes the response', async () => {
    const { res, reply } = exchange();
    const boom = new Error('failed source');
    const src = new Readable({
      read() {
        this.destroy(boom);
      },
    });
    const result = pipeline(src, res);
    await expect(result).rejects.toBe(boom);
    await expect(reply).rejects.toMatchObject({ code: 'ECONNRESET' });
  });

  it('cancels even when destroy races the first fulfilled body read', async () => {
    const { res, reply } = exchange();
    res.write(Buffer.alloc(65536));
    const response = await reply;
    const msg = new IncomingMessageFromFetch(response);
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    msg.destroy();
    await closed;
    expect(response.body!.locked).toBe(false);
    expect(res.destroyed).toBe(true);
    expect(res.writableFinished).toBe(false);
  });

  it('cancels when destroy follows read before the demand continuation runs', async () => {
    const { res, reply } = exchange();
    const drained = new Promise<void>((resolve) => res.once('drain', () => resolve()));
    res.write(Buffer.alloc(65536));
    const response = await reply;
    const msg = new IncomingMessageFromFetch(response);
    await drained;
    expect(res.write(Buffer.alloc(65536))).toBe(false);
    expect(msg.read()).toHaveLength(65536);
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    msg.destroy();
    await closed;
    expect(response.body!.locked).toBe(false);
    expect(res.destroyed).toBe(true);
    expect(res.writableNeedDrain).toBe(false);
  });

  it('releases the body reader and cancels the writer on destroy while waiting for demand', async () => {
    const { res, reply } = exchange();
    const large = Buffer.alloc(65536);
    const next = new Promise<void>((resolve) => res.once('drain', () => resolve()));
    res.write(large);
    const response = await reply;
    const msg = new IncomingMessageFromFetch(response);
    await next;
    expect(msg.readableLength).toBe(large.length);
    expect(res.write(large)).toBe(false);
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    const boom = new Error('stopped');
    const errors: unknown[] = [];
    msg.on('error', (e) => errors.push(e));
    msg.destroy(boom);
    await closed;
    expect(errors).toEqual([boom]);
    expect(response.body!.locked).toBe(false);
    expect(res.writableFinished).toBe(false);
  });

  it('no-body responses accept writes without parking or draining', async () => {
    const { res, reply } = exchange();
    res.statusCode = 204;
    const events: string[] = [];
    res.on('drain', () => events.push('drain'));
    expect(res.write(Buffer.alloc(65536), () => events.push('write'))).toBe(true);
    res.end();
    expect((await reply).body).toBeNull();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(['write']);
  });

  it('reports write after end asynchronously to the callback then the listener', async () => {
    const { res } = exchange();
    const events: unknown[] = [];
    res.on('error', (e) => events.push(['error', (e as NodeJS.ErrnoException).code]));
    res.end();
    expect(res.write('x', (e) => events.push(['cb', (e as NodeJS.ErrnoException).code]))).toBe(
      false,
    );
    expect(events).toEqual([]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([
      ['cb', 'ERR_STREAM_WRITE_AFTER_END'],
      ['error', 'ERR_STREAM_WRITE_AFTER_END'],
    ]);
  });

  it('does NOT emit drain when no write was backpressured', async () => {
    const { res, reply } = exchange();
    res.writeHead(200, { 'content-type': 'text/plain' });

    let drains = 0;
    res.on('drain', () => {
      drains++;
    });

    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    await new Promise<void>((resolve) => {
      expect(res.write('only', () => resolve())).toBe(true);
    });
    res.end();

    const response = await reply;
    expect(await response.text()).toBe('only');
    await closed;

    expect(drains).toBe(0);
  });
});

describe('ServerResponse — header introspection (backlog net/http-server-introspection)', () => {
  it('getHeaders returns a null-proto clone preserving value types', () => {
    const { res } = exchange();
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('X-Num', 5);
    const h = res.getHeaders();
    expect(Object.getPrototypeOf(h)).toBeNull();
    expect(h['content-type']).toBe('text/plain');
    expect(h['x-num']).toBe(5); // number type preserved, like Node
  });

  it('getHeader preserves a numeric value', () => {
    const { res } = exchange();
    res.setHeader('X-Num', 5);
    expect(res.getHeader('X-NUM')).toBe(5);
  });

  it('getHeaderNames returns lowercased names in insertion order', () => {
    const { res } = exchange();
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('X-A', '1');
    res.setHeader('X-B', '2');
    expect(res.getHeaderNames()).toEqual(['content-type', 'x-a', 'x-b']);
  });

  it('hasHeader is case-insensitive', () => {
    const { res } = exchange();
    res.setHeader('Content-Type', 'text/plain');
    expect(res.hasHeader('CONTENT-TYPE')).toBe(true);
    expect(res.hasHeader('x-absent')).toBe(false);
  });

  it('appendHeader array-merges repeated values (case-insensitive)', () => {
    const { res } = exchange();
    res.appendHeader('Set-Cookie', 'a=1');
    res.appendHeader('set-cookie', 'b=2');
    expect(res.getHeader('set-cookie')).toEqual(['a=1', 'b=2']);
    // Name stays in its original insertion slot.
    expect(res.getHeaderNames()).toEqual(['set-cookie']);
  });

  it('appendHeader on a fresh name behaves like setHeader', () => {
    const { res } = exchange();
    res.appendHeader('X-One', 'v');
    expect(res.getHeader('x-one')).toBe('v');
  });

  it('appendHeader accepts an array value', () => {
    const { res } = exchange();
    res.appendHeader('Set-Cookie', ['a=1', 'b=2']);
    res.appendHeader('Set-Cookie', 'c=3');
    expect(res.getHeader('set-cookie')).toEqual(['a=1', 'b=2', 'c=3']);
  });

  it('setHeader/appendHeader/removeHeader throw ERR_HTTP_HEADERS_SENT after flush', () => {
    const { res } = exchange();
    res.setHeader('content-type', 'text/plain');
    res.flushHeaders();
    expect(codeOf(() => res.appendHeader('late', '1'))).toBe('ERR_HTTP_HEADERS_SENT');
    expect(codeOf(() => res.setHeader('late', '1'))).toBe('ERR_HTTP_HEADERS_SENT');
    expect(codeOf(() => res.removeHeader('content-type'))).toBe('ERR_HTTP_HEADERS_SENT');
  });

  it('interim/trailer methods loud-throw NotImplementedError', () => {
    const { res } = exchange();
    expect(() => res.writeContinue()).toThrow(NotImplementedError);
    expect(() => res.writeEarlyHints({ link: '</a.css>; rel=preload' })).toThrow(
      NotImplementedError,
    );
    expect(() => res.addTrailers({ 'x-trailer': '1' })).toThrow(NotImplementedError);
  });
});

describe('ServerResponse — pipe sink for Readable.fromWeb', () => {
  it('serves a WHATWG stream piped through the Node Readable adapter', async () => {
    const { res, reply } = exchange();
    res.writeHead(200, { 'content-type': 'text/plain' });
    const web = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('web-'));
        controller.enqueue(Buffer.from('stream'));
        controller.close();
      },
    });

    Readable.fromWeb(web).pipe(res);

    const response = await reply;
    expect(await response.text()).toBe('web-stream');
  });
});

describe('a reply written by the program on req.socket', () => {
  const raw = (bytes: string) => {
    const { req, reply } = exchange();
    const socket = req.socket as ServerSocket;
    socket.write(`HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${bytes}`);
    return { socket, reply };
  };

  it('takes chunks split anywhere', async () => {
    const { socket, reply } = raw('');
    for (const byte of '3;x=1\r\nabc\r\nA\r\n0123456789\r\n0\r\n\r\n') socket.write(byte);
    expect(await (await reply).text()).toBe('abc0123456789');
  });

  // Live v24.16.0: the client reports HPE_INVALID_CHUNK_SIZE and the server's socket closes.
  it.each(['zz\r\nabc\r\n', '1\r\nab\r\n', '1\r\n0\r\n\r\n\r\n'])('refuses %j', async (bytes) => {
    const { socket, reply } = raw(bytes);
    await expect((await reply).text()).rejects.toMatchObject({ code: 'HPE_INVALID_CHUNK_SIZE' });
    expect(socket.destroyed).toBe(true);
  });
});
