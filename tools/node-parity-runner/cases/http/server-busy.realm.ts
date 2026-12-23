/** One process of `server-busy.test.ts`: the server, whose thread blocks, or its client. */
import type * as NodeHttp from 'node:http';
import { parentPort, workerData } from 'node:worker_threads';

export type Fate = 'answers' | 'closes' | 'killed' | 'nobody' | 'later';

export interface Realm {
  readonly role: 'server' | 'client';
  readonly fate: Fate;
  readonly port: number;
  /** 1: the server's thread blocks until it is 0. */
  readonly blocked: Int32Array;
}

export function runRealm({ http }: { readonly http: typeof NodeHttp }): void {
  const { role, fate, port, blocked } = workerData as Realm;
  const post = (message: string): void => parentPort?.postMessage(message);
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
    post('listens');
    if (fate === 'later') return;
    Atomics.wait(blocked, 0, 1);
    if (fate === 'closes') server.close();
  });
}
