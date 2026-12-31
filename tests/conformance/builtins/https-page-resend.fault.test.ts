import { netBuiltins } from '@riftydev/net/internal/builtins';
import { expect, it } from 'vitest';
import { loadBuiltin, registerBuiltins } from '../../../packages/io/src/index.ts';
import '@riftydev/runtime-js';
import { bridgeCrossRealmPreview } from '../../../packages/net/src/cross-realm/preview-port.ts';
import { pemKeys } from '../../../tools/node-parity-runner/cases/crypto/pem-keys.ts';

registerBuiltins([netBuiltins]);
const https = loadBuiltin('https') as unknown as typeof import('node:https');
type Server = import('node:https').Server;
type Listener = import('node:http').RequestListener;

/** `use`: with a page's requests to a server that `listener` answers. */
async function withPage(
  listener: Listener,
  use: (
    ask: (method: string, path: string, body?: Uint8Array) => Promise<string>,
    server: Server,
    send: (init: RequestInit) => Promise<Response>,
  ) => Promise<void>,
): Promise<void> {
  const [key, cert] = Object.values(pemKeys('agent1-key', 'agent1-cert'));
  const server = https.createServer({ key, cert }, listener);
  await new Promise<void>((done) => server.listen(0, done));
  const { port } = server.address() as { port: number };
  const bridge = bridgeCrossRealmPreview(port);
  const headers = { 'sec-fetch-dest': 'empty' };
  const ask = async (method: string, path: string, body?: Uint8Array) => {
    const url = `http://localhost:${port}${path}`;
    const answer = await bridge.dispatchStruct({ url, method, headers, body: body ?? null });
    return `${answer.status} ${await answer.text()}`;
  };
  const send = async (init: RequestInit) =>
    bridge(new Request(`http://localhost:${port}/`, { headers, ...init }));
  try {
    await use(ask, server, send);
  } finally {
    bridge.dispose();
    server.close();
    server.closeAllConnections();
  }
}

/** Requests kept unanswered; `there`: `count` of them came. */
function heldGets(count: number) {
  const holds = new Map<string | undefined, () => void>();
  let all = (): void => {};
  const there = new Promise<void>((resolve) => {
    all = resolve;
  });
  const hold: Listener = (req, res) => {
    holds.set(req.url, () => res.end('held'));
    if (holds.size === count) all();
  };
  return { holds, there, hold };
}

// rifty's limit, not Chromium's: six used connections, then a new one. Chromium sends again up to 50 times
// where the page's other requests give theirs back (`docs/backlog/net/preview-resend-rare-ends.md`); left alone
// it sends seven too (`tests/browser-unit/https-resend.fault.spec.ts`). Fault: every connection lost, another
// given back each time.
it('a page request whose every connection is lost is sent seven times, however many others give back', async () => {
  const COUNT = 20;
  const { holds, there, hold } = heldGets(COUNT);
  const held: Promise<string>[] = [];
  let given = 0;
  let sent = 0;
  /** One held request is answered, its connection the pool's again. */
  const giveBack = async () => {
    holds.get(`/${given}`)?.();
    await held[given];
    given += 1;
  };
  await withPage(
    (req, res) => {
      if (req.method === 'GET') return hold(req, res);
      sent += 1;
      req.resume().on('end', async () => {
        await giveBack();
        req.socket.destroy();
      });
    },
    async (ask) => {
      for (let i = 0; i < COUNT; i += 1) held.push(ask('GET', `/${i}`));
      await there;
      await giveBack();
      const answer = await ask('POST', '/', new TextEncoder().encode('form'));
      expect([sent, answer]).toEqual([7, expect.stringContaining('502 ')]);
      for (const release of holds.values()) release();
      await Promise.all(held);
    },
  );
});

it("a page's many requests at once find the connections of the last ones, no new handshakes", async () => {
  const COUNT = 20;
  let wave = heldGets(COUNT);
  await withPage(
    (req, res) => wave.hold(req, res),
    async (ask, server) => {
      let connections = 0;
      server.on('secureConnection', () => {
        connections += 1;
      });
      for (let i = 0; i < 2; i += 1) {
        wave = heldGets(COUNT);
        const answers = Array.from({ length: COUNT }, (_, n) => ask('GET', `/${n}`));
        await wave.there;
        for (const release of wave.holds.values()) release();
        await Promise.all(answers);
      }
      expect(connections).toBe(COUNT);
    },
  );
});

// Nothing else can use it: a server without an idle timeout would keep it for ever.
it.each(['answered', 'cut', 'aborted'] as const)(
  'the new connection of a page request sent seven times closes: %s',
  async (end) => {
    const COUNT = 6;
    const { holds, there, hold } = heldGets(COUNT);
    const used = new WeakSet<object>();
    const page = new AbortController();
    let closed: Promise<unknown> | undefined;
    let connection: string | undefined;
    let sent = 0;
    await withPage(
      (req, res) => {
        const { socket } = req;
        if (req.method === 'GET') {
          used.add(socket);
          return hold(req, res);
        }
        sent += 1;
        if (used.has(socket)) return void socket.destroy();
        connection = req.headers.connection;
        closed = new Promise((resolve) => socket.once('close', resolve));
        if (end === 'answered') return void res.end('taken');
        if (end === 'aborted') return page.abort();
        res.write('part', () => socket.destroy());
      },
      async (ask, server, send) => {
        server.keepAliveTimeout = 0;
        const held = Array.from({ length: COUNT }, (_, i) => ask('GET', `/${i}`));
        await there;
        for (const release of holds.values()) release();
        await Promise.all(held);
        const answer = await send({ method: 'POST', signal: page.signal });
        const body = await answer.text().catch(() => 'cut');
        if (end !== 'aborted') expect(body).toBe(end === 'cut' ? 'cut' : 'taken');
        await closed;
        expect([sent, connection]).toEqual([7, 'keep-alive']);
      },
    );
  },
  5_000,
);

// The connection breaks under a body still on its way.
it.each(['destroy', 'end'] as const)(
  'a page upload cut in the middle by %s() goes again whole',
  async (cut) => {
    const seen: string[] = [];
    await withPage(
      (req, res) => {
        if (req.method === 'GET') return void res.end('warm');
        const first = seen.length === 0;
        if (first) seen.push('cut');
        let size = 0;
        req.on('data', (part: Uint8Array) => {
          size += part.length;
          if (first) req.socket[cut]();
        });
        req.on('end', () => {
          seen.push(`${size}`);
          res.end('taken');
        });
      },
      async (ask) => {
        await ask('GET', '/');
        expect(await ask('POST', '/', new Uint8Array(8 << 20))).toBe('200 taken');
        expect(seen).toEqual(['cut', `${8 << 20}`]);
      },
    );
  },
);
