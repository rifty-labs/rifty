import { type Server, type Socket, createServer } from 'node:net';
import type { BrowserContext } from '@playwright/test';

/**
 * The machine's own loopback at two neighbouring ports (`::`, which takes IPv4 too; `0.0.0.0` where there is no IPv6):
 * what of a guest reaches the user's machine there. It hears a connection's first line and answers `witness`.
 * `requests`: what the browser asked of those ports, whatever the host.
 */
export async function loopbackWitness(context: BrowserContext) {
  const heard: string[] = [];
  const requests: string[] = [];
  const sockets = new Set<Socket>();
  const listen = async (port: number): Promise<Server | undefined> => {
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket)).on('error', () => {});
      socket.once('data', (data) => {
        const text = data.toString('latin1');
        // A TLS client says the name it goes to, none for an address.
        const name = /[\w.-]+\.localhost/.exec(text)?.[0] ?? '';
        heard.push(
          /^[A-Z]+ \S+ HTTP/.test(text) ? text.split('\r\n')[0] : `bytes ${data[0]} ${name}`,
        );
        socket.end(
          'HTTP/1.1 200 OK\r\naccess-control-allow-origin: *\r\ncontent-length: 7\r\nconnection: close\r\n\r\nwitness',
        );
      });
    });
    return new Promise((done) => {
      server.once('error', () => done(undefined)).listen(port, () => done(server));
    });
  };
  let servers: Server[] = [];
  while (servers.length < 2) {
    for (const server of servers) server.close();
    const first = await listen(0);
    const port = (first?.address() as { port: number } | undefined)?.port ?? 0;
    const second = port && port < 65535 ? await listen(port + 1) : undefined;
    servers = [first, second].filter((server) => server !== undefined);
  }
  const port = (servers[0]?.address() as { port: number }).port;
  const onRequest = (request: { url(): string; method(): string }) => {
    // By the text: Chromium asks for hosts Node's parser refuses.
    const url = request.url();
    if (new RegExp(`:(?:${port}|${port + 1})(?:/|$)`).test(url))
      requests.push(`${request.method()} ${url}`);
  };
  context.on('request', onRequest);
  const close = () => {
    context.off('request', onRequest);
    for (const socket of sockets) socket.destroy();
    for (const server of servers) server.close();
  };
  return { port, heard, requests, close };
}
