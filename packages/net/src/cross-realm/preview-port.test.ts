/**
 * The page's client of a server in the project, over the exchange any other process has with it
 * (`loopback.test.ts`): both ends in this realm, over the `BroadcastChannel` the playground uses.
 */

import { randomBytes } from 'node:crypto';
import { deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from '../net.ts';
import { portsHoldLoop } from '../registry.ts';
import { serveSiblingRealms } from './loopback.ts';
import { bridgeCrossRealmPreview } from './preview-port.ts';
import { getPreviewTransportError } from './preview-transport-error.ts';

const teardowns: (() => void)[] = [];
const cleanup = { add: (teardown: () => void) => void teardowns.push(teardown) };
afterEach(() => {
  for (const teardown of teardowns.splice(0).reverse()) teardown();
});

/** As the service worker asks for a page of the preview. */
const asPage = (port: number) =>
  bridgeCrossRealmPreview(port).dispatchStruct({
    url: 'http://preview.local/',
    method: 'GET',
    headers: {},
    body: null,
    browser: { mode: 'navigate', destination: 'iframe' },
  });

describe('cross-realm preview — text/html WS bridge injection (ADR-0189)', () => {
  it('injects the marker-guarded bridge script into text/html responses ', async () => {
    const html = '<!doctype html><html><head></head><body>app</body></html>';
    const bytes = new TextEncoder().encode(html);
    cleanup.add(
      serveSiblingRealms(5111, async () => {
        return new Response(bytes, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'content-length': String(bytes.byteLength),
          },
        });
      }),
    );
    const response = await asPage(5111);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain('<script data-rifty-ws-bridge>');
    expect(body).toContain('__riftyWebSocketBridgeInstalled');
    expect(body).toContain('<body>app</body>');
    expect(response.headers.get('content-length')).toBeNull();
  });

  it('leaves non-HTML responses byte-identical', async () => {
    const payload = JSON.stringify({ rows: [1, 2, 3] });
    cleanup.add(
      serveSiblingRealms(5112, async () => {
        return new Response(payload, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }),
    );
    const handler = bridgeCrossRealmPreview(5112);
    cleanup.add(handler.dispose);

    const response = await handler(new Request('http://preview.local/api'));
    expect(await response.text()).toBe(payload);
  });

  it('decompresses gzip html, injects, and re-serves identity ', async () => {
    const html = '<!doctype html><html><head></head><body>zipped</body></html>';
    const gzipped = await compressBytes(new TextEncoder().encode(html), 'gzip');
    cleanup.add(
      serveSiblingRealms(5114, async () => {
        return new Response(gzipped, {
          status: 200,
          headers: {
            'content-type': 'text/html',
            'content-encoding': 'gzip',
            'content-length': String(gzipped.byteLength),
          },
        });
      }),
    );
    const response = await asPage(5114);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain('<script data-rifty-ws-bridge>');
    expect(body).toContain('<body>zipped</body>');
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(response.headers.get('content-length')).toBeNull();
  });

  /** The page's answer to a server's bytes, without the script. */
  const shown = async (port: number, body: Uint8Array, headers: Record<string, string>) => {
    cleanup.add(
      serveSiblingRealms(port, async () => new Response(new Uint8Array(body), { headers })),
    );
    const response = await asPage(port);
    expect(response.status).toBe(200);
    const page = Buffer.from(await response.arrayBuffer());
    const from = page.indexOf('<script data-rifty-ws-bridge>');
    expect(from).toBeGreaterThan(-1);
    const rest = page.subarray(page.indexOf('</script>', from) + '</script>'.length);
    return { page: Buffer.concat([page.subarray(0, from), rest]), headers: response.headers };
  };

  // `tests/browser-unit/preview-documents.spec.ts` has these beside live Node, and damage: this host's decoder
  // tells of it late.
  it.each([
    ['gzip', gzipSync, 8],
    ['gzip', gzipSync, 200_000],
    ['deflate', deflateSync, 4],
  ] as const)('shows a %s body without its end', async (coding, compress, lost) => {
    const html = `<html>${'<p>'.repeat(200_000)}${randomBytes(300_000).toString('hex')}`;
    const { page } = await shown(5123, compress(html).subarray(0, -lost), {
      'content-type': 'text/html',
      'content-encoding': coding,
    });
    expect(html.startsWith(page.toString())).toBe(true);
    expect(page.byteLength).toBeGreaterThan(lost === 200_000 ? 700_000 : html.length - 1);
  });

  it.each([null, 'gzip'])('hands over what came before its server broke (%s)', async (coding) => {
    const html = `<html>${randomBytes(200_000).toString('hex')}`;
    const page = coding ? gzipSync(html) : Buffer.from(html);
    let parts = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (parts++ === 0) controller.enqueue(page.subarray(0, 100_000));
        else controller.error(new Error('gone'));
      },
    });
    const headers = { 'content-type': 'text/html', ...(coding && { 'content-encoding': coding }) };
    cleanup.add(serveSiblingRealms(5124, async () => new Response(body, { headers })));
    const response = await asPage(5124);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const { value } = await reader.read();
    expect(value?.byteLength).toBeGreaterThan(100_000);
    await expect(reader.read()).rejects.toThrow('gone');
  });

  it.each([
    ['br', 'text/html'],
    ['zstd', 'application/json'],
    ['gzip, br', 'text/plain'],
  ])('refuses %s of %s LOUD: nothing here decodes it', async (coding, type) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const headers = { 'content-type': type, 'content-encoding': coding };
    cleanup.add(
      serveSiblingRealms(5115, async () => new Response(new Uint8Array([1, 2, 3]), { headers })),
    );
    const response = await asPage(5115);
    expect(response.status).toBe(502);
    expect(await response.text()).toContain(`content-encoding "${coding.replace('gzip, ', '')}"`);
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();
  });

  // `привет` in windows-1251 between ASCII. The page reads each as it reads what Node sends (Chromium 148).
  const cyrillic = (head: string) =>
    Buffer.concat([
      Buffer.from(`<!doctype html><html><head>${head}</head><body>`),
      Buffer.from([0xef, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
    ]);
  it.each([
    ['the header', 'text/html; charset=windows-1251', cyrillic('')],
    ['a meta', 'text/html', cyrillic('<meta charset="windows-1251">')],
    [
      'the other form of a meta',
      'text/html',
      cyrillic('<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">'),
    ],
    ['nobody', 'text/html', cyrillic('')],
    ['a header no browser knows', 'text/html; charset=x-unknown-9', cyrillic('')],
    ['a mark before a fragment', 'text/html', Buffer.from('\ufeff<p>привет</p>')],
  ])('keeps every byte of a document whose charset %s tells', async (_, type, body) => {
    const { page, headers } = await shown(5117, body, { 'content-type': type });
    expect(page).toEqual(body);
    expect(headers.get('content-type')).toBe(type);
  });

  it.each([
    ['the header', 'text/html; charset=utf-16le', ''],
    ['its mark', 'text/html; charset=utf-8', '\ufeff'],
  ])('puts the script into UTF-16 told by %s', async (_, type, mark) => {
    const html = '<!doctype html><html><head></head><body>привет</body></html>';
    const { page } = await shown(5118, Buffer.from(mark + html, 'utf16le'), {
      'content-type': type,
    });
    // UTF-8 by its mark: that wins over the header.
    expect(page.toString()).toBe(`\ufeff${html}`);
  });

  it('warns LOUD when the document CSP would block the injected inline script (still injects)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      cleanup.add(
        serveSiblingRealms(5120, async () => {
          return new Response('<html><head></head><body>x</body></html>', {
            status: 200,
            headers: {
              'content-type': 'text/html',
              'content-security-policy': "default-src 'self'",
            },
          });
        }),
      );
      const response = await asPage(5120);
      const body = await response.text();
      expect(body).toContain('<script data-rifty-ws-bridge>');
      expect(errors.mock.calls.some((call) => String(call[0]).includes('CSP'))).toBe(true);
    } finally {
      errors.mockRestore();
    }
  });

  // All codings beside live Node: `tests/browser-unit/preview-coded.spec.ts`.
  it('decodes what is no HTML too, and leaves its headers', async () => {
    const coded = gzipSync(deflateRawSync('{"a":1}'));
    const headers = {
      'content-type': 'application/json',
      'content-encoding': 'deflate, gzip',
      'content-length': String(coded.byteLength),
    };
    cleanup.add(serveSiblingRealms(5116, async () => new Response(coded, { headers })));
    const response = await asPage(5116);
    expect(Object.fromEntries(response.headers)).toMatchObject(headers);
    expect(await response.json()).toEqual({ a: 1 });
  });

  it('a page that leaves a coded answer ends it at the server', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new Uint8Array(gzipSync('one'))),
      cancel,
    });
    const headers = { 'content-type': 'text/plain', 'content-encoding': 'gzip' };
    cleanup.add(serveSiblingRealms(5125, async () => new Response(body, { headers })));
    const response = await asPage(5125);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('one');
    await reader.cancel();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  });

  it.each(['application/json', 'text/html'])(
    'a coded %s that is damaged ends at the server, which goes on',
    async (type) => {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new TextEncoder().encode('no gzip, and no end')),
        cancel,
      });
      const headers = { 'content-type': type, 'content-encoding': 'gzip' };
      cleanup.add(serveSiblingRealms(5126, async () => new Response(body, { headers })));
      await expect((await asPage(5126)).text()).rejects.toThrow();
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    },
  );

  // A client decodes for itself what it asks for, as beside Node.
  it.each([
    ['text/plain', 'gzip'],
    ['text/plain', 'br'],
    ['text/html', 'gzip'],
    ['text/html', 'br'],
  ])("leaves %s in %s to the page's own httpGet, as it was sent", async (type, coding) => {
    const coded = gzipSync('one');
    const headers = {
      'content-type': type,
      'content-encoding': coding,
      'content-length': String(coded.byteLength),
    };
    cleanup.add(serveSiblingRealms(5127, async () => new Response(coded, { headers })));
    const response = await bridgeCrossRealmPreview(5127)(new Request('http://preview.local/'));
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject(headers);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(coded);
  });

  it('does not double-inject an already-marked document', async () => {
    const html = '<html><head><script data-rifty-ws-bridge>/* here */</script></head></html>';
    cleanup.add(
      serveSiblingRealms(5113, async () => {
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }),
    );
    const response = await asPage(5113);
    expect(await response.text()).toBe(html);
  });
});

