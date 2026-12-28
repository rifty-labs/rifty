/** One process of `server-busy.test.ts`: the server, whose thread blocks, or its client. */
import type * as NodeHttp from 'node:http';
import type { AddressInfo } from 'node:net';
import { parentPort, workerData } from 'node:worker_threads';

export type Fate = 'answers' | 'closes' | 'killed' | 'nobody' | 'later';

export interface Realm {
  readonly role: 'server' | 'client';
  readonly fate: Fate;
  /** 0: the server takes one and tells it. */
  readonly port: number;
  /** The server's thread blocks until the client has asked (1), and {@link BUSY_MS} more. */
  readonly asked: Int32Array;
}

/** Twice what a client of rifty's waits where no one holds the port. */
const BUSY_MS = 1_000;

export function runRealm({ http }: { readonly http: typeof NodeHttp }): void {
  const { role, fate, port, asked } = workerData as Realm;
  const post = (message: string | number): void => parentPort?.postMessage(message);
  if (role === 'client') {
    const req = http.get({ host: '127.0.0.1', port, agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => post(`${res.statusCode} ${body}`));
    });
    req.on('error', (err: NodeJS.ErrnoException) =>
      post(`${err.message} ${err.code} ${err.errno} ${err.syscall}`),
    );
    setImmediate(() => post('asked'));
    return;
  }
  const server = http.createServer((_req, res) => res.end('whole'));
  server.listen(port, '127.0.0.1', () => {
    post((server.address() as AddressInfo).port);
    if (fate === 'later') return;
    Atomics.wait(asked, 0, 0);
    Atomics.wait(asked, 0, 1, BUSY_MS);
    post('was busy');
    if (fate === 'killed') Atomics.wait(asked, 0, 1);
    if (fate === 'closes') server.close();
  });
}
