import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registryLockFile } from '../registry-locks/locks.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
/** Each program, and the headers it is told of. */
const PROGRAMS = {
  proxies: [
    'content-length',
    'cookie',
    'cookie, referer, sec-fetch-site', // `fetch`: once a site
    'host',
    'origin',
    'referer',
    'sec-fetch-site',
    'user-agent',
  ],
  clients: ['authorization', 'cookie', 'expect', 'host'],
  jsdom: ['referer'],
};
type Program = keyof typeof PROGRAMS;

/** `outputs`: Node 24.16.0's, of the same programs against the same server. */
export const outsideHeaders = (scenario: string, programs: readonly Program[]) => ({
  files: {
    'package.json': read(`../registry-locks/${scenario}/package.json`),
    ...registryLockFile('package-lock.json', scenario),
    ...Object.fromEntries(
      programs.map((name) => [`${name}.mjs`, read(`./outside-headers/${name}.mjs`)]),
    ),
  },
  outputs: programs.map((name) => ({
    name,
    output: read(`./outside-headers/${name}.txt`),
    told: PROGRAMS[name],
  })),
});

/** The headers a program was told of; the clients order them. */
export const warned = (stderr: string): string[] =>
  [...stderr.matchAll(/\[RIFTY_FETCH_HEADER\] Warning: [\w.]+: the '([\w, -]+)' header/g)]
    .map(([, name]) => name as string)
    .sort();

/** A host outside that allows any origin; `hosts`: the `Host` of each request. */
export function headersServer() {
  const hosts = new Set<string | undefined>();
  const server = createServer(async (req, res) => {
    const { headers, method, url } = req;
    res.setHeader('access-control-allow-origin', '*');
    if (method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', '*');
      // `authorization` is under no `*`.
      res.setHeader(
        'access-control-allow-headers',
        headers['access-control-request-headers'] ?? '*',
      );
      return res.writeHead(204).end();
    }
    hosts.add(headers.host);
    if (url === '/script.js') return res.end('window.loaded = "the script ran"');
    const parts: Buffer[] = [];
    try {
      for await (const part of req) parts.push(part as Buffer);
    } catch {
      return; // Node's `fetch` gives up on a wrong length.
    }
    const body = Buffer.concat(parts);
    res.end(`${method} ${body.length > 99 ? body.length : body}`);
  });
  server.on('upgrade', ({ headers }, socket) => {
    hosts.add(headers.host);
    const accept = createHash('sha1')
      .update(`${headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.on('error', () => {}).on('data', () => socket.destroy());
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  return { server, hosts };
}