describe('cross-realm preview port — happy path', () => {
  it('round-trips a GET → Response across the BroadcastChannel hop', async () => {
    cleanup.add(
      serveSiblingRealms(5101, async (req) => {
        expect(req.method).toBe('GET');
        expect(new URL(req.url).pathname).toBe('/hello');
        return new Response('worker-was-here', {
          status: 200,
          headers: { 'X-From': 'worker' },
        });
      }),
    );
    const handler = bridgeCrossRealmPreview(5101);
    cleanup.add(handler.dispose);

    const response = await handler(new Request('http://preview.local/hello'));
    expect(response.status).toBe(200);
    expect(response.headers.get('x-from')).toBe('worker');
    expect(await response.text()).toBe('worker-was-here');
  });

  it('preserves POST body bytes (4 KiB) across the hop', async () => {
    const payload = new Uint8Array(4096);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;

    cleanup.add(
      serveSiblingRealms(5102, async (req) => {
        const body = new Uint8Array(await req.arrayBuffer());
        // Echo with checksum so we can assert byte-for-byte.
        let sum = 0;
        for (const b of body) sum = (sum + b) & 0xff;
        return new Response(JSON.stringify({ length: body.length, checksum: sum }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const handler = bridgeCrossRealmPreview(5102);
    cleanup.add(handler.dispose);

    const response = await handler(
      new Request('http://preview.local/echo', { method: 'POST', body: payload }),
    );
    expect(response.status).toBe(200);
    const parsed = (await response.json()) as { length: number; checksum: number };
    expect(parsed.length).toBe(4096);
    let expectedSum = 0;
    for (const b of payload) expectedSum = (expectedSum + b) & 0xff;
    expect(parsed.checksum).toBe(expectedSum);
  });

  it('does not forward browser-managed accept-encoding into the worker Request', async () => {
    cleanup.add(
      serveSiblingRealms(5105, async (req) => {
        return Response.json({
          acceptEncoding: req.headers.get('accept-encoding'),
          xTrace: req.headers.get('x-trace'),
        });
      }),
    );
    const handler = bridgeCrossRealmPreview(5105);
    cleanup.add(handler.dispose);

    const response = await handler.dispatchStruct({
      url: 'http://preview.local/headers',
      method: 'GET',
      headers: { 'accept-encoding': 'gzip, br', 'x-trace': 'kept' },
      body: null,
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ acceptEncoding: null, xTrace: 'kept' });
  });
});

describe('cross-realm preview port — a port given up while a request is answered', () => {
  it('delivers that reply, holds the process until it is out, answers nothing new', async () => {
    let reply!: (body: string) => void;
    let asked = 0;
    const teardown = serveSiblingRealms(5106, async () => {
      asked++;
      teardown();
      return new Response(
        await new Promise<string>((resolve) => {
          reply = resolve;
        }),
      );
    });
    cleanup.add(teardown);
    const client = bridgeCrossRealmPreview(5106);

    const response = client(new Request('http://preview.local/quit'));
    await vi.waitFor(() => expect(asked).toBe(1));
    expect(portsHoldLoop()).toBe(true);
    // The owner drops the bridge of a port that closed: what was asked is still answered.
    client.dispose();
    reply('bye');
    expect(await (await response).text()).toBe('bye');
    await vi.waitFor(() => expect(portsHoldLoop()).toBe(false));

    const late = bridgeCrossRealmPreview(5106);
    expect((await late(new Request('http://preview.local/late'))).status).toBe(502);
    expect(asked).toBe(1);
  });

  // Whether its reply is whole only the end of the socket tells.
  it('waits for no net.Server connection that its program leaves open', async () => {
    const closed = vi.fn();
    const server = createServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nwhole');
        server.close(closed);
      });
    }).listen(0);
    const { port } = server.address() as { port: number };
    void bridgeCrossRealmPreview(port)(new Request('http://preview.local/'));
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(portsHoldLoop()).toBe(false);
  });
});

describe('cross-realm preview port — a body in parts', () => {
  it('gives each part of an endless answer as it is written, and tells the server who left', async () => {
    let write!: (part: string) => void;
    const cancelled = vi.fn();
    cleanup.add(
      serveSiblingRealms(5201, async () => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            write = (part) => controller.enqueue(new TextEncoder().encode(part));
          },
          cancel: cancelled,
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }),
    );
    const response = await bridgeCrossRealmPreview(5201)(new Request('http://preview.local/'));
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    for (const part of ['data: 1\n\n', 'data: 2\n\n']) {
      write(part);
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(part);
    }
    expect(cancelled).not.toHaveBeenCalled();
    await reader.cancel();
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
  });

  // The document is collected for the bridge script: not longer than somebody waits for it.
  it.each([
    ['text/html; charset=utf-8', null, null],
    ['text/html', null, null],
    ['text/html', 'gzip', null],
    ['text/html', null, '<html>'],
  ] as const)(
    'an endless %s (%s) has a head, and ends with its page',
    async (type, coding, start) => {
      const cancelled = vi.fn();
      cleanup.add(
        serveSiblingRealms(5203, async () => {
          // A compressor gives out nothing for long if it repeats.
          const line = new TextEncoder().encode(start ?? randomBytes(30_000).toString('hex'));
          let parts = 0;
          const body = new ReadableStream<Uint8Array>({
            // Then silent, and open.
            pull: (controller) =>
              parts++ < (start ? 1 : 10) ? controller.enqueue(line) : new Promise(() => {}),
            cancel: cancelled,
          });
          const headers = { 'content-type': type, ...(coding && { 'content-encoding': coding }) };
          return new Response(
            coding ? body.pipeThrough(new CompressionStream(coding) as never) : body,
            { headers },
          );
        }),
      );
      const response = await bridgeCrossRealmPreview(5203)(new Request('http://preview.local/'));
      expect(response.status).toBe(200);
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      const read = reader.read();
      await reader.cancel();
      expect((await read).done).toBe(true);
      await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
    },
  );

  // The exchange and the HTML part are files of their own.
  describe('while they load', () => {
    const PARTS = [
      './loopback.ts',
      './preview-coding.ts',
      './preview-html.ts',
      './preview-request-headers.ts',
    ];
    // A row's mocks go once its imports are over, and are gone before the next row's come: Vitest
    // queues a mock and an unmock alike, and an import applies each when its own resolve ends.
    afterEach(async () => {
      await vi.dynamicImportSettled();
      for (const part of PARTS) vi.doUnmock(part);
      vi.resetModules();
      // Applies them.
      await import('./preview-port.ts');
    });

    it('a bridge disposed asks nobody: its port can be another server’s', async () => {
      vi.resetModules();
      const fresh = await import('./preview-port.ts');
      const asked = vi.fn(async () => new Response('another'));
      const bridge = fresh.bridgeCrossRealmPreview(5204);
      const answer = bridge(new Request('http://preview.local/', { method: 'POST', body: 'x' }));
      const next = bridge(new Request('http://preview.local/'));
      bridge.dispose();
      cleanup.add(serveSiblingRealms(5204, asked));
      expect([(await answer).status, (await next).status]).toEqual([502, 502]);
      expect(asked).not.toHaveBeenCalled();
    });

    it.each(PARTS)(
      'without %s a request is a 502 with the reason, and asks no server',
      async (part) => {
        vi.resetModules();
        vi.doMock(part, () => {
          throw new Error('404');
        });
        const fresh = await import('./preview-port.ts');
        const asked = vi.fn(async () => new Response('x'));
        cleanup.add(serveSiblingRealms(5205, asked));
        const answer = await fresh.bridgeCrossRealmPreview(5205).dispatchStruct({
          url: 'http://preview.local/',
          method: 'GET',
          headers: {},
          body: null,
          browser: { mode: 'navigate', destination: 'iframe' },
        });
        expect([answer.status, await answer.text()]).toEqual([
          502,
          expect.stringMatching(/module/),
        ]);
        expect(asked).not.toHaveBeenCalled();
      },
    );
  });

  it('a request its page aborted ends at the server', async () => {
    const page = new AbortController();
    let left!: AbortSignal;
    cleanup.add(
      serveSiblingRealms(5202, (request) => {
        left = request.signal;
        page.abort();
        return new Promise<Response>(() => {});
      }),
    );
    const request = new Request('http://preview.local/', { signal: page.signal });
    expect((await bridgeCrossRealmPreview(5202)(request)).status).toBe(502);
    await vi.waitFor(() => expect(left.aborted).toBe(true));
  });
});

