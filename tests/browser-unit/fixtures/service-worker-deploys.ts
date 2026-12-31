import { type IncomingMessage, type ServerResponse, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The lane's server, except that its service worker script is deploy `current()`. A route cannot:
 * the browser fetches that script itself. The later deploy takes a moment to install. `silent`: the request
 * is taken and gets no answer until `answer()`. `waits`: a deploy that does not skip waiting. `paths`: the ms a path waits before it is asked upstream, or
 * `missing`: a 404. */
export async function startSite(
  upstream: string,
  current: () => number | 'silent' | 'waits',
  paths: (pathname: string) => number | 'missing' = () => 0,
) {
  const asked: (() => void)[] = [];
  const server = createServer((incoming, outgoing) => {
    const path = paths(new URL(incoming.url ?? '/', upstream).pathname);
    if (path === 'missing') outgoing.writeHead(404).end();
    else setTimeout(serve, path, incoming, outgoing);
  });
  function serve(incoming: IncomingMessage, outgoing: ServerResponse): void {
    const { pathname } = new URL(incoming.url ?? '/', upstream);
    const isServiceWorker = pathname === '/sw.js';
    if (isServiceWorker && current() === 'silent') {
      asked.push(() => serve(incoming, outgoing));
      return;
    }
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
            current() === 'waits'
              ? "addEventListener('install', (e) => e.stopImmediatePropagation());\n"
              : current() === 0
                ? // As one of another protocol version: it answers no ping.
                  "addEventListener('message', (e) => { if (e.data?.type === '__rifty_sw_ping__') e.stopImmediatePropagation(); });\n"
                : current() === 1
                  ? // As one from before SW_CLAIM: it knows no claim.
                    "addEventListener('message', (e) => { if (e.data?.type === 'rifty:sw:claim') e.stopImmediatePropagation(); });\n"
                  : // From deploy 3 on, an install outlasts a beat of the page's (1 s): each deploy its own bytes.
                    `addEventListener('install', (e) => e.waitUntil(new Promise((r) => setTimeout(r, ${current() === 2 ? 500 : 1_500}))));\n${current() === 2 ? '' : `// deploy ${current()}\n`}`,
          );
        response.pipe(outgoing);
      },
    );
    forwarded.on('error', (error) => outgoing.destroy(error));
    incoming.pipe(forwarded);
  }
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://localhost:${port}`,
    /** The requests kept so far get the deploy that is current now. */
    answer: () => {
      for (const serve of asked.splice(0)) serve();
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
