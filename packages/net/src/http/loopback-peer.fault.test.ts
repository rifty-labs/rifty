/**
 * Faults: what the server of a request tells of its client comes from the request's URL, whoever sent it
 * (`server-socket.ts`): a page, a sibling realm over BroadcastChannel. A host that names no IPv6 loopback
 * claims none (`provenance-lie`); a name keeps the registry's `127.0.0.1`.
 */
import { afterEach, expect, it } from 'vitest';
import { serveSiblingRealms } from '../cross-realm/loopback.ts';
import { dispatchToPort, getHandler, listPorts, unregisterPort } from '../registry.ts';
import { type ClientRequest, get } from './client.ts';
import { createServer } from './server.ts';

const teardowns: (() => void)[] = [];
afterEach(() => {
  for (const t of teardowns.splice(0)) t();
  for (const port of listPorts()) unregisterPort(port);
});

/** A server whose body is the client it saw. */
async function seeing(): Promise<number> {
  const server = createServer((req, res) => {
    const { remoteAddress, remoteFamily, localAddress } = req.socket;
    res.end(`${remoteAddress} ${remoteFamily} ${localAddress}`);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  teardowns.push(() => server.close());
  return (server.address() as { port: number }).port;
}

interface Answer {
  readonly socket: { readonly remoteAddress?: string; readonly remoteFamily?: string };
  on(event: string, listener: (chunk: Uint8Array) => void): void;
}

const answer = (req: ClientRequest): Promise<string> =>
  new Promise((resolve, reject) => {
    req.on('response', (res: unknown) => {
      const { socket, on } = res as Answer;
      let body = '';
      on.call(res, 'data', (chunk) => {
        body += Buffer.from(chunk);
      });
      on.call(res, 'end', () =>
        resolve(`${body} | ${socket.remoteAddress} ${socket.remoteFamily}`),
      );
    });
    req.on('error', reject);
  });

it('takes the client from any URL a page sends, and claims IPv6 only for its loopback', async () => {
  const port = await seeing();
  const seen = async (host: string) =>
    (await dispatchToPort(port, new Request(`http://${host}:${port}/`))).text();
  expect(await seen('[::1]')).toBe('::1 IPv6 ::1');
  expect(await seen('[::]')).toBe('::1 IPv6 ::1');
  // IPv4 at a server without a host is not Node's `::ffff:127.0.0.1` (compat `http.md`), however it is spelled.
  expect(await seen('localhost')).toBe('127.0.0.1 IPv4 127.0.0.1');
  expect(await seen('[::ffff:127.0.0.1]')).toBe('127.0.0.1 IPv4 127.0.0.1');
  // A preview page's own origin, and a host that is no loopback: no address is known.
  expect(await seen('preview.local')).toBe('127.0.0.1 IPv4 127.0.0.1');
  expect(await seen('[2001:db8::1]')).toBe('127.0.0.1 IPv4 127.0.0.1');
});

it('carries the IPv6 client of a name to a server in a sibling realm, in the frame as it was', async () => {
  const port = await seeing();
  // The server moves behind the BroadcastChannel: this realm has the port no more.
  const handler = getHandler(port);
  if (!handler) throw new Error('no handler');
  unregisterPort(port);
  teardowns.push(serveSiblingRealms(port, handler));
  const ask = (options: object) => answer(get({ port, agent: false, ...options }));
  expect(await ask({ host: 'localhost', family: 6 })).toBe('::1 IPv6 ::1 | ::1 IPv6');
  expect(await ask({ host: 'localhost', family: 4 })).toBe(
    '127.0.0.1 IPv4 127.0.0.1 | 127.0.0.1 IPv4',
  );
  expect(await ask({ host: '::1' })).toBe('::1 IPv6 ::1 | ::1 IPv6');
});
