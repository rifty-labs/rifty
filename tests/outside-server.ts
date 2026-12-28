import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { outsideOrigin } from './outside-origin.ts';

/** A server outside the guest, which says what it was asked: `own` is its origin for native Node. */
export async function outsideServer() {
  const server = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.end(`outside ${req.url}`);
  });
  await once(server.listen(0), 'listening');
  const own = `http://localhost:${(server.address() as AddressInfo).port}`;
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { own, guest: outsideOrigin(own), close };
}
