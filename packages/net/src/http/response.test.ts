import {
  Buffer,
  EventEmitter,
  NotImplementedError,
  Readable,
  finished,
  pipeline,
} from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { IncomingMessageFromFetch } from './request.ts';
import { ServerResponse } from './response.ts';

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
    const res = new ServerResponse();
    const events: string[] = [];
    res.on('drain', () => events.push('drain'));
    const first = Buffer.alloc(65532);
    expect(res.write(first, () => events.push('first'))).toBe(true);
    expect(res.write('🌊', 'utf8', () => events.push('second'))).toBe(false);
    expect(res.write('more', () => events.push('third'))).toBe(false);
    expect(res.writableNeedDrain).toBe(true);
    const reader = (await res.toResponse()).body!.getReader();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
    expect((await reader.read()).value?.length).toBe(first.length);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('🌊');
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
    const res = new ServerResponse();
    res.flushHeaders();
    const reader = (await res.toResponse()).body!.getReader();
    const pending = reader.read();
    expect(res.write(Buffer.alloc(65536))).toBe(false);
    const drained = new Promise<void>((resolve) => res.once('drain', () => resolve()));
    expect((await pending).value?.length).toBe(65536);
    await drained;
    res.end();
  });

  it('end under pressure suppresses drain and preserves callbacks, finish, close order', async () => {
    const res = new ServerResponse();
    const events: string[] = [];
    for (const name of ['drain', 'finish', 'close']) res.on(name, () => events.push(name));
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    expect(res.write(Buffer.alloc(65536), () => events.push('write'))).toBe(false);
    res.end('ff', 'hex', () => events.push('end'));
    expect(res.writableEnded).toBe(true);
    expect(res.writableNeedDrain).toBe(false);
    const bytes = new Uint8Array(await (await res.toResponse()).arrayBuffer());
    expect(bytes.length).toBe(65537);
    expect(bytes.at(-1)).toBe(255);
    await closed;
    expect(events).toEqual(['write', 'finish', 'end', 'close']);
    expect(res.writableFinished).toBe(true);
  });

  it('cancellation releases pending callbacks once without finish or drain', async () => {
    const res = new ServerResponse();
    const events: unknown[] = [];
    for (const name of ['drain', 'finish', 'close', 'error']) res.on(name, () => events.push(name));
    const closed = new Promise<void>((resolve) => res.once('close', () => resolve()));
    expect(
      res.write(Buffer.alloc(65536), (e) => events.push((e as NodeJS.ErrnoException)?.code)),
    ).toBe(false);
    await (await res.toResponse()).body!.cancel();
    await closed;
    res.destroy();
    expect(res.writableFinished).toBe(false);
    expect(res.writableNeedDrain).toBe(false);
    expect(res.write('late', (e) => events.push((e as NodeJS.ErrnoException)?.code))).toBe(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(['ECANCELED', 'close', 'ERR_STREAM_DESTROYED']);
  });

  it('server destroy preserves the write error and breaks the response body', async () => {
    const res = new ServerResponse();
    const boom = new Error('boom');
    const errors: unknown[] = [];
    res.write(Buffer.alloc(65536), (e) => errors.push(e));
    const reader = (await res.toResponse()).body!.getReader();
    res.destroy(boom);
    await expect(reader.read()).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(errors).toEqual([boom]);
  });

  it('accepts a small end synchronously and refuses another callback', async () => {
    const res = new ServerResponse();
    const events: unknown[] = [];
    res.end('ok', () => events.push('end'));
    expect(res.writableFinished).toBe(true);
    res.end((e) => events.push((e as NodeJS.ErrnoException)?.code));
    expect(events).toEqual(['ERR_STREAM_ALREADY_FINISHED']);
    res.destroy();
    expect(await (await res.toResponse()).text()).toBe('ok');
    expect(events).toEqual(['ERR_STREAM_ALREADY_FINISHED', 'end']);
  });

  it('destroy before dispatch resets the exchange and fails queued writes', async () => {
    const res = new ServerResponse();
    const events: unknown[] = [];
    res.write(Buffer.alloc(65536), (e) => events.push((e as NodeJS.ErrnoException)?.code));
    res.destroy();
    await expect(res.toResponse()).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(events).toEqual(['ERR_STREAM_DESTROYED']);
  });

  it('pipeline keeps the source error when teardown closes the response', async () => {
    const res = new ServerResponse();
    const boom = new Error('failed source');
    const src = new Readable({
      read() {
        this.destroy(boom);
      },
    });
    const result = pipeline(src, res);
    await expect(result).rejects.toBe(boom);
    await expect(res.toResponse()).rejects.toMatchObject({ code: 'ECONNRESET' });
  });

  it('cancels even when destroy races the first fulfilled body read', async () => {
    const res = new ServerResponse();
    res.write(Buffer.alloc(65536));
    const response = await res.toResponse();
    const msg = new IncomingMessageFromFetch(response);
    msg.destroy();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(response.body!.locked).toBe(false);
    expect(res.destroyed).toBe(true);
    expect(res.writableFinished).toBe(false);
  });

  it('cancels when destroy follows read before the demand continuation runs', async () => {
    const res = new ServerResponse();
    const drained = new Promise<void>((resolve) => res.once('drain', () => resolve()));
    res.write(Buffer.alloc(65536));
    const response = await res.toResponse();
    const msg = new IncomingMessageFromFetch(response);
    await drained;
    expect(res.write(Buffer.alloc(65536))).toBe(false);
    expect(msg.read()).toHaveLength(65536);
    msg.destroy();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(response.body!.locked).toBe(false);
    expect(res.destroyed).toBe(true);
    expect(res.writableNeedDrain).toBe(false);
  });

  it('finished observes close in listener order and reports an already closed response', async () => {
    for (const abort of [false, true]) {
      const res = new ServerResponse();
      const events: string[] = [];
      const record = (e?: Error) => events.push((e as NodeJS.ErrnoException)?.code ?? 'ok');
      finished(res, record);
      res.on('finish', () => events.push('finish'));
      res.on('close', () => {
        events.push('close');
        const cleanup = finished(res, () => events.push('cancelled'));
        cleanup();
        finished(res, record);
        events.push('registered');
      });
      if (abort) res.destroy();
      else res.end('ok');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(events).toEqual(
        abort
          ? ['ERR_STREAM_PREMATURE_CLOSE', 'close', 'registered', 'ERR_STREAM_PREMATURE_CLOSE']
          : ['finish', 'ok', 'close', 'registered', 'ok'],
      );
    }
  });

  it('releases the body reader and cancels the writer on destroy while waiting for demand', async () => {
    const res = new ServerResponse();
    const large = Buffer.alloc(65536);
    const next = new Promise<void>((resolve) => res.once('drain', () => resolve()));
    res.write(large);
    const response = await res.toResponse();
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
    const res = new ServerResponse();
    res.statusCode = 204;
    const events: string[] = [];
    res.on('drain', () => events.push('drain'));
    expect(res.write(Buffer.alloc(65536), () => events.push('write'))).toBe(true);
    res.end();
    expect((await res.toResponse()).body).toBeNull();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(['write']);
  });

  it('reports write after end asynchronously to the callback then the listener', async () => {
    const res = new ServerResponse();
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
    const res = new ServerResponse();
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

    const response = await res.toResponse();
    expect(await response.text()).toBe('only');
    await closed;

    expect(drains).toBe(0);
  });
});

