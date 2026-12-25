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

const replies = new WeakMap<object, Promise<Response>>();
const served = () => {
  const { res, reply } = exchange();
  replies.set(res, reply);
  return res;
};
const replyOf = (res: object) => replies.get(res) as Promise<Response>;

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

  it('cancellation of a body that ends with its connection closes the connection', async () => {
    const { req, res, reply } = exchange();
    const events: string[] = [];
    res.on('close', () => events.push('res'));
    const closed = new Promise<void>((resolve) => req.socket.on('close', () => resolve()));
    res.removeHeader('Transfer-Encoding');
    res.write(Buffer.alloc(65536), (e) => events.push((e as { code?: string }).code ?? ''));
    await (await reply).body!.cancel();
    await closed;
    expect(events).toEqual(['ECANCELED', 'res']);
  });

  it('server destroy cancels the write under way and breaks the response body', async () => {
    const { res, reply } = exchange();
    const boom = new Error('boom');
    const errors: unknown[] = [];
    res.write(Buffer.alloc(65536), (e) => errors.push(e));
    const reader = (await reply).body!.getReader();
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    res.destroy(boom);
    // Live v24.16.0: the client gets the 65536 bytes that were sent, then the error.
    expect((await reader.read()).value?.length).toBe(65536);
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

  // The client may be a browser's preview, which never tells that it has left.
  it('whole, closes the connection without end()', async () => {
    const { socket, reply } = raw('');
    const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()));
    const written = new Promise((resolve) => socket.write('2\r\nok\r\n0\r\n\r\n', resolve));
    expect(await (await reply).text()).toBe('ok');
    expect(await written).toBeFalsy();
    await closed;
  });

  // Live v24.16.0: the client reports HPE_INVALID_CHUNK_SIZE and the server's socket closes.
  it.each(['zz\r\nabc\r\n', '1\r\nab\r\n', '1\r\n0\r\n\r\n\r\n'])('refuses %j', async (bytes) => {
    const { socket, reply } = raw(bytes);
    await expect((await reply).text()).rejects.toMatchObject({ code: 'HPE_INVALID_CHUNK_SIZE' });
    expect(socket.destroyed).toBe(true);
  });
});

// As Chromium reads live v24.16.0; Node's own client refuses them (HPE_INVALID_*).
describe('ServerResponse — a length that does not frame the body', () => {
  it.each([
    [{ 'Transfer-Encoding': 'chunked', 'Content-Length': 5 }],
    [{ 'Content-Length': Number.NaN }],
    [{ 'Content-Length': '5, 5' }],
    [{ 'Content-Length': '2oops' }],
    [{ 'Content-Length': 2.4 }],
  ])('%j', async (headers) => {
    const res = served();
    res.writeHead(200, headers);
    res.end('hello');
    expect(await (await replyOf(res)).text()).toBe('hello');
  });
});

