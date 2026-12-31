// Racing contexts in one realm (B10): past an await the active process is another's, yet a UDP
// socket a same-realm child makes is its own — it holds that child, goes with its end, and leaves
// a socket of its parent's, made meanwhile, open.
import { loadBuiltin, registerBuiltin } from '@riftydev/io';
import { afterEach, expect, it } from 'vitest';
import '../index.ts';
import { activeRefs } from '../../internal/event-loop-keepalive.ts';
import { spawn } from '../child_process.ts';
import { resetSyncMirror } from '../fs-sync-mirror.ts';
import { writeFileSync } from '../fs.ts';

interface Socket {
  send(data: string, port: number, address: string, done: () => void): void;
  address(): { port: number };
  close(): void;
}
const dgram = () => loadBuiltin('dgram') as unknown as { createSocket(type: string): Socket };

afterEach(() => {
  resetSyncMirror();
});

const child = (end: string) => {
  writeFileSync(
    '/child.js',
    `
      const dgram = require('node:dgram');
      (async () => {
        await Promise.resolve();
        const socket = dgram.createSocket('udp4');
        socket.send('x', 8125, '127.0.0.1', () => {
          process.stdout.write(String(socket.address().port));
          ${end}
        });
      })();
    `,
  );
  const started = spawn('node', ['/child.js']);
  let out = '';
  const port = new Promise<number>((resolve) =>
    started.stdout.on('data', (chunk) => {
      out += String(chunk);
      resolve(Number(out));
    }),
  );
  const closed = new Promise((resolve) =>
    started.on('close', (code, signal) => setTimeout(() => resolve([code, signal]), 5)),
  );
  return { started, port, closed };
};

/** One the parent makes, after an await of its own, while the child lives. */
const parentSocket = async (): Promise<Socket> => {
  await Promise.resolve();
  const socket = dgram().createSocket('udp4');
  await new Promise<void>((resolve) => socket.send('x', 8125, '127.0.0.1', resolve));
  return socket;
};

it("a child's process.exit() closes its socket and leaves the parent's open", async () => {
  const before = activeRefs();
  const { port, closed } = child('process.exit(0);');
  const own = await parentSocket();
  expect(await port).toBeGreaterThan(0);
  expect(await closed).toEqual([0, null]);
  // The parent's socket alone holds it.
  expect(activeRefs() - before).toBe(1);
  expect(own.address().port).toBeGreaterThan(0);
  own.close();
  expect(activeRefs()).toBe(before);
});

it("a child's socket holds that child until it is killed, then goes with it", async () => {
  const before = activeRefs();
  const { started, port, closed } = child('');
  // Killed as its port is out: held by its socket, it has not ended by itself.
  started.stdout.once('data', () => started.kill());
  const own = await parentSocket();
  expect(await port).toBeGreaterThan(0);
  expect(await closed).toEqual([null, 'SIGTERM']);
  expect(activeRefs() - before).toBe(1);
  own.close();
  expect(activeRefs()).toBe(before);
});

it("a host's own dgram stays the child's: its createSocket is called", async () => {
  const shipped = dgram();
  const asked: unknown[] = [];
  registerBuiltin('dgram', () => ({
    Socket: class {},
    createSocket: (type: unknown) => {
      asked.push(type);
      return { host: true };
    },
  }));
  try {
    writeFileSync(
      '/child.js',
      "process.stdout.write(String(require('node:dgram').createSocket('udp4').host));",
    );
    const started = spawn('node', ['/child.js']);
    let out = '';
    started.stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    await new Promise((resolve) => started.on('close', resolve));
    expect(out).toBe('true');
    expect(asked).toEqual(['udp4']);
  } finally {
    registerBuiltin('dgram', () => shipped);
  }
});
