/**
 * One HTTP exchange with a sibling realm (ADR-0180, ADR-0633), both ends in this Node realm over the
 * `BroadcastChannel` the playground uses. A realm's death: `tests/browser-unit/fetch-loopback.spec.ts` (Node
 * keeps the Web Locks of a terminated thread).
 */
import { once } from 'node:events';
import type { HttpExchangeRequest } from '@riftydev/io';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exchangeWithPort } from '../http/exchange.ts';
import { serveSiblingRealms } from './loopback.ts';

const teardowns: (() => unknown)[] = [];
afterEach(async () => {
  for (const teardown of teardowns.splice(0)) await teardown();
});

const text = new TextEncoder();
const decode = (value: Uint8Array | undefined): string => new TextDecoder().decode(value);

function serve(port: number, dispatch: (request: Request) => Promise<Response>): void {
  teardowns.push(serveSiblingRealms(port, dispatch));
}

function send(port: number, request: Partial<HttpExchangeRequest> = {}): Promise<Response> {
  return exchangeWithPort(port, '127.0.0.1', {
    url: `http://localhost:${port}/`,
    method: request.body ? 'POST' : 'GET',
    headers: [],
    body: null,
    signal: new AbortController().signal,
    ...request,
  });
}

describe('an exchange with a sibling realm', () => {
  it('carries the request and the answer as they are: every header, HTML, no body', async () => {
    let seen: unknown;
    serve(6001, async (request) => {
      seen = [request.method, request.url, [...request.headers]];
      const headers = new Headers([
        ['content-type', 'text/html'],
        ['set-cookie', 'a=1'],
        ['set-cookie', 'b=2'],
      ]);
      return new Response('<html><head></head></html>', {
        status: 201,
        statusText: 'Made',
        headers,
      });
    });
    const sent: [string, string][] = [
      ['accept-encoding', 'gzip'],
      ['cookie', 'c=3'],
      ['host', 'localhost:6001'],
      ['user-agent', 'sdk/1'],
    ];
    const response = await send(6001, { url: 'http://localhost:6001/users?q=1', headers: sent });
    expect(seen).toEqual(['GET', 'http://localhost:6001/users?q=1', sent]);
    expect([response.status, response.statusText]).toEqual([201, 'Made']);
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await response.text()).toBe('<html><head></head></html>');
  });

  it('answers a null body as null', async () => {
    serve(6002, async () => new Response(null, { status: 204 }));
    const response = await send(6002);
    expect([response.status, response.body]).toEqual([204, null]);
  });

  it('is refused when no realm owns the port', async () => {
    await expect(send(6003)).rejects.toMatchObject({
      message: 'connect ECONNREFUSED 127.0.0.1:6003',
      code: 'ECONNREFUSED',
    });
  });

  it('is refused by a port bound after the request was made', async () => {
    const answer = send(6011);
    setTimeout(() => serve(6011, async () => new Response('late')), 50);
    await expect(answer).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('knows a slow owner from none', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    teardowns.push(() => vi.useRealTimers());
    let answer!: (response: Response) => void;
    serve(6004, ({ url }) =>
      url.endsWith('/quick')
        ? Promise.resolve(new Response())
        : new Promise((resolve) => {
            answer = resolve;
          }),
    );
    const response = send(6004);
    // The owner's word of the slow request is here before the quick one's answer.
    await send(6004, { url: 'http://localhost:6004/quick' });
    vi.advanceTimersByTime(60_000);
    answer(new Response('late'));
    expect(await (await response).text()).toBe('late');
  });

  it('streams both bodies at once, one chunk for one read', async () => {
    serve(6006, async (request) => new Response(request.body));
    let upload!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        upload = controller;
      },
    });
    const response = await send(6006, { body });
    const reader = response.body?.getReader();
    for (const part of ['a', 'b', 'c']) {
      upload.enqueue(text.encode(part));
      expect(decode((await reader?.read())?.value)).toBe(part);
    }
    upload.close();
    expect((await reader?.read())?.done).toBe(true);
  });

  it('stops the producer while the reader is behind, and splits what is too big to clone', async () => {
    const chunk = 64 * 1024;
    let produced = 0;
    const endless = (): ReadableStream<Uint8Array> =>
      new ReadableStream(
        {
          pull: (controller) => {
            produced += 1;
            controller.enqueue(new Uint8Array(2 * chunk).fill(produced));
          },
        },
        { highWaterMark: 0 },
      );
    serve(6007, async () => new Response(endless()));
    const response = await send(6007);
    const reader = response.body?.getReader();
    const { value } = (await reader?.read()) ?? {};
    expect([value?.byteLength, value?.[0]]).toEqual([chunk, 1]);
    // Another exchange goes by meanwhile: whatever the producer could send, it has.
    for (let i = 0; i < 20; i++) await (await send(6007)).body?.cancel();
    const others = 20 * 2;
    expect(produced - others).toBeLessThanOrEqual(3);
    await reader?.cancel();
  });
});

describe('an exchange that breaks', () => {
  it("the client's abort before the answer is the server's", async () => {
    let served!: (signal: AbortSignal) => void;
    const signalled = new Promise<AbortSignal>((resolve) => {
      served = resolve;
    });
    serve(6011, (request) => {
      served(request.signal);
      return new Promise(() => {});
    });
    const client = new AbortController();
    const response = send(6011, { signal: client.signal });
    const signal = await signalled;
    const reason = new Error('no longer');
    client.abort(reason);
    await expect(response).rejects.toBe(reason);
    if (!signal.aborted) await once(signal as never, 'abort');
    expect(signal.aborted).toBe(true);
  });

  it("dropping the answer's body cancels the server's", async () => {
    let cancelled!: () => void;
    const dropped = new Promise<void>((resolve) => {
      cancelled = resolve;
    });
    serve(6012, async () => {
      return new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(text.encode('x')),
          cancel: () => cancelled(),
        }),
      );
    });
    const response = await send(6012);
    await response.body?.cancel();
    await dropped;
  });

  it("a server's reset is the client's error, before the head and after it", async () => {
    const reset = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    serve(6013, async ({ url }) => {
      if (url.endsWith('/now')) throw reset();
      let pulls = 0;
      return new Response(
        new ReadableStream({
          pull: (controller) => {
            if (pulls++ === 0) controller.enqueue(text.encode('x'));
            else controller.error(reset());
          },
        }),
      );
    });
    const error = { message: 'socket hang up', code: 'ECONNRESET' };
    await expect(send(6013, { url: 'http://localhost:6013/now' })).rejects.toMatchObject(error);
    const response = await send(6013);
    await expect(response.text()).rejects.toMatchObject(error);
  });

  it('a server that drops the upload still answers', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(text.encode('more')),
      cancel: () => {
        cancelled = true;
      },
    });
    serve(6014, async (request) => {
      await request.body?.cancel();
      return new Response('enough');
    });
    const response = await send(6014, { body });
    expect(await response.text()).toBe('enough');
    expect(cancelled).toBe(true);
  });
});