describe('ServerResponse — statusMessage Node parity', () => {
  it('defaults statusMessage from STATUS_CODES on writeHead(status, headers) and implicit flush', async () => {
    const res = served();
    expect(res.statusMessage).toBeUndefined();
    const blockedBody =
      'Blocked request. This host ("evil.example") is not allowed.\n' +
      'To allow this host, add "evil.example" to `server.allowedHosts` in vite.config.js.';
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    expect(res.statusMessage).toBe('Forbidden');
    res.end(blockedBody);

    const response = await replyOf(res);
    expect(response.status).toBe(403);
    expect(response.statusText).toBe('Forbidden');
    expect(response.headers.get('content-type')).toBe('text/plain');
    expect(await response.text()).toBe(blockedBody);
  });

  it('resolves implicit statusCode, custom reason, explicit empty reason, and unknown code like Node', async () => {
    const implicit = served();
    implicit.statusCode = 403;
    implicit.end('blocked');
    expect((await replyOf(implicit)).statusText).toBe('Forbidden');

    const custom = served();
    custom.writeHead(403, 'Host Blocked', { 'content-type': 'text/plain' });
    custom.end('blocked');
    expect((await replyOf(custom)).statusText).toBe('Host Blocked');

    const explicitEmpty = served();
    explicitEmpty.writeHead(403, '');
    explicitEmpty.end('blocked');
    expect((await replyOf(explicitEmpty)).statusText).toBe('');

    const resetEmpty = served();
    resetEmpty.statusCode = 403;
    resetEmpty.statusMessage = '';
    resetEmpty.end('blocked');
    expect((await replyOf(resetEmpty)).statusText).toBe('Forbidden');

    const unknownCode = served();
    unknownCode.writeHead(499);
    unknownCode.end('unknown');
    expect((await replyOf(unknownCode)).statusText).toBe('unknown');
  });

  it('matches Node 24 writeHead overloads, flat array headers, commit immutability, and ERR_HTTP_HEADERS_SENT', async () => {
    // 3-arg writeHead(status, undefined | null, headers) preserves 3rd-arg headers.
    for (const reason of [undefined, null] as const) {
      const res = served();
      res.writeHead(403, reason, { 'Content-Type': 'text/plain', 'X-Num': 42 });
      expect(res.headersSent).toBe(true);
      res.end('blocked');
      const response = await replyOf(res);
      expect(response.status).toBe(403);
      expect(response.statusText).toBe('Forbidden');
      expect(response.headers.get('content-type')).toBe('text/plain');
      expect(response.headers.get('x-num')).toBe('42');
      expect(response.headers.get('transfer-encoding')).toBe('chunked');
      expect(response.headers.get('content-length')).toBeNull();
    }

    // Flat header array form (2-arg and 3-arg) overwrites setHeader and appends duplicates.
    const arrRes = served();
    arrRes.setHeader('x-a', '1');
    arrRes.writeHead(403, ['x-a', '2', 'x-a', '3', 'X-Test', 'yes']);
    arrRes.end('blocked');
    const arrResp = await replyOf(arrRes);
    expect(arrResp.status).toBe(403);
    expect(arrResp.statusText).toBe('Forbidden');
    expect(arrResp.headers.get('x-a')).toBe('2, 3');
    expect(arrResp.headers.get('x-test')).toBe('yes');

    const arr3Res = served();
    arr3Res.writeHead(403, 'Custom', ['X-Test', 'three-arg']);
    arr3Res.end('blocked');
    const arr3Resp = await replyOf(arr3Res);
    expect(arr3Resp.statusText).toBe('Custom');
    expect(arr3Resp.headers.get('x-test')).toBe('three-arg');

    // Odd-length flat header array throws ERR_INVALID_ARG_VALUE and leaves headersSent false.
    const oddRes = served();
    expect(codeOf(() => oddRes.writeHead(403, ['only-key']))).toBe('ERR_INVALID_ARG_VALUE');
    expect(oddRes.headersSent).toBe(false);

    // writeHead commits status/statusMessage/headers immediately; later mutations do not change wire head,
    // and second writeHead / setHeader throw ERR_HTTP_HEADERS_SENT.
    const committed = served();
    committed.writeHead(403, '');
    expect(committed.headersSent).toBe(true);
    expect(codeOf(() => committed.writeHead(200))).toBe('ERR_HTTP_HEADERS_SENT');
    expect(codeOf(() => committed.setHeader('x-late', '1'))).toBe('ERR_HTTP_HEADERS_SENT');
    committed.statusCode = 200;
    committed.statusMessage = undefined;
    committed.end('blocked');
    const committedResp = await replyOf(committed);
    expect(committedResp.status).toBe(403);
    expect(committedResp.statusText).toBe('');

    // writeHead + destroy (without flushHeaders) resets before head lands; writeHead + flushHeaders + destroy delivers head then resets body.
    const destroyedBeforeFlush = served();
    destroyedBeforeFlush.writeHead(200);
    destroyedBeforeFlush.destroy();
    await expect(replyOf(destroyedBeforeFlush)).rejects.toMatchObject({
      code: 'ECONNRESET',
    });

    const destroyedAfterFlush = served();
    destroyedAfterFlush.writeHead(200);
    destroyedAfterFlush.flushHeaders();
    const flushedResp = await replyOf(destroyedAfterFlush);
    expect(flushedResp.status).toBe(200);
    destroyedAfterFlush.destroy();
    await expect(flushedResp.body!.getReader().read()).rejects.toMatchObject({
      code: 'ECONNRESET',
    });

    // Synchronous writeHead + flushHeaders + destroy BEFORE toResponse() (as in HttpServer dispatch)
    // still preserves the flushed 200 head and surfaces ECONNRESET on the body stream.
    const syncFlushedThenDestroyed = served();
    syncFlushedThenDestroyed.writeHead(200);
    syncFlushedThenDestroyed.flushHeaders();
    syncFlushedThenDestroyed.destroy();
    const syncFlushedResp = await replyOf(syncFlushedThenDestroyed);
    expect(syncFlushedResp.status).toBe(200);
    await expect(syncFlushedResp.body!.getReader().read()).rejects.toMatchObject({
      code: 'ECONNRESET',
    });

    // Overload edges: (status, objA, objB) -> objB; (status, false, objA) -> objA; nested [[k, v], ...].
    const twoObj = served();
    twoObj.writeHead(200, { 'x-t': 'first' }, { 'x-t': 'second' });
    twoObj.end();
    expect((await replyOf(twoObj)).headers.get('x-t')).toBe('second');

    const falseObj = served();
    falseObj.writeHead(200, false, { 'x-t': 'after-false' });
    falseObj.end();
    expect((await replyOf(falseObj)).headers.get('x-t')).toBe('after-false');

    const nested = served();
    nested.writeHead(200, [
      ['x-p', '1'],
      ['x-p', '2'],
      ['x-q', 9],
    ]);
    nested.end();
    const nestedResp = await replyOf(nested);
    expect(nestedResp.headers.get('x-p')).toBe('1, 2');
    expect(nestedResp.headers.get('x-q')).toBe('9');

    // Progressive getHeader/getHeaders merge only when setHeader ran beforehand (matching Node 24).
    const prog = served();
    prog.setHeader('x-a', '1');
    prog.writeHead(200, ['x-a', '2', 'x-a', '3', 'z', 42]);
    expect(prog.getHeaders()).toEqual({ 'x-a': ['2', '3'], z: 42 });

    const noProg = served();
    noProg.writeHead(200, { 'x-only': '1' });
    expect(noProg.getHeader('x-only')).toBeUndefined();
    expect(noProg.getHeaders()).toEqual({});

    // Status coercion matches Node 24 (`'403'` and `403.7` -> 403 Forbidden).
    for (const coerced of ['403' as unknown as number, 403.7]) {
      const r = served();
      r.writeHead(coerced, { 'x-c': '1' });
      r.end('ok');
      const resp = await replyOf(r);
      expect(resp.status).toBe(403);
      expect(resp.statusText).toBe('Forbidden');
    }

    // setHeader + removeHeader still retains progressive header store mode.
    const removedProg = served();
    removedProg.setHeader('x', '1');
    removedProg.removeHeader('x');
    removedProg.writeHead(200, { y: 2 });
    expect(removedProg.getHeaders()).toEqual({ y: 2 });

    // Validation runs before headersSent = true (matching Node 24's exact incremental mutation
    // and error precedence: progressive headers apply one-by-one before statusMessage validation;
    // invalid statusMessage persists until cleared and also rejects implicit flush cleanly).
    const invalid = served();
    invalid.setHeader('x', '1');
    expect(codeOf(() => invalid.writeHead(99))).toBe('ERR_HTTP_INVALID_STATUS_CODE');
    expect(codeOf(() => invalid.writeHead(1000))).toBe('ERR_HTTP_INVALID_STATUS_CODE');
    expect(codeOf(() => invalid.writeHead(200, 'Bad\r\nReason'))).toBe('ERR_INVALID_CHAR');
    expect(codeOf(() => invalid.writeHead(200, { 'x-ok': '1' }))).toBe('ERR_INVALID_CHAR');
    invalid.statusMessage = undefined;
    expect(codeOf(() => invalid.writeHead(403, 'bad\nreason', { 'bad name': '2' }))).toBe(
      'ERR_INVALID_HTTP_TOKEN',
    );
    invalid.statusMessage = undefined;
    expect(codeOf(() => invalid.writeHead(200, { 'x-u': undefined }))).toBe(
      'ERR_HTTP_INVALID_HEADER_VALUE',
    );
    expect(codeOf(() => invalid.writeHead(200, { y: 2, x: 'a\nb' }))).toBe('ERR_INVALID_CHAR');
    expect(invalid.getHeaders()).toEqual({ x: '1', 'x-ok': '1', y: 2 });
    expect(codeOf(() => invalid.writeHead(200, ['x', 'a\x01b']))).toBe('ERR_INVALID_CHAR');
    expect(invalid.getHeader('x')).toBeUndefined();
    expect(invalid.headersSent).toBe(false);
    invalid.writeHead(200, ['', 'skip', 'z', '1']);
    expect(invalid.getHeaders()).toEqual({ 'x-ok': '1', y: 2, z: '1' });
    invalid.end('recovered');
    expect((await replyOf(invalid)).headers.get('z')).toBe('1');

    // Progressive mode allows `undefined` inside array header values (Node's setHeader behavior).
    const progArrUndef = served();
    progArrUndef.setHeader('a', '0');
    progArrUndef.writeHead(200, { q: ['a', undefined] as unknown as string[] });
    progArrUndef.end();
    expect((await replyOf(progArrUndef)).headers.get('q')).toBe('a, undefined');

    // Implicit flush recovery after invalid statusMessage or statusCode leaves headersSent=false and delivers on retry.
    const implicitRecover = served();
    expect(codeOf(() => implicitRecover.writeHead(403, 'bad\nreason'))).toBe('ERR_INVALID_CHAR');
    expect(codeOf(() => implicitRecover.end('x'))).toBe('ERR_INVALID_CHAR');
    expect(implicitRecover.headersSent).toBe(false);
    expect(implicitRecover.writableEnded).toBe(false);
    implicitRecover.statusMessage = 'Forbidden';
    implicitRecover.end('recovered-body');
    const recoveredResp = await replyOf(implicitRecover);
    expect(recoveredResp.status).toBe(403);
    expect(recoveredResp.statusText).toBe('Forbidden');
    expect(await recoveredResp.text()).toBe('recovered-body');

    const implicitStatus = served();
    implicitStatus.statusCode = 99;
    expect(codeOf(() => implicitStatus.end('x'))).toBe('ERR_HTTP_INVALID_STATUS_CODE');
    expect(implicitStatus.headersSent).toBe(false);
    expect(implicitStatus.writableEnded).toBe(false);
    implicitStatus.statusCode = 403.7;
    implicitStatus.end('ok');
    const statusResp = await replyOf(implicitStatus);
    expect(statusResp.status).toBe(403);
    expect(statusResp.statusText).toBe('Forbidden');

    // Null-prototype _headers prevents Object.prototype.constructor collision; two-pass array & lazy empty-key object.
    const ctor = served();
    ctor.setHeader('a', '0');
    ctor.writeHead(200, ['constructor', 'abc']);
    ctor.end();
    expect((await replyOf(ctor)).headers.get('constructor')).toBe('abc');

    const twoPass = served();
    twoPass.setHeader('a', '1');
    twoPass.setHeader('b', '2');
    expect(codeOf(() => twoPass.writeHead(200, ['a', 'bad\nval', 'b', 'y']))).toBe(
      'ERR_INVALID_CHAR',
    );
    expect(twoPass.getHeaders()).toEqual({});

    const lazyEmpty = served();
    lazyEmpty.setHeader('a', '1');
    let emptyGetterCalled = false;
    const objWithEmptyGetter = {
      get ''() {
        emptyGetterCalled = true;
        return 'v';
      },
      z: '2',
    };
    lazyEmpty.writeHead(200, objWithEmptyGetter);
    expect(emptyGetterCalled).toBe(false);
    expect(lazyEmpty.getHeaders()).toEqual({ a: '1', z: '2' });

    const coercedBeforeReason = served();
    coercedBeforeReason.statusCode = 403.7;
    coercedBeforeReason.statusMessage = 'bad\nreason';
    expect(codeOf(() => coercedBeforeReason.end('x'))).toBe('ERR_INVALID_CHAR');
    expect(coercedBeforeReason.statusCode).toBe(403);
    expect(coercedBeforeReason.headersSent).toBe(false);
  });
});
