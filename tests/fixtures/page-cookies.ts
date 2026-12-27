import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext } from '@playwright/test';
import { outsideOrigin } from '../outside-origin.ts';

export const PROGRAM = readFileSync(new URL('./page-cookies/program.mjs', import.meta.url), 'utf8');
/** Node has no page: it sends none. A browser's `WebSocket` sends the page's, whatever a script says (compat). */
export const OUTPUT = 'http.get: none\nnet.Socket: none\nfetch: none\nWebSocket: login=1; seen=1\n';

/**
 * The lane's page under an origin that is no loopback of the program (ADR-0676), its user logged in.
 * `/cookies` there answers with the cookies it got and plants one.
 */
export async function pageWithLogin(lane: string, context: BrowserContext) {
  const server = createServer((req, res) => {
    if (req.url === '/cookies') {
      res.setHeader('set-cookie', 'planted=1');
      return res.end(`cookies=${req.headers.cookie ?? ''};;`);
    }
    const { method, headers } = req;
    const page = request(new URL(req.url ?? '/', lane), { method, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    page.on('error', () => res.destroy());
    req.pipe(page);
  });
  server.on('upgrade', ({ headers, url }, socket) => {
    socket.on('error', () => {});
    if (url !== '/cookies') return socket.destroy();
    const accept = createHash('sha1')
      .update(`${headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const text = Buffer.from(`cookies=${headers.cookie ?? ''};;`);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));
  });
  await once(server.listen(0), 'listening');
  const origin = outsideOrigin(`http://localhost:${(server.address() as AddressInfo).port}`);
  await context.addCookies([
    { name: 'login', value: '1', url: origin, httpOnly: true },
    { name: 'seen', value: '1', url: origin },
  ]);
  return {
    origin,
    /** What the page's user has after the program. */
    names: async () => (await context.cookies(origin)).map(({ name }) => name).sort(),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