describe('ServerResponse — header introspection (backlog net/http-server-introspection)', () => {
  it('getHeaders returns a null-proto clone preserving value types', () => {
    const res = new ServerResponse();
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('X-Num', 5);
    const h = res.getHeaders();
    expect(Object.getPrototypeOf(h)).toBeNull();
    expect(h['content-type']).toBe('text/plain');
    expect(h['x-num']).toBe(5); // number type preserved, like Node
  });

  it('getHeader preserves a numeric value', () => {
    const res = new ServerResponse();
    res.setHeader('X-Num', 5);
    expect(res.getHeader('X-NUM')).toBe(5);
  });

  it('getHeaderNames returns lowercased names in insertion order', () => {
    const res = new ServerResponse();
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('X-A', '1');
    res.setHeader('X-B', '2');
    expect(res.getHeaderNames()).toEqual(['content-type', 'x-a', 'x-b']);
  });

  it('hasHeader is case-insensitive', () => {
    const res = new ServerResponse();
    res.setHeader('Content-Type', 'text/plain');
    expect(res.hasHeader('CONTENT-TYPE')).toBe(true);
    expect(res.hasHeader('x-absent')).toBe(false);
  });

  it('appendHeader array-merges repeated values (case-insensitive)', () => {
    const res = new ServerResponse();
    res.appendHeader('Set-Cookie', 'a=1');
    res.appendHeader('set-cookie', 'b=2');
    expect(res.getHeader('set-cookie')).toEqual(['a=1', 'b=2']);
    // Name stays in its original insertion slot.
    expect(res.getHeaderNames()).toEqual(['set-cookie']);
  });

  it('appendHeader on a fresh name behaves like setHeader', () => {
    const res = new ServerResponse();
    res.appendHeader('X-One', 'v');
    expect(res.getHeader('x-one')).toBe('v');
  });

  it('appendHeader accepts an array value', () => {
    const res = new ServerResponse();
    res.appendHeader('Set-Cookie', ['a=1', 'b=2']);
    res.appendHeader('Set-Cookie', 'c=3');
    expect(res.getHeader('set-cookie')).toEqual(['a=1', 'b=2', 'c=3']);
  });

  it('setHeader/appendHeader/removeHeader throw ERR_HTTP_HEADERS_SENT after flush', () => {
    const res = new ServerResponse();
    res.setHeader('content-type', 'text/plain');
    res.flushHeaders();
    expect(codeOf(() => res.appendHeader('late', '1'))).toBe('ERR_HTTP_HEADERS_SENT');
    expect(codeOf(() => res.setHeader('late', '1'))).toBe('ERR_HTTP_HEADERS_SENT');
    expect(codeOf(() => res.removeHeader('content-type'))).toBe('ERR_HTTP_HEADERS_SENT');
  });

  it('interim/trailer methods loud-throw NotImplementedError', () => {
    const res = new ServerResponse();
    expect(() => res.writeContinue()).toThrow(NotImplementedError);
    expect(() => res.writeEarlyHints({})).toThrow(NotImplementedError);
    expect(() => res.addTrailers({ 'x-trailer': '1' })).toThrow(NotImplementedError);
  });
});

