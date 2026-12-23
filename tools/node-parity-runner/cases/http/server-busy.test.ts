/**
 * A client asks a server of another process whose thread is busy. Whether anyone holds the port is
 * the system's knowledge, not the server's: the client waits, and is refused only where nobody does.
 */
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO, buildRealm } from './realm-build.ts';
import type { Fate, Realm } from './server-busy.realm.ts';

/** Twice what a client of rifty's waits where no one holds the port. */
const BUSY_MS = 1_000;

const dir = mkdtempSync(join(tmpdir(), 'server-busy-'));
const entries = { node: join(dir, 'node.mjs'), rifty: join(dir, 'rifty.mjs') };

beforeAll(async () => {
  const program = `import { lib } from 'lib'; import { runRealm } from './server-busy.realm.ts'; runRealm(lib);`;
  await Promise.all([buildRealm(program, entries.node), buildRealm(program, entries.rifty, REPO)]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

async function outcome(entry: string, fate: Fate): Promise<string> {
  const port = await freePort();
  const blocked = new Int32Array(new SharedArrayBuffer(4));
  blocked[0] = 1;
  const workers: Worker[] = [];
  const start = (role: Realm['role']): Worker => {
    const worker = new Worker(entry, { workerData: { role, fate, port, blocked } satisfies Realm });
    workers.push(worker);
    return worker;
  };
  const unblock = (): void => {
    blocked[0] = 0;
    Atomics.notify(blocked, 0);
  };
  try {
    let server: Worker | undefined;
    if (fate !== 'nobody' && fate !== 'later') {
      server = start('server');
      await once(server, 'message');
    }
    const client = start('client');
    const said = new Promise<string>((resolve, reject) => {
      client.on('error', reject);
      client.on('message', (message: string) => {
        if (message !== 'asked') resolve(message);
      });
    });
    await once(client, 'message');
    if (fate === 'later') start('server');
    if (server) await Promise.race([said, new Promise((resolve) => setTimeout(resolve, BUSY_MS))]);
    if (fate === 'killed') await server?.terminate();
    else unblock();
    return await said;
  } finally {
    unblock();
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

describe('a client of a server in another process', () => {
  it.each<[Fate, string]>([
    ['answers', '200 whole'],
    ['closes', 'read ECONNRESET ECONNRESET -104 read'],
    ['killed', 'read ECONNRESET ECONNRESET -104 read'],
    ['nobody', 'connect ECONNREFUSED 127.0.0.1:* ECONNREFUSED -111 connect'],
    ['later', 'connect ECONNREFUSED 127.0.0.1:* ECONNREFUSED -111 connect'],
  ])('%s', async (fate, expected) => {
    const [node, rifty] = await Promise.all([
      outcome(entries.node, fate),
      outcome(entries.rifty, fate),
    ]);
    const text = (said: string): string => said.replace(/127\.0\.0\.1:\d+/, '127.0.0.1:*');
    expect(text(node)).toBe(expected);
    expect(text(rifty)).toBe(expected);
  });
});