describe('cross-realm preview port — errors are the transport’s own 502', () => {
  const ask = (port: number, path = '/') =>
    bridgeCrossRealmPreview(port).dispatchStruct({
      url: `http://evil.example:${port}${path}`,
      method: 'GET',
      headers: { host: `evil.example:${port}` },
      body: null,
    });

  it('a handler that throws', async () => {
    cleanup.add(
      serveSiblingRealms(5103, async () => {
        throw new Error('worker-blew-up');
      }),
    );
    const response = await ask(5103);
    expect([response.status, await response.text()]).toEqual([502, 'worker-blew-up']);
    expect(getPreviewTransportError(response)).toBe('bridge');
  });

  it('a port nobody listens on', async () => {
    const response = await ask(5104);
    expect([response.status, await response.text()]).toEqual([502, 'nothing listens on port 5104']);
    expect(getPreviewTransportError(response)).toBe('bridge');
  });

  it('a bridge that was disposed', async () => {
    const handler = bridgeCrossRealmPreview(5303);
    handler.dispose();
    // An upload that has no end: it is not read.
    const body = new ReadableStream<Uint8Array>();
    const upload = { method: 'POST', body, duplex: 'half' } as RequestInit;
    const response = await handler(new Request('http://preview.local/', upload));
    expect([response.status, await response.text()]).toEqual([502, 'preview-port bridge disposed']);
    expect(getPreviewTransportError(response)).toBe('bridge');
  });

  it("[fault: false-fallback] the server's own 403 and 503 stay its own", async () => {
    cleanup.add(
      serveSiblingRealms(5211, async (request) => {
        expect(request.headers.get('host')).toBe('evil.example:5211');
        return request.url.endsWith('/spoof')
          ? new Response('maintenance', {
              status: 503,
              headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'bridge' },
            })
          : new Response('Blocked', {
              status: 403,
              statusText: 'Forbidden',
              headers: { vary: 'Origin' },
            });
      }),
    );
    const blocked = await ask(5211);
    expect([blocked.status, blocked.statusText, await blocked.text()]).toEqual([
      403,
      'Forbidden',
      'Blocked',
    ]);
    expect(blocked.headers.get('vary')).toBe('Origin');
    expect(blocked.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBeNull();
    expect(getPreviewTransportError(blocked)).toBeUndefined();
    const spoofed = await ask(5211, '/spoof');
    expect(spoofed.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBe('bridge');
    expect(getPreviewTransportError(spoofed)).toBeUndefined();
  });
});

describe('dispatchStruct (ADR-0086)', () => {
  it('puts no script into HTML the browser saves', async () => {
    cleanup.add(
      serveSiblingRealms(
        5302,
        async () => new Response('<p>', { headers: { 'content-type': 'text/html' } }),
      ),
    );
    const ask = async (destination: string) => {
      const browser = { mode: 'navigate', destination };
      const request = { url: 'http://localhost/', method: 'GET', headers: {}, body: null, browser };
      return (await bridgeCrossRealmPreview(5302).dispatchStruct(request)).text();
    };
    expect(await ask('')).toBe('<p>');
    expect(await ask('iframe')).toContain('<script');
  });

  describe('an answer that names no type', () => {
    const encoder = new TextEncoder();
    /** What the browser gets of a server that writes `parts` and leaves the answer open. */
    const open = async (port: number, mode: string, ...parts: string[]) => {
      let tell = (_: 'silent' | 'left'): void => {};
      const next = () =>
        new Promise<string>((resolve) => {
          tell = resolve;
        });
      const silent = next();
      let cut = (): void => {};
      const body = new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            cut = () => void silent.then(() => controller.error(new Error('cut')));
          },
          pull: (controller) => {
            const part = parts.shift();
            if (part !== undefined) controller.enqueue(encoder.encode(part));
            else tell('silent');
          },
          cancel: () => tell('left'),
        },
        { highWaterMark: 0 },
      );
      cleanup.add(serveSiblingRealms(port, async () => new Response(body)));
      const browser = { mode, destination: mode === 'navigate' ? 'iframe' : '' };
      const request = { url: 'http://localhost/', method: 'GET', headers: {}, body: null, browser };
      const response = await bridgeCrossRealmPreview(port).dispatchStruct(request);
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      return { response, reader, silent, next, cut };
    };
    const text = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
      new TextDecoder().decode((await reader.read()).value);

    it.each([
      // Shorter, the browser itself waits (issue #1923).
      ['navigate', 'text in a frame'.repeat(100)],
      // Chromium knows these by their first bytes.
      ['navigate', '<?xml version="1.0"?><feed><item>one</item>'],
      ['navigate', '%PDF-1.4'],
      ['navigate', 'GIF89a'],
      ['navigate', 'PK\x03\x04'],
      ['navigate', 'From the server: processing'],
      ['navigate', '#!/usr/bin/env node\n'],
      ['navigate', 'ID3'],
      ['navigate', 'ARMF'],
      ['cors', '<h1>of a fetch</h1>'],
    ])('comes as it is written: %s, %s', async (mode, sent) => {
      const { response, reader } = await open(5303, mode, sent);
      expect(await text(reader)).toBe(sent);
      expect(response.headers.has('content-type')).toBe(false);
      await reader.cancel();
    });

    // Chromium shows a text without a type from its 1024th byte or its end, and nothing of one that broke
    // before; given those bytes by a service worker, it shows them by chance (measured: issue #1923).
    it.each([
      ['a text', ['Report'], ''],
      ['what can become HTML', [' <!doc'], ''],
      ['1023 bytes', ['R'.repeat(1023)], ''],
      ['1023 bytes in parts', ['R'.repeat(600), 'R'.repeat(423)], ''],
      ['1024 bytes', ['R'.repeat(1024)], 'R'.repeat(1024)],
      ['XML', ['<?xml version="1.0"?>', '<a>'], '<?xml version="1.0"?><a>'],
      ['a start Chromium knows', ['>From the server'], '>From the server'],
      ['one in parts', ['#', '!/usr/bin/env node\n'], '#!/usr/bin/env node\n'],
      ['one by any byte, in parts', ['A', 'RMF'], 'ARMF'],
      ['a text near one', ['from the server'], ''],
      ['more, in parts', ['R'.repeat(600), 'R'.repeat(423), 'RR', 'S'], `${'R'.repeat(1025)}S`],
    ])(
      '[fault: cut] %s of a server that broke ends broken; before its type is told, with no byte',
      async (_, sent, given) => {
        const { reader, cut } = await open(5305, 'navigate', ...sent);
        let got = '';
        const all = (async () => {
          for (let it = await reader.read(); !it.done; it = await reader.read())
            got += new TextDecoder().decode(it.value);
        })();
        cut();
        await expect(all).rejects.toThrow();
        expect(got).toBe(given);
      },
    );

    it('a slow text comes from its 1024th byte on, as it is written', async () => {
      const { reader } = await open(5306, 'navigate', 'R'.repeat(600), 'R'.repeat(424), 'S');
      expect(await text(reader)).toBe('R'.repeat(1024));
      expect(await text(reader)).toBe('S');
      await reader.cancel();
    });

    it('[fault: cut] HTML that broke is shown with the page’s script, however short', async () => {
      const { reader, cut } = await open(5307, 'navigate', '<h1>Report</h1>');
      const first = text(reader);
      cut();
      expect(await first).toMatch(/<script data-rifty-ws-bridge>.*<h1>Report<\/h1>$/s);
      await expect(reader.read()).rejects.toThrow('cut');
    });

    it('[fault: cancel] a page that goes while nothing is decided is told to the server', async () => {
      const { reader, silent, next } = await open(5304, 'navigate', '  ', '<!doc');
      const read = reader.read();
      expect(await silent).toBe('silent');
      const left = next();
      await reader.cancel();
      expect(await read).toMatchObject({ done: true });
      expect(await left).toBe('left');
    });
  });

  it('sends what the Request does; a GET has no body', async () => {
    const seen: [string, string | null, number][] = [];
    cleanup.add(
      serveSiblingRealms(5301, async (request) => {
        const { byteLength } = await request.arrayBuffer();
        seen.push([request.method, request.headers.get('x-from'), byteLength]);
        return new Response('ok');
      }),
    );
    const handler = bridgeCrossRealmPreview(5301);
    const url = 'http://preview.local/echo';
    const headers = { 'x-from': 'page' };
    const body = new Uint8Array(4096);
    await handler(new Request(url, { method: 'POST', headers, body }));
    await handler.dispatchStruct({ url, method: 'POST', headers, body });
    await handler.dispatchStruct({ url, method: 'GET', headers, body });
    expect(seen).toEqual([
      ['POST', 'page', 4096],
      ['POST', 'page', 4096],
      ['GET', 'page', 0],
    ]);
  });
});

async function compressBytes(
  bytes: Uint8Array,
  format: 'gzip' | 'deflate',
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes as unknown as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
