import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { BrowserContext } from '@playwright/test';
import { outsideOrigin } from '../outside-origin.ts';

export const PROGRAM = readFileSync(new URL('./page-cookies/program.mjs', import.meta.url), 'utf8');
/** Node has no page: it sends none. A browser's `WebSocket` sends the page's, whatever a script says (compat). */
export const OUTPUT = `http.get: none
net.Socket: none
fetch: none
WebSocket: login=1; seen=1
WebSocket, another port: login=1; seen=1
WebSocket, the parent domain: parent=1
`;

/**
 * The lane's page under an origin that is no loopback of the program (ADR-0676), its user logged in.
 * `/cookies` there, on another port and on the parent domain answers with the cookies it got and plants one.
 */
export async function pageWithLogin(lane: string, context: BrowserContext) {
  const servers = [createServer(), createServer()];
  const answer = (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/cookies') {
      res.setHeader('set-cookie', 'planted=1');
      return res.end(`cookies=${req.headers.cookie ?? ''};;`);
    }
    const { method, headers } = req;
    const page = request(new URL(req.url ?? '/', lane), { method, headers }, (got) => {
      res.writeHead(got.statusCode ?? 502, got.headers);
      got.pipe(res);
    });
    page.on('error', () => res.destroy());
    req.pipe(page);
  };
  const upgrade = ({ headers, url }: IncomingMessage, socket: Duplex) => {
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
  };
  for (const server of servers)
    await once(server.on('request', answer).on('upgrade', upgrade).listen(0), 'listening');
  const [parent, other] = servers.map((server) =>
    outsideOrigin(`http://localhost:${(server.address() as AddressInfo).port}`),
  ) as [string, string];
  const below = (site: string) => site.replace('//', '//app.');
  const origin = below(parent);
  await context.addCookies([
    { name: 'login', value: '1', url: origin, httpOnly: true, sameSite: 'Strict' },
    { name: 'parent', value: '1', url: parent, httpOnly: true, sameSite: 'Strict' },
    { name: 'seen', value: '1', url: origin },
  ]);
  return {
    origin,
    args: [origin, below(other), parent].map((site) => `${site}/cookies`).join(' '),
    /** What the page's user has after the program. */
    names: async () => (await context.cookies()).map(({ name }) => name).sort(),
    close: () => {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}
