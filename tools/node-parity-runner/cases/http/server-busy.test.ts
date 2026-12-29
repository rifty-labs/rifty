/**
 * A client asks a server of another process whose thread is busy. Whether anyone holds the port is
 * the system's knowledge, not the server's: the client waits, and is refused only where nobody does.
 */
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO, buildRealm } from './realm-build.ts';
import type { Fate, Realm } from './server-busy.realm.ts';

const dir = mkdtempSync(join(tmpdir(), 'server-busy-'));
const entries = { node: join(dir, 'node.mjs'), rifty: join(dir, 'rifty.mjs') };

beforeAll(async () => {
  const program = `import { lib } from 'lib'; import { runRealm } from './server-busy.realm.ts'; runRealm(lib);`;
  await Promise.all([buildRealm(program, entries.node), buildRealm(program, entries.rifty, REPO)]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * A port nobody listens on, and no other program is given: the end of a connection has it. Bound
 * by its address, it leaves Linux free to let a server listen there (300 of 300; let go first, 27 refused).
 */
async function heldPort(): Promise<{ port: number; free: () => void }> {
  const server = createServer((end) => void end.on('error', () => {})).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const holder = connect({ port, host: '127.0.0.1', localAddress: '127.0.0.1' });
  await once(holder, 'connect');
  return {
    port: holder.localPort as number,
    free: () => {
      holder.resetAndDestroy();
      server.close();
    },
  };
}

async function outcome(entry: string, fate: Fate): Promise<string> {
  const held = fate === 'nobody' || fate === 'later' ? await heldPort() : undefined;
  const asked = new Int32Array(new SharedArrayBuffer(4));
  const workers: Worker[] = [];
  const start = (role: Realm['role'], port: number): Worker => {
    const worker = new Worker(entry, { workerData: { role, fate, port, asked } satisfies Realm });
    workers.push(worker);
    return worker;
  };
  try {
    let server: Worker | undefined;
    let port = held?.port ?? 0;
    if (!held) {
      server = start('server', port);
      [port] = (await once(server, 'message')) as [number];
    }
    const client = start('client', port);
    const said = new Promise<string>((resolve, reject) => {
      client.on('error', reject);
      client.on('message', (message: string) => {
        if (message !== 'asked') resolve(message);
      });
    });
    await once(client, 'message');
    if (fate === 'later') start('server', port);
    if (server) {
      asked[0] = 1;
      Atomics.notify(asked, 0);
      await once(server, 'message');
      if (fate === 'killed') await server.terminate();
    }
    return await said;
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    held?.free();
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
