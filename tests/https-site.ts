import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { type Server, createServer } from 'node:https';
import type { AddressInfo } from 'node:net';

const HOST = 'hosted.rifty.test';
const pem = (kind: string) =>
  readFileSync(new URL(`./e2e-hosted/fixtures/${HOST}-${kind}.pem`, import.meta.url));

/** Chromium finds the name here, and takes its certificate in a Service Worker too. */
export const httpsSiteArgs = [
  `--host-resolver-rules=MAP ${HOST} 127.0.0.1`,
  '--ignore-certificate-errors-spki-list=7a5DqfLu9ZDxRlxqTovJZ78NkdfWoh+huXjXazm62Uk=',
];

/** The host at `origin` as a deployed site: https, a name of its own. */
export async function httpsSite(origin: string): Promise<{ site: string; server: Server }> {
  const { hostname, port, host } = new URL(origin);
  const server = createServer({ cert: pem('cert'), key: pem('key') }, (req, res) => {
    const { method, url: path } = req;
    const headers = { ...req.headers, host };
    const up = request({ hostname, port, method, path, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return { site: `https://${HOST}:${(server.address() as AddressInfo).port}`, server };
}
