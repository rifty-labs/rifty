import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The lane's server, except that its service worker script is deploy `current()`. A route cannot:
 * the browser fetches that script itself. The later deploy takes a moment to install. */
export async function startSite(upstream: string, current: () => number) {
  const server = createServer((incoming, outgoing) => {
    const { pathname } = new URL(incoming.url ?? '/', upstream);
    const isServiceWorker = pathname === '/sw.js';
    const forwarded = request(
      new URL(isServiceWorker ? pathname : (incoming.url ?? '/'), upstream),
      { method: incoming.method, headers: { ...incoming.headers, host: new URL(upstream).host } },
      (response) => {
        const { 'content-length': _, etag: __, ...headers } = response.headers;
        outgoing.writeHead(
          response.statusCode ?? 502,
          isServiceWorker ? headers : response.headers,
        );
        if (isServiceWorker)
          outgoing.write(
            current() === 1
              ? // As one from before SW_CLAIM: it knows no claim.
                "addEventListener('message', (e) => { if (e.data?.type === 'rifty:sw:claim') e.stopImmediatePropagation(); });\n"
              : "addEventListener('install', (e) => e.waitUntil(new Promise((r) => setTimeout(r, 500))));\n",
          );
        response.pipe(outgoing);
      },
    );
    forwarded.on('error', (error) => outgoing.destroy(error));
    incoming.pipe(forwarded);
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://localhost:${port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