describe('ServerResponse — pipe sink for Readable.fromWeb', () => {
  it('waits for an already full response to drain before the first piped chunk', async () => {
    const res = new ServerResponse();
    const events: string[] = [];
    expect(res.write(Buffer.alloc(65536, 1))).toBe(false);
    res.once('drain', () => events.push('drain'));
    const src = Readable.from([Buffer.alloc(262144, 2)]);
    src.pipe(res);
    src.on('data', () => events.push('data'));
    const body = await res.toResponse();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(res.writableLength).toBe(65536);
    expect(events).toEqual([]);
    const bytes = new Uint8Array(await body.arrayBuffer());
    expect(events).toEqual(['drain', 'data']);
    expect(bytes.length).toBe(327680);
    expect(bytes[65535]).toBe(1);
    expect(bytes[65536]).toBe(2);
  });

  it('releases initial pressure on detach, leaving the other response in control', async () => {
    const a = new ServerResponse();
    const b = new ServerResponse();
    expect(a.write(Buffer.alloc(65536))).toBe(false);
    expect(b.write(Buffer.alloc(65536))).toBe(false);
    const src = new Readable({ read() {} });
    src.pipe(a);
    src.pipe(b);
    src.push('tail');
    src.push(null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(src.readableLength).toBe(4);
    src.unpipe(a);
    expect(a.listenerCount('drain')).toBe(0);
    a.end();
    expect((await (await a.toResponse()).arrayBuffer()).byteLength).toBe(65536);
    expect(src.readableLength).toBe(4);
    const reader = (await b.toResponse()).body!.getReader();
    expect((await reader.read()).value).toHaveLength(65536);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('tail');
    expect((await reader.read()).done).toBe(true);
  });

  it('resumes a plain sink without a pressure flag when a full response disconnects', async () => {
    class TextSink extends EventEmitter {
      text = '';
      write(chunk: unknown) {
        this.text += String(chunk);
        return true;
      }
      end() {
        this.emit('finish');
      }
    }
    const sink = new TextSink();
    const done = new Promise<void>((resolve) => sink.once('finish', () => resolve()));
    const res = new ServerResponse();
    expect(res.write(Buffer.alloc(65536))).toBe(false);
    const src = Readable.from(['one', 'two']);
    src.pipe(sink);
    src.pipe(res);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sink.text).toBe('');
    res.destroy();
    await done;
    expect(sink.text).toBe('onetwo');
  });

  it('keeps the other pipe live and pauses only on last removal, ignoring stale drains', async () => {
    const src = new Readable({ read() {} });
    const first = new ServerResponse();
    const second = new ServerResponse();
    let pauses = 0;
    src.on('pause', () => pauses++);
    src.pipe(first);
    src.pipe(second, { end: false });
    first.destroy();
    await new Promise<void>((resolve) => first.once('close', () => resolve()));
    expect(pauses).toBe(0);
    src.push('live');
    const body = await second.toResponse();
    second.end();
    expect(await body.text()).toBe('live');
    await new Promise<void>((resolve) => setImmediate(resolve));
    src.unpipe(second);
    src.unpipe();
    first.emit('drain');
    second.emit('drain');
    src.push('kept');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(pauses).toBe(1);
    expect(src.readableLength).toBe(4);
    for (const event of ['data', 'end', 'error']) expect(src.listenerCount(event)).toBe(0);
    for (const dest of [first, second])
      for (const event of ['drain', 'error', 'finish', 'close'])
        expect(dest.listenerCount(event)).toBe(0);
    src.destroy();
  });

  it('releases only the detached writer’s pressure and preserves an end:false destination', async () => {
    const src = new Readable({ read() {} });
    const a = new ServerResponse();
    const b = new ServerResponse();
    src.pipe(a);
    src.pipe(b, { end: false });
    src.push(Buffer.alloc(65536));
    const body = await b.toResponse();
    src.push('tail');
    src.push(null);
    const ended = new Promise<void>((resolve) => src.once('end', () => resolve()));
    const reader = body.body!.getReader();
    expect((await reader.read()).value).toHaveLength(65536);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(src.readableLength).toBe(4);
    a.destroy();
    await ended;
    expect(b.writableEnded).toBe(false);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('tail');
    b.end();
    expect((await reader.read()).done).toBe(true);
  });

  it('ends the pipeline only after source EOF and releases the wiring on either outcome', async () => {
    for (const early of [false, true]) {
      const src = new Readable({ read() {} });
      const res = new ServerResponse();
      const calls: unknown[] = [];
      pipeline(src, res, (err?: NodeJS.ErrnoException) => calls.push(err?.code));
      src.push('first');
      const body = await res.toResponse();
      if (early) res.end();
      else src.push(null);
      expect(await body.text()).toBe('first');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(calls).toEqual([early ? 'ERR_STREAM_PREMATURE_CLOSE' : undefined]);
      if (early) expect(src.destroyed).toBe(true);
      for (const stream of [src, res])
        for (const event of ['error', 'close', 'finish', 'end', 'drain', 'data'])
          expect(stream.listenerCount(event), event).toBe(0);
    }
  });

  it('serves a WHATWG stream piped through the Node Readable adapter', async () => {
    const res = new ServerResponse();
    res.writeHead(200, { 'content-type': 'text/plain' });
    const web = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('web-'));
        controller.enqueue(Buffer.from('stream'));
        controller.close();
      },
    });

    Readable.fromWeb(web).pipe(res);

    const response = await res.toResponse();
    expect(await response.text()).toBe('web-stream');
  });
});
